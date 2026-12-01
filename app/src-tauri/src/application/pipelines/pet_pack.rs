//! 宠物包管理编排管线：显式触发领域校验、串行化导入/删除与默认角色回落，并在锁外刷新托盘与广播事件。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::application::pipelines::settings::SettingsPipeline;
use crate::domain::error::AppError;
use crate::domain::pet_pack::{
    is_builtin_pet_id, validate_reapet_bundle, PetPackSummary, ReapetBundleV1,
};
use crate::domain::settings::Settings;
use crate::providers::{PetPackStore, SettingsNotifier, TrayGateway};

pub(crate) struct PetPackPipeline {
    store: Arc<dyn PetPackStore>,
    settings: Arc<SettingsPipeline>,
    tray: Arc<dyn TrayGateway>,
    notifier: Arc<dyn SettingsNotifier>,
    op_lock: Mutex<()>,
    pack_revision: AtomicU64,
}

impl PetPackPipeline {
    pub fn new(
        store: Arc<dyn PetPackStore>,
        settings: Arc<SettingsPipeline>,
        tray: Arc<dyn TrayGateway>,
        notifier: Arc<dyn SettingsNotifier>,
    ) -> Self {
        Self {
            store,
            settings,
            tray,
            notifier,
            op_lock: Mutex::new(()),
            pack_revision: AtomicU64::new(1),
        }
    }

    pub fn list_pet_packs(&self) -> Vec<PetPackSummary> {
        self.store.list()
    }

    pub fn read_pet_pack(&self, id: &str) -> Result<ReapetBundleV1, AppError> {
        self.store.read_bundle(id)
    }

    pub fn export_pet_pack(&self, id: &str) -> Result<ReapetBundleV1, AppError> {
        self.store.read_bundle(id)
    }

    pub fn import_pet_pack(&self, bundle: &ReapetBundleV1) -> Result<PetPackSummary, AppError> {
        let validated = validate_reapet_bundle(bundle)?;

        let (summary, packs, pack_rev, versioned) = {
            let _op_guard = self.op_lock.lock().unwrap();
            let summary = self.store.save_bundle(&validated)?;
            let packs = self.store.list();
            let pack_rev = self.pack_revision.fetch_add(1, Ordering::AcqRel) + 1;
            let versioned = self.settings.current_versioned_settings();
            (summary, packs, pack_rev, versioned)
        };

        if let Err(err) =
            self.tray
                .refresh_breeds(&versioned.settings, versioned.revision, &packs, pack_rev)
        {
            log::warn!("导入宠物包后刷新托盘菜单失败: {err}");
        }
        if let Err(err) = self.notifier.emit_pet_packs_changed() {
            log::warn!("广播 pet-packs-changed 失败: {err}");
        }
        Ok(summary)
    }

    pub fn delete_pet_pack(&self, id: &str) -> Result<(), AppError> {
        let (delete_err, fallback_versioned, fallback_changed, save_err, packs, pack_rev) = {
            let _op_guard = self.op_lock.lock().unwrap();
            let delete_res = self.store.delete(id);
            if let Err(err) = delete_res {
                if self.store.exists(id) {
                    return Err(err);
                }
                // 若返回错误但包已从存储中消失（例如部分删除后不可读），仍须完整对账并通知托盘与前端
                let (versioned, changed, save_err) =
                    self.settings.commit_fallback_breed_if_matches(id, "bingo");
                let packs = self.store.list();
                let pack_rev = self.pack_revision.fetch_add(1, Ordering::AcqRel) + 1;
                (Some(err), versioned, changed, save_err, packs, pack_rev)
            } else {
                let (versioned, changed, save_err) =
                    self.settings.commit_fallback_breed_if_matches(id, "bingo");
                let packs = self.store.list();
                let pack_rev = self.pack_revision.fetch_add(1, Ordering::AcqRel) + 1;
                (None, versioned, changed, save_err, packs, pack_rev)
            }
        };

        let dispatch_res = if fallback_changed {
            self.settings
                .dispatch_fallback_effects(fallback_versioned.clone())
        } else {
            Ok(fallback_versioned.clone())
        };

        let effective = dispatch_res
            .as_ref()
            .unwrap_or(&fallback_versioned);
        if let Err(err) =
            self.tray
                .refresh_breeds(&effective.settings, effective.revision, &packs, pack_rev)
        {
            log::warn!("删除宠物包后刷新托盘菜单失败: {err}");
        }
        if let Err(err) = self.notifier.emit_pet_packs_changed() {
            log::warn!("广播 pet-packs-changed 失败: {err}");
        }

        if let Some(err) = delete_err {
            return Err(err);
        }
        if let Some(err) = save_err {
            return Err(err);
        }
        dispatch_res.map(|_| ())
    }
}

/// 启动时校验当前选中角色是否存在于内置列表或已安装用户包中；缺失则回落 `"bingo"`。
pub(crate) fn sanitize_startup_breed(
    settings: &mut Settings,
    installed_packs: &[PetPackSummary],
) -> bool {
    if is_builtin_pet_id(&settings.breed)
        || installed_packs.iter().any(|p| p.id == settings.breed)
    {
        return false;
    }
    settings.breed = "bingo".into();
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::input::{CapabilityState, InputCapability, InputFrame, NO_CURSOR};
    use crate::domain::input::{HitRegion, PanelStatus, Permissions};
    use crate::domain::pet_pack::{
        encode_base64, CapabilitiesSummary, DimensionsSummary, PetManifestSummary, PointSummary,
        ReapetFileEntry, StageAlignmentSummary, ValidatedReapetBundle, REAPET_BUNDLE_FORMAT,
    };
    use crate::domain::settings::VersionedSettings;
    use crate::domain::tray::{TrayHealthPresentation, TrayIconState};
    use crate::providers::{InputPermissionGateway, SettingsStore, WindowController};
    use std::collections::{BTreeMap, HashMap};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct MemPackStore {
        packs: Mutex<HashMap<String, ValidatedReapetBundle>>,
        fail_delete_after_remove: std::sync::atomic::AtomicBool,
    }

    impl MemPackStore {
        fn new() -> Self {
            Self {
                packs: Mutex::new(HashMap::new()),
                fail_delete_after_remove: std::sync::atomic::AtomicBool::new(false),
            }
        }
    }

    impl PetPackStore for MemPackStore {
        fn list(&self) -> Vec<PetPackSummary> {
            let mut items: Vec<_> = self
                .packs
                .lock()
                .unwrap()
                .values()
                .map(|b| PetPackSummary {
                    id: b.manifest.id.clone(),
                    name: b.manifest.name.clone(),
                    subtitle: b.manifest.subtitle.clone(),
                    renderer_kind: b.manifest.renderer_kind.clone(),
                    builtin: false,
                    avatar_data_url: None,
                    manifest: b.manifest.clone(),
                })
                .collect();
            items.sort_by(|a, b| a.id.cmp(&b.id));
            items
        }

        fn exists(&self, id: &str) -> bool {
            self.packs.lock().unwrap().contains_key(id)
        }

        fn read_bundle(&self, id: &str) -> Result<ReapetBundleV1, AppError> {
            let guard = self.packs.lock().unwrap();
            let b = guard
                .get(id)
                .ok_or_else(|| AppError::InvalidInput(format!("not found: {id}")))?;
            Ok(ReapetBundleV1 {
                format: REAPET_BUNDLE_FORMAT.into(),
                exported_at: "2026-12-01T00:00:00Z".into(),
                manifest: b.manifest.clone(),
                files: BTreeMap::new(),
            })
        }

        fn save_bundle(&self, bundle: &ValidatedReapetBundle) -> Result<PetPackSummary, AppError> {
            self.packs
                .lock()
                .unwrap()
                .insert(bundle.manifest.id.clone(), bundle.clone());
            Ok(PetPackSummary {
                id: bundle.manifest.id.clone(),
                name: bundle.manifest.name.clone(),
                subtitle: bundle.manifest.subtitle.clone(),
                renderer_kind: bundle.manifest.renderer_kind.clone(),
                builtin: false,
                avatar_data_url: None,
                manifest: bundle.manifest.clone(),
            })
        }

        fn delete(&self, id: &str) -> Result<(), AppError> {
            if is_builtin_pet_id(id) {
                return Err(AppError::Validation("builtin cannot delete".into()));
            }
            let removed = self.packs.lock().unwrap().remove(id);
            if self.fail_delete_after_remove.load(Ordering::Relaxed) {
                return Err(AppError::Persistence("cleanup partial failure".into()));
            }
            removed
                .map(|_| ())
                .ok_or_else(|| AppError::InvalidInput(format!("not found: {id}")))
        }
    }

    struct MemSettingsStore {
        fail_save: std::sync::atomic::AtomicBool,
        saved: Mutex<Vec<Settings>>,
    }

    impl Default for MemSettingsStore {
        fn default() -> Self {
            Self {
                fail_save: std::sync::atomic::AtomicBool::new(false),
                saved: Mutex::new(Vec::new()),
            }
        }
    }

    impl SettingsStore for MemSettingsStore {
        fn load(&self) -> Settings {
            Settings::default()
        }
        fn save(&self, settings: &Settings) -> Result<(), AppError> {
            if self.fail_save.load(Ordering::Relaxed) {
                return Err(AppError::Persistence("disk full".into()));
            }
            self.saved.lock().unwrap().push(settings.clone());
            Ok(())
        }
    }

    #[derive(Default)]
    struct MemNotifier {
        settings_events: Mutex<Vec<VersionedSettings>>,
        packs_changed_count: AtomicUsize,
    }

    impl SettingsNotifier for MemNotifier {
        fn emit_settings(&self, payload: &VersionedSettings) -> Result<(), AppError> {
            self.settings_events.lock().unwrap().push(payload.clone());
            Ok(())
        }
        fn emit_panel_status(&self, _status: &PanelStatus) -> Result<(), AppError> {
            Ok(())
        }
        fn emit_pet_packs_changed(&self) -> Result<(), AppError> {
            self.packs_changed_count.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
    }

    #[derive(Default)]
    struct MemWindow;

    impl WindowController for MemWindow {
        fn apply_window_settings(&self, _settings: &Settings) -> Result<(), AppError> {
            Ok(())
        }
        fn apply_input_settings(&self, _settings: &Settings) -> Result<(), AppError> {
            Ok(())
        }
        fn is_main_visible(&self) -> Result<bool, AppError> {
            Ok(true)
        }
        fn toggle_main_visibility(&self) -> Result<(), AppError> {
            Ok(())
        }
        fn open_settings(&self) -> Result<bool, AppError> {
            Ok(true)
        }
        fn begin_drag(&self) -> Result<(), AppError> {
            Ok(())
        }
        fn reset_position(&self) -> Result<(), AppError> {
            Ok(())
        }
        fn reset_window_bounds(&self, _width: f64, _height: f64) -> Result<(), AppError> {
            Ok(())
        }
        fn set_hit_regions(&self, _regions: Vec<HitRegion>) {}
    }

    #[derive(Default)]
    struct MemTray {
        refreshed_packs: Mutex<Vec<(u64, u64, Vec<String>)>>,
    }

    impl TrayGateway for MemTray {
        fn sync_menu_checks(&self, _settings: &Settings) {}
        fn refresh_breeds(
            &self,
            _settings: &Settings,
            settings_revision: u64,
            packs: &[PetPackSummary],
            packs_revision: u64,
        ) -> Result<(), AppError> {
            self.refreshed_packs.lock().unwrap().push((
                settings_revision,
                packs_revision,
                packs.iter().map(|p| p.id.clone()).collect(),
            ));
            Ok(())
        }
        fn sync_for_settings(&self, _settings: &Settings, _revision: u64) -> Result<(), AppError> {
            Ok(())
        }
        fn sync_health(
            &self,
            _fallback_settings: &Settings,
            _listener_running: bool,
            _health_revision: u64,
            _can_open_privacy_settings: bool,
            _health: TrayHealthPresentation,
        ) -> Result<(), AppError> {
            Ok(())
        }
        fn toggle_mono_mode(&self) -> Result<(), AppError> {
            Ok(())
        }
        fn apply_status_override(&self, _state: TrayIconState) -> Result<(), AppError> {
            Ok(())
        }
        fn on_system_theme_changed(&self, _light_monochrome: bool) -> Result<(), AppError> {
            Ok(())
        }
        fn is_mono_mode(&self) -> bool {
            false
        }
        fn is_listener_running(&self) -> bool {
            true
        }
    }

    struct MemInput;

    impl InputPermissionGateway for MemInput {
        fn capability_state(&self, _cap: InputCapability) -> CapabilityState {
            CapabilityState::Available
        }
        fn snapshot_frame(&self) -> InputFrame {
            InputFrame {
                seq: 0,
                revision: 0,
                keys: vec![],
                buttons: vec![],
                cursor: NO_CURSOR,
                pointing_device: None,
                pulses: vec![],
                privacy: false,
                system_privacy: false,
                typing_active: false,
                paused: false,
                permissions: Permissions {
                    input_monitoring: true,
                    accessibility: false,
                    supported: true,
                    listener_running: true,
                    can_request_permission: false,
                    can_open_privacy_settings: false,
                    message: String::new(),
                },
            }
        }
        fn request_input_monitoring(&self) {}
        fn open_privacy_settings(&self) -> Result<(), AppError> {
            Ok(())
        }
    }

    fn make_bundle(id: &str) -> ReapetBundleV1 {
        let mut files = BTreeMap::new();
        files.insert(
            "rig.json".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "application/json".into(),
                content: r#"{"bones":[],"slots":[]}"#.into(),
            },
        );
        files.insert(
            "atlas.json".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "application/json".into(),
                content: r#"{"frames":{}}"#.into(),
            },
        );
        files.insert(
            "atlas.png".into(),
            ReapetFileEntry {
                encoding: "base64".into(),
                mime: "image/png".into(),
                content: encode_base64(b"\x89PNG\r\n\x1a\n"),
            },
        );
        files.insert(
            "animations.json".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "application/json".into(),
                content: r#"{"parameters":{},"states":{}}"#.into(),
            },
        );
        ReapetBundleV1 {
            format: REAPET_BUNDLE_FORMAT.into(),
            exported_at: "2026-12-01T00:00:00Z".into(),
            manifest: PetManifestSummary {
                schema_version: 1,
                id: id.into(),
                name: "自定义柴犬".into(),
                subtitle: None,
                author: None,
                version: None,
                renderer_kind: "mesh-rig".into(),
                avatar: None,
                assets: serde_json::json!({
                    "rig": "rig.json",
                    "atlas": "atlas.json",
                    "atlasImage": "atlas.png",
                    "animations": "animations.json"
                }),
                stage_alignment: StageAlignmentSummary {
                    source_size: DimensionsSummary { w: 512.0, h: 512.0 },
                    ground_anchor: PointSummary { x: 256.0, y: 450.0 },
                    target_world_height: None,
                    asset_to_world: None,
                    world_anchor: None,
                    render_margin: None,
                    provides_own_shadow: None,
                    extra: BTreeMap::new(),
                },
                capabilities: CapabilitiesSummary {
                    paw_ik: None,
                    gaze_tracking: true,
                    mouth_mode: "none".into(),
                    lip_sync: false,
                    drag_physics: false,
                    click_reactions: false,
                    wireframe_debug: false,
                    walking_sprite: None,
                    states: vec!["idle".into()],
                    expressions: vec![],
                    motions: vec![],
                    extra: BTreeMap::new(),
                },
                interactions: serde_json::json!({ "hitZones": [] }),
                handover: serde_json::json!({ "style": "push-squish" }),
                extra: BTreeMap::new(),
            },
            files,
        }
    }

    #[test]
    fn import_delete_and_reject_deleted_breed_selection() {
        let pack_store = Arc::new(MemPackStore::new());
        let settings_store = Arc::new(MemSettingsStore::default());
        let notifier = Arc::new(MemNotifier::default());
        let window = Arc::new(MemWindow);
        let tray = Arc::new(MemTray::default());
        let input = Arc::new(MemInput);
        let state = Arc::new(Mutex::new(Settings::default()));

        let settings_pipeline = Arc::new(
            SettingsPipeline::new(
                state,
                settings_store,
                notifier.clone(),
                window,
                tray.clone(),
                input,
            )
            .with_pet_pack_store(pack_store.clone()),
        );
        let pipeline = PetPackPipeline::new(
            pack_store,
            settings_pipeline.clone(),
            tray.clone(),
            notifier.clone(),
        );

        let bundle = make_bundle("custom-shiba");
        let imported = pipeline.import_pet_pack(&bundle).unwrap();
        assert_eq!(imported.id, "custom-shiba");
        assert_eq!(pipeline.list_pet_packs().len(), 1);
        assert_eq!(notifier.packs_changed_count.load(Ordering::Relaxed), 1);
        assert_eq!(
            tray.refreshed_packs.lock().unwrap().last().unwrap(),
            &(1, 2, vec!["custom-shiba".to_string()])
        );

        // 切换到用户导入包后再删除，应自动回落为 bingo 并广播 pet-settings
        settings_pipeline.select_breed("custom-shiba").unwrap();
        assert_eq!(settings_pipeline.current_settings().breed, "custom-shiba");

        pipeline.delete_pet_pack("custom-shiba").unwrap();
        assert_eq!(settings_pipeline.current_settings().breed, "bingo");
        assert!(pipeline.list_pet_packs().is_empty());
        assert_eq!(notifier.packs_changed_count.load(Ordering::Relaxed), 2);
        assert_eq!(
            notifier
                .settings_events
                .lock()
                .unwrap()
                .last()
                .unwrap()
                .settings
                .breed,
            "bingo"
        );
        assert_eq!(
            tray.refreshed_packs.lock().unwrap().last().unwrap(),
            &(3, 3, vec![])
        );

        // 删除后，过期 select_breed 或 update_settings 绝不能把已删角色复活
        assert!(settings_pipeline.select_breed("custom-shiba").is_err());
        assert_eq!(settings_pipeline.current_settings().breed, "bingo");

        let updated = settings_pipeline
            .update_settings(&serde_json::json!({ "breed": "custom-shiba", "paused": true }))
            .unwrap();
        assert_eq!(updated.settings.breed, "bingo");
        assert!(updated.settings.paused);
    }

    #[test]
    fn sanitize_startup_breed_keeps_builtins_and_installed_packs_and_resets_missing() {
        let installed = vec![PetPackSummary {
            id: "custom-shiba".into(),
            name: "柴犬".into(),
            subtitle: None,
            renderer_kind: "mesh-rig".into(),
            builtin: false,
            avatar_data_url: None,
            manifest: make_bundle("custom-shiba").manifest,
        }];

        for builtin in ["bingo", "pig", "black", "siamese", "huangzongzi"] {
            let mut s = Settings {
                breed: builtin.into(),
                ..Settings::default()
            };
            assert!(!sanitize_startup_breed(&mut s, &installed));
            assert_eq!(s.breed, builtin);
        }

        let mut present = Settings {
            breed: "custom-shiba".into(),
            ..Settings::default()
        };
        assert!(!sanitize_startup_breed(&mut present, &installed));
        assert_eq!(present.breed, "custom-shiba");

        let mut missing = Settings {
            breed: "deleted-pack".into(),
            ..Settings::default()
        };
        assert!(sanitize_startup_breed(&mut missing, &installed));
        assert_eq!(missing.breed, "bingo");
    }

    #[test]
    fn delete_active_pack_still_falls_back_refreshes_tray_and_emits_when_settings_save_fails() {
        let pack_store = Arc::new(MemPackStore::new());
        let settings_store = Arc::new(MemSettingsStore::default());
        let notifier = Arc::new(MemNotifier::default());
        let window = Arc::new(MemWindow);
        let tray = Arc::new(MemTray::default());
        let input = Arc::new(MemInput);
        let state = Arc::new(Mutex::new(Settings::default()));

        let settings_pipeline = Arc::new(
            SettingsPipeline::new(
                state,
                settings_store.clone(),
                notifier.clone(),
                window,
                tray.clone(),
                input,
            )
            .with_pet_pack_store(pack_store.clone()),
        );
        let pipeline = PetPackPipeline::new(
            pack_store,
            settings_pipeline.clone(),
            tray.clone(),
            notifier.clone(),
        );

        let bundle = make_bundle("custom-fail-save");
        pipeline.import_pet_pack(&bundle).unwrap();
        settings_pipeline.select_breed("custom-fail-save").unwrap();
        assert_eq!(settings_pipeline.current_settings().breed, "custom-fail-save");

        settings_store.fail_save.store(true, Ordering::Relaxed);
        let err = pipeline
            .delete_pet_pack("custom-fail-save")
            .expect_err("settings save failure must still be surfaced");
        assert!(matches!(err, AppError::Persistence(_)));

        // 即使 settings.json 持久化失败，内存状态、pet-settings、托盘菜单与 pet-packs-changed 也必须已完成回落与刷新
        assert!(pipeline.list_pet_packs().is_empty());
        assert_eq!(settings_pipeline.current_settings().breed, "bingo");
        assert_eq!(notifier.packs_changed_count.load(Ordering::Relaxed), 2);
        assert_eq!(
            notifier
                .settings_events
                .lock()
                .unwrap()
                .last()
                .unwrap()
                .settings
                .breed,
            "bingo"
        );
        assert_eq!(
            tray.refreshed_packs.lock().unwrap().last().unwrap(),
            &(3, 3, vec![])
        );
    }

    #[test]
    fn delete_reconciles_breed_tray_and_broadcast_when_store_delete_errors_after_removal() {
        let pack_store = Arc::new(MemPackStore::new());
        let settings_store = Arc::new(MemSettingsStore::default());
        let notifier = Arc::new(MemNotifier::default());
        let window = Arc::new(MemWindow);
        let tray = Arc::new(MemTray::default());
        let input = Arc::new(MemInput);
        let state = Arc::new(Mutex::new(Settings::default()));

        let settings_pipeline = Arc::new(
            SettingsPipeline::new(
                state,
                settings_store,
                notifier.clone(),
                window,
                tray.clone(),
                input,
            )
            .with_pet_pack_store(pack_store.clone()),
        );
        let pipeline = PetPackPipeline::new(
            pack_store.clone(),
            settings_pipeline.clone(),
            tray.clone(),
            notifier.clone(),
        );

        pipeline
            .import_pet_pack(&make_bundle("custom-partial-del"))
            .unwrap();
        settings_pipeline.select_breed("custom-partial-del").unwrap();

        pack_store
            .fail_delete_after_remove
            .store(true, Ordering::Relaxed);
        let err = pipeline
            .delete_pet_pack("custom-partial-del")
            .expect_err("partial delete error must still propagate");
        assert!(matches!(err, AppError::Persistence(_)));

        assert!(pipeline.list_pet_packs().is_empty());
        assert_eq!(settings_pipeline.current_settings().breed, "bingo");
        assert_eq!(notifier.packs_changed_count.load(Ordering::Relaxed), 2);
        assert_eq!(
            tray.refreshed_packs.lock().unwrap().last().unwrap(),
            &(3, 3, vec![])
        );
    }
}
