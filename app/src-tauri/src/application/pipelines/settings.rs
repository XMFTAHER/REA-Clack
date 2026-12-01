//! 设置业务编排管线：统一 Tauri 命令与托盘菜单两条更新路径，保证单调 revision 与四路独立断路重同步。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::application::abilities::settings::{
    build_breed_patch, build_toggle_patch, merge_and_validate_settings,
    should_request_input_permission,
};
use crate::application::abilities::tray::parse_tray_status;
use crate::domain::error::AppError;
use crate::domain::input::{CapabilityState, InputCapability, InputFrame};
use crate::domain::pet_pack::{is_builtin_pet_id, is_valid_pet_id};
use crate::domain::settings::{Settings, VersionedSettings, APP_VERSION};
use crate::providers::{
    InputPermissionGateway, PetPackStore, SettingsNotifier, SettingsStore, TrayGateway,
    WindowController,
};

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct AppStateSnapshot {
    pub settings: VersionedSettings,
    pub input: InputFrame,
    pub version: String,
    pub visible: bool,
}

pub(crate) struct SettingsPipeline {
    settings_state: Arc<Mutex<Settings>>,
    persist_lock: Mutex<()>,
    revision: AtomicU64,
    pending_broadcast_resync: AtomicBool,
    pending_window_resync: AtomicBool,
    pending_input_resync: AtomicBool,
    pending_tray_resync: AtomicBool,
    store: Arc<dyn SettingsStore>,
    pack_store: Option<Arc<dyn PetPackStore>>,
    notifier: Arc<dyn SettingsNotifier>,
    window: Arc<dyn WindowController>,
    tray: Arc<dyn TrayGateway>,
    input_gateway: Arc<dyn InputPermissionGateway>,
}

impl SettingsPipeline {
    pub fn new(
        settings_state: Arc<Mutex<Settings>>,
        store: Arc<dyn SettingsStore>,
        notifier: Arc<dyn SettingsNotifier>,
        window: Arc<dyn WindowController>,
        tray: Arc<dyn TrayGateway>,
        input_gateway: Arc<dyn InputPermissionGateway>,
    ) -> Self {
        Self {
            settings_state,
            persist_lock: Mutex::new(()),
            revision: AtomicU64::new(1),
            pending_broadcast_resync: AtomicBool::new(false),
            pending_window_resync: AtomicBool::new(false),
            pending_input_resync: AtomicBool::new(false),
            pending_tray_resync: AtomicBool::new(false),
            store,
            pack_store: None,
            notifier,
            window,
            tray,
            input_gateway,
        }
    }

    pub fn with_pet_pack_store(mut self, pack_store: Arc<dyn PetPackStore>) -> Self {
        self.pack_store = Some(pack_store);
        self
    }

    pub fn current_settings(&self) -> Settings {
        self.settings_state.lock().unwrap().clone()
    }

    pub fn current_versioned_settings(&self) -> VersionedSettings {
        let guard = self.settings_state.lock().unwrap();
        VersionedSettings {
            settings: guard.clone(),
            revision: self.revision.load(Ordering::Acquire),
        }
    }

    pub fn get_snapshot(&self) -> AppStateSnapshot {
        AppStateSnapshot {
            settings: self.current_versioned_settings(),
            input: self.input_gateway.snapshot_frame(),
            version: APP_VERSION.into(),
            visible: self.window.is_main_visible().unwrap_or(true),
        }
    }

    /// 应用启动时将已加载设置同步到窗口、输入、托盘与前端。
    pub fn apply_startup_settings(&self, settings: &Settings) {
        let rev = self.revision.load(Ordering::Acquire);
        let versioned = VersionedSettings {
            settings: settings.clone(),
            revision: rev,
        };
        let _ =
            self.apply_selected_local_effects(&versioned.settings, rev, true, true, true, false);
        if self.notifier.emit_settings(&versioned).is_err() {
            self.pending_broadcast_resync.store(true, Ordering::Release);
        }
    }

    fn apply_selected_local_effects(
        &self,
        settings: &Settings,
        revision: u64,
        run_window: bool,
        run_input: bool,
        run_tray: bool,
        request_input_monitoring: bool,
    ) -> Result<(), AppError> {
        let mut errors: Vec<AppError> = Vec::new();

        if run_window {
            let res = self.window.apply_window_settings(settings);
            self.pending_window_resync
                .store(res.is_err(), Ordering::Release);
            if let Err(e) = res {
                errors.push(e);
            }
        }

        if run_input {
            let res = self.window.apply_input_settings(settings);
            self.pending_input_resync
                .store(res.is_err(), Ordering::Release);
            if let Err(e) = res {
                errors.push(e);
            }
        }

        if run_tray {
            let res = self.tray.sync_for_settings(settings, revision);
            self.pending_tray_resync
                .store(res.is_err(), Ordering::Release);
            if let Err(e) = res {
                errors.push(e);
            }
        }

        if request_input_monitoring {
            match self
                .input_gateway
                .capability_state(InputCapability::InputMonitoringPermission)
            {
                CapabilityState::PermissionRequired | CapabilityState::Available => {
                    self.input_gateway.request_input_monitoring();
                }
                CapabilityState::Unsupported | CapabilityState::Unavailable => {}
            }
        }

        if errors.is_empty() {
            Ok(())
        } else if errors.len() == 1 {
            Err(errors.into_iter().next().unwrap())
        } else {
            let joined = errors
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("; ");
            Err(AppError::Window(joined))
        }
    }

    /// 统一设置更新管线：合并校验 → 持久化 → 提交内存态与单调版本 → 锁外广播与四路独立本地应用。
    /// 绝不持有 `persist_lock` / `settings_state` 锁等待托盘/窗口/广播 I/O，避免与主线程托盘点击互相阻塞。
    pub fn update_settings(
        &self,
        patch: &serde_json::Value,
    ) -> Result<VersionedSettings, AppError> {
        self.update_settings_with_status(patch, false)
            .map(|(versioned, _)| versioned)
    }

    fn update_settings_with_status(
        &self,
        patch: &serde_json::Value,
        reject_missing_breed: bool,
    ) -> Result<(VersionedSettings, bool), AppError> {
        enum CommitOutcome {
            Changed {
                versioned: VersionedSettings,
                request_input_monitoring: bool,
            },
            Unchanged {
                versioned: VersionedSettings,
                need_broadcast: bool,
                need_window: bool,
                need_input: bool,
                need_tray: bool,
            },
        }

        let outcome = {
            let _persist_guard = self.persist_lock.lock().unwrap();
            let mut effective_patch = patch.clone();
            if let Some(pack_store) = &self.pack_store {
                if let Some(obj) = effective_patch.as_object_mut() {
                    if let Some(breed_val) = obj.get("breed").and_then(|v| v.as_str()) {
                        if is_valid_pet_id(breed_val)
                            && !is_builtin_pet_id(breed_val)
                            && !pack_store.exists(breed_val)
                        {
                            if reject_missing_breed {
                                return Err(AppError::InvalidInput(format!(
                                    "角色包 \"{breed_val}\" 不存在或已被删除"
                                )));
                            }
                            obj.remove("breed");
                        }
                    }
                }
            }

            let mut guard = self.settings_state.lock().unwrap();
            let (merged, changed) = merge_and_validate_settings(&guard, &effective_patch);
            if !changed {
                let rev = self.revision.load(Ordering::Acquire);
                CommitOutcome::Unchanged {
                    versioned: VersionedSettings {
                        settings: merged,
                        revision: rev,
                    },
                    need_broadcast: self.pending_broadcast_resync.load(Ordering::Acquire),
                    need_window: self.pending_window_resync.load(Ordering::Acquire),
                    need_input: self.pending_input_resync.load(Ordering::Acquire),
                    need_tray: self.pending_tray_resync.load(Ordering::Acquire),
                }
            } else {
                if let Err(err) = self.store.save(&merged) {
                    log::error!("settings.json 写入失败: {err}");
                    return Err(AppError::Persistence(format!("设置写入磁盘失败: {err}")));
                }
                let request_perm = should_request_input_permission(&guard, &merged);
                *guard = merged.clone();
                let rev = self.revision.fetch_add(1, Ordering::AcqRel) + 1;
                CommitOutcome::Changed {
                    versioned: VersionedSettings {
                        settings: merged,
                        revision: rev,
                    },
                    request_input_monitoring: request_perm,
                }
            }
        };

        match outcome {
            CommitOutcome::Unchanged {
                versioned,
                need_broadcast,
                need_window,
                need_input,
                need_tray,
            } => {
                if !need_broadcast && !need_window && !need_input && !need_tray {
                    return Ok((versioned, false));
                }
                let local_res = if need_window || need_input || need_tray {
                    self.apply_selected_local_effects(
                        &versioned.settings,
                        versioned.revision,
                        need_window,
                        need_input,
                        need_tray,
                        false,
                    )
                } else {
                    Ok(())
                };

                let emit_res = if need_broadcast {
                    match self.notifier.emit_settings(&versioned) {
                        Ok(()) => {
                            self.pending_broadcast_resync
                                .store(false, Ordering::Release);
                            Ok(())
                        }
                        Err(err) => {
                            log::error!("pet-settings 重同步广播失败: {err}");
                            Err(AppError::Notification(format!(
                                "设置已保存但广播失败: {err}"
                            )))
                        }
                    }
                } else {
                    Ok(())
                };

                emit_res?;
                local_res?;
                Ok((versioned, false))
            }
            CommitOutcome::Changed {
                versioned,
                request_input_monitoring,
            } => self
                .dispatch_committed_effects(versioned, request_input_monitoring)
                .map(|v| (v, true)),
        }
    }

    fn dispatch_committed_effects(
        &self,
        versioned: VersionedSettings,
        request_input_monitoring: bool,
    ) -> Result<VersionedSettings, AppError> {
        let emit_res = self.notifier.emit_settings(&versioned);
        self.pending_broadcast_resync
            .store(emit_res.is_err(), Ordering::Release);

        // 已提交设置无论广播是否失败都必须执行窗口、输入与托盘同步（全部在锁外执行）
        let is_latest = self.revision.load(Ordering::Acquire) == versioned.revision;
        let local_res = self.apply_selected_local_effects(
            &versioned.settings,
            versioned.revision,
            is_latest,
            is_latest,
            true,
            request_input_monitoring,
        );

        if let Err(err) = emit_res {
            log::error!("pet-settings 广播失败: {err}");
            return Err(AppError::Notification(format!(
                "设置已保存但广播失败: {err}"
            )));
        }
        local_res?;
        Ok(versioned)
    }

    /// 原子提交“已删角色回落为默认角色”（仅持短锁完成状态校验与写盘，随后在锁外广播与同步）。
    /// 若包已从磁盘删除但 `settings.json` 写盘失败，仍强制回落内存态并递增版本，防止前端与托盘继续展示已删角色。
    pub fn commit_fallback_breed_if_matches(
        &self,
        deleted_id: &str,
        fallback_breed: &str,
    ) -> (VersionedSettings, bool, Option<AppError>) {
        let _persist_guard = self.persist_lock.lock().unwrap();
        let mut guard = self.settings_state.lock().unwrap();
        if guard.breed != deleted_id {
            let rev = self.revision.load(Ordering::Acquire);
            return (
                VersionedSettings {
                    settings: guard.clone(),
                    revision: rev,
                },
                false,
                None,
            );
        }
        let patch = build_breed_patch(fallback_breed);
        let (merged, changed) = merge_and_validate_settings(&guard, &patch);
        if !changed {
            let rev = self.revision.load(Ordering::Acquire);
            return (
                VersionedSettings {
                    settings: merged,
                    revision: rev,
                },
                false,
                None,
            );
        }
        let save_err = self.store.save(&merged).err().map(|err| {
            log::error!("删除宠物包后 settings.json 写入失败: {err}");
            AppError::Persistence(format!("宠物包已删除，但设置写入磁盘失败: {err}"))
        });
        *guard = merged.clone();
        let rev = self.revision.fetch_add(1, Ordering::AcqRel) + 1;
        (
            VersionedSettings {
                settings: merged,
                revision: rev,
            },
            true,
            save_err,
        )
    }

    pub fn dispatch_fallback_effects(
        &self,
        versioned: VersionedSettings,
    ) -> Result<VersionedSettings, AppError> {
        self.dispatch_committed_effects(versioned, false)
    }

    /// 托盘切换布尔设置项：复用统一更新管线，并在失败时恢复菜单勾选态。
    pub fn toggle_setting(&self, key: &str) -> Result<VersionedSettings, AppError> {
        let current = self.current_versioned_settings();
        let Some(patch) = build_toggle_patch(&current.settings, key) else {
            return Ok(current);
        };
        let res = self.update_settings(&patch);
        if res.is_err() {
            self.tray.sync_menu_checks(&self.current_settings());
        }
        res
    }

    /// 托盘切换桌宠角色：复用统一更新管线，拒绝不存在/已删除的用户包，并在未变更或失败时确保单选勾选态正确。
    pub fn select_breed(&self, breed: &str) -> Result<VersionedSettings, AppError> {
        let patch = build_breed_patch(breed);
        match self.update_settings_with_status(&patch, true) {
            Ok((updated, true)) => Ok(updated),
            Ok((updated, false)) => {
                self.tray.sync_menu_checks(&updated.settings);
                Ok(updated)
            }
            Err(err) => {
                self.tray.sync_menu_checks(&self.current_settings());
                Err(err)
            }
        }
    }

    /// 按状态名切换托盘图标。
    pub fn set_tray_status(&self, status: &str) -> Result<(), AppError> {
        let state = parse_tray_status(status)?;
        self.tray.apply_status_override(state)
    }

    /// 切换单色模板托盘图标模式并刷新。
    pub fn toggle_tray_mono(&self) {
        if let Err(err) = self.tray.toggle_mono_mode() {
            log::warn!("切换单色托盘图标失败: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::abilities::tray::compute_tray_state;
    use crate::domain::input::{CursorPos, HitRegion, PanelStatus, Permissions, NO_CURSOR};
    use crate::domain::tray::{TrayHealthPresentation, TrayIconState};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    struct MockStore {
        fail_save: AtomicBool,
        saved: Mutex<Vec<Settings>>,
    }

    impl MockStore {
        fn new(fail_save: bool) -> Self {
            Self {
                fail_save: AtomicBool::new(fail_save),
                saved: Mutex::new(Vec::new()),
            }
        }
    }

    impl SettingsStore for MockStore {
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
    struct MockNotifier {
        fail_emit: AtomicBool,
        emitted_settings: Mutex<Vec<VersionedSettings>>,
    }

    impl SettingsNotifier for MockNotifier {
        fn emit_settings(&self, payload: &VersionedSettings) -> Result<(), AppError> {
            if self.fail_emit.load(Ordering::Relaxed) {
                return Err(AppError::Notification("ipc closed".into()));
            }
            self.emitted_settings.lock().unwrap().push(payload.clone());
            Ok(())
        }

        fn emit_panel_status(&self, _status: &PanelStatus) -> Result<(), AppError> {
            Ok(())
        }

        fn emit_pet_packs_changed(&self) -> Result<(), AppError> {
            Ok(())
        }
    }

    struct MockWindow {
        visible: AtomicBool,
        fail_window: AtomicBool,
        fail_input: AtomicBool,
        applied_window: Mutex<Vec<Settings>>,
        applied_input: Mutex<Vec<Settings>>,
    }

    impl Default for MockWindow {
        fn default() -> Self {
            Self {
                visible: AtomicBool::new(true),
                fail_window: AtomicBool::new(false),
                fail_input: AtomicBool::new(false),
                applied_window: Mutex::new(Vec::new()),
                applied_input: Mutex::new(Vec::new()),
            }
        }
    }

    impl WindowController for MockWindow {
        fn apply_window_settings(&self, settings: &Settings) -> Result<(), AppError> {
            if self.fail_window.load(Ordering::Relaxed) {
                return Err(AppError::Window("set_always_on_top failed".into()));
            }
            self.applied_window.lock().unwrap().push(settings.clone());
            Ok(())
        }
        fn apply_input_settings(&self, settings: &Settings) -> Result<(), AppError> {
            if self.fail_input.load(Ordering::Relaxed) {
                return Err(AppError::Permission("hook install failed".into()));
            }
            self.applied_input.lock().unwrap().push(settings.clone());
            Ok(())
        }
        fn is_main_visible(&self) -> Result<bool, AppError> {
            Ok(self.visible.load(Ordering::Relaxed))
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

    struct MockTray {
        icons: Mutex<Vec<TrayIconState>>,
        synced_checks: Mutex<Vec<Settings>>,
        latest_settings: Mutex<Settings>,
        fail_sync: AtomicBool,
        mono: AtomicBool,
        running: AtomicBool,
    }

    impl Default for MockTray {
        fn default() -> Self {
            Self {
                icons: Mutex::new(Vec::new()),
                synced_checks: Mutex::new(Vec::new()),
                latest_settings: Mutex::new(Settings::default()),
                fail_sync: AtomicBool::new(false),
                mono: AtomicBool::new(false),
                running: AtomicBool::new(true),
            }
        }
    }

    impl TrayGateway for MockTray {
        fn sync_menu_checks(&self, settings: &Settings) {
            self.synced_checks.lock().unwrap().push(settings.clone());
        }

        fn refresh_breeds(
            &self,
            _settings: &Settings,
            _settings_revision: u64,
            _packs: &[crate::domain::pet_pack::PetPackSummary],
            _packs_revision: u64,
        ) -> Result<(), AppError> {
            Ok(())
        }

        fn sync_for_settings(&self, settings: &Settings, _revision: u64) -> Result<(), AppError> {
            if self.fail_sync.load(Ordering::Relaxed) {
                return Err(AppError::Tray("tray ipc failed".into()));
            }
            *self.latest_settings.lock().unwrap() = settings.clone();
            self.sync_menu_checks(settings);
            let icon =
                compute_tray_state(settings, self.is_listener_running(), self.is_mono_mode());
            self.icons.lock().unwrap().push(icon);
            Ok(())
        }

        fn sync_health(
            &self,
            _fallback_settings: &Settings,
            listener_running: bool,
            _health_revision: u64,
            _can_open_privacy_settings: bool,
            health: TrayHealthPresentation,
        ) -> Result<(), AppError> {
            self.running.store(listener_running, Ordering::Relaxed);
            self.icons.lock().unwrap().push(health.icon_state);
            Ok(())
        }

        fn toggle_mono_mode(&self) -> Result<(), AppError> {
            let next = !self.mono.load(Ordering::Relaxed);
            self.mono.store(next, Ordering::Relaxed);
            let s = self.latest_settings.lock().unwrap().clone();
            self.sync_for_settings(&s, 0)
        }

        fn apply_status_override(&self, state: TrayIconState) -> Result<(), AppError> {
            if state == TrayIconState::Template {
                self.mono.store(true, Ordering::Relaxed);
                let s = self.latest_settings.lock().unwrap().clone();
                self.sync_menu_checks(&s);
            }
            self.icons.lock().unwrap().push(state);
            Ok(())
        }

        fn on_system_theme_changed(&self, _light_monochrome: bool) -> Result<(), AppError> {
            Ok(())
        }

        fn is_mono_mode(&self) -> bool {
            self.mono.load(Ordering::Relaxed)
        }

        fn is_listener_running(&self) -> bool {
            self.running.load(Ordering::Relaxed)
        }
    }

    struct MockInputGateway {
        perm_cap: CapabilityState,
        requests: AtomicUsize,
    }

    impl MockInputGateway {
        fn new(perm_cap: CapabilityState) -> Self {
            Self {
                perm_cap,
                requests: AtomicUsize::new(0),
            }
        }
    }

    impl InputPermissionGateway for MockInputGateway {
        fn capability_state(&self, cap: InputCapability) -> CapabilityState {
            match cap {
                InputCapability::InputMonitoringPermission => self.perm_cap,
                _ => CapabilityState::Available,
            }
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
                    input_monitoring: false,
                    accessibility: false,
                    supported: true,
                    listener_running: false,
                    can_request_permission: true,
                    can_open_privacy_settings: true,
                    message: String::new(),
                },
            }
        }

        fn request_input_monitoring(&self) {
            self.requests.fetch_add(1, Ordering::Relaxed);
        }

        fn open_privacy_settings(&self) -> Result<(), AppError> {
            Ok(())
        }
    }

    fn build_pipeline(
        fail_save: bool,
        perm_cap: CapabilityState,
    ) -> (
        SettingsPipeline,
        Arc<MockStore>,
        Arc<MockNotifier>,
        Arc<MockWindow>,
        Arc<MockTray>,
        Arc<MockInputGateway>,
    ) {
        let store = Arc::new(MockStore::new(fail_save));
        let notifier = Arc::new(MockNotifier::default());
        let window = Arc::new(MockWindow::default());
        let tray = Arc::new(MockTray::default());
        let input = Arc::new(MockInputGateway::new(perm_cap));
        let state = Arc::new(Mutex::new(Settings::default()));
        let pipeline = SettingsPipeline::new(
            state,
            store.clone(),
            notifier.clone(),
            window.clone(),
            tray.clone(),
            input.clone(),
        );
        (pipeline, store, notifier, window, tray, input)
    }

    #[test]
    fn update_settings_persists_broadcasts_and_syncs_tray_with_monotonic_revision() {
        let (pipeline, store, notifier, window, tray, _input) =
            build_pipeline(false, CapabilityState::PermissionRequired);
        window.visible.store(false, Ordering::Relaxed);

        let initial_snap = pipeline.get_snapshot();
        assert_eq!(initial_snap.settings.revision, 1);
        assert!(!initial_snap.visible);

        let updated = pipeline
            .update_settings(&serde_json::json!({ "paused": true, "scale": 1.2 }))
            .expect("update should succeed");

        assert_eq!(updated.revision, 2);
        assert!(updated.settings.paused);
        assert!((updated.settings.scale - 1.2).abs() < 1e-9);
        assert_eq!(store.saved.lock().unwrap().len(), 1);
        assert_eq!(notifier.emitted_settings.lock().unwrap().len(), 1);
        assert_eq!(notifier.emitted_settings.lock().unwrap()[0].revision, 2);
        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(window.applied_input.lock().unwrap().len(), 1);
        assert_eq!(
            tray.icons.lock().unwrap().as_slice(),
            &[TrayIconState::Sleep]
        );
        assert_eq!(
            pipeline.get_snapshot().input.cursor,
            CursorPos {
                x: -10000.0,
                y: -10000.0
            }
        );
    }

    #[test]
    fn update_settings_persistence_failure_preserves_state_and_skips_side_effects() {
        let (pipeline, store, notifier, window, tray, input) =
            build_pipeline(true, CapabilityState::PermissionRequired);
        let err = pipeline
            .update_settings(&serde_json::json!({ "paused": true, "inputSyncEnabled": true }))
            .expect_err("persistence failure must return Err");

        assert!(matches!(err, AppError::Persistence(_)));
        assert!(!pipeline.current_settings().paused);
        assert!(!pipeline.current_settings().input_sync_enabled);
        assert_eq!(pipeline.current_versioned_settings().revision, 1);
        assert!(store.saved.lock().unwrap().is_empty());
        assert!(notifier.emitted_settings.lock().unwrap().is_empty());
        assert!(window.applied_window.lock().unwrap().is_empty());
        assert!(window.applied_input.lock().unwrap().is_empty());
        assert!(tray.icons.lock().unwrap().is_empty());
        assert_eq!(input.requests.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn update_settings_notification_failure_still_applies_local_and_resyncs_on_retry() {
        let (pipeline, store, notifier, window, tray, input) =
            build_pipeline(false, CapabilityState::PermissionRequired);
        notifier.fail_emit.store(true, Ordering::Relaxed);

        let err = pipeline
            .update_settings(&serde_json::json!({ "paused": true, "inputSyncEnabled": true }))
            .expect_err("emit failure must return Notification error");
        assert!(matches!(err, AppError::Notification(_)));
        assert_eq!(store.saved.lock().unwrap().len(), 1);

        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(window.applied_input.lock().unwrap().len(), 1);
        assert_eq!(
            tray.icons.lock().unwrap().as_slice(),
            &[TrayIconState::Sleep]
        );
        assert_eq!(input.requests.load(Ordering::Relaxed), 1);

        // 恢复广播后用同值补丁重试，只重跑失败的广播，不重复写盘或重跑已成功的窗口/输入/托盘副作用
        notifier.fail_emit.store(false, Ordering::Relaxed);
        let retried = pipeline
            .update_settings(&serde_json::json!({ "paused": true }))
            .expect("same-value retry should resync broadcast");
        assert_eq!(retried.revision, 2);
        assert_eq!(notifier.emitted_settings.lock().unwrap().len(), 1);
        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(window.applied_input.lock().unwrap().len(), 1);
        assert_eq!(tray.icons.lock().unwrap().len(), 1);
        assert_eq!(store.saved.lock().unwrap().len(), 1);
    }

    #[test]
    fn update_settings_local_failure_retries_only_failed_side_effects() {
        let (pipeline, store, notifier, window, tray, _input) =
            build_pipeline(false, CapabilityState::PermissionRequired);
        window.fail_input.store(true, Ordering::Relaxed);

        let err = pipeline
            .update_settings(&serde_json::json!({ "inputSyncEnabled": true }))
            .expect_err("input apply failure must propagate");
        assert!(matches!(err, AppError::Permission(_)));
        assert_eq!(store.saved.lock().unwrap().len(), 1);
        assert_eq!(notifier.emitted_settings.lock().unwrap().len(), 1);
        // 窗口置顶与托盘在首次已成功执行
        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(tray.icons.lock().unwrap().len(), 1);
        assert!(window.applied_input.lock().unwrap().is_empty());

        // 同值重试：只补跑先前失败的 input apply，不再重复执行 window/tray/save/emit
        window.fail_input.store(false, Ordering::Relaxed);
        let retried = pipeline
            .update_settings(&serde_json::json!({ "inputSyncEnabled": true }))
            .expect("same-value retry should recover input apply");
        assert_eq!(retried.revision, 2);
        assert_eq!(window.applied_input.lock().unwrap().len(), 1);
        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(tray.icons.lock().unwrap().len(), 1);
        assert_eq!(store.saved.lock().unwrap().len(), 1);
        assert_eq!(notifier.emitted_settings.lock().unwrap().len(), 1);
    }

    #[test]
    fn update_settings_tray_failure_retries_only_tray_without_rerunning_input_or_window() {
        let (pipeline, _store, _notifier, window, tray, _input) =
            build_pipeline(false, CapabilityState::PermissionRequired);
        tray.fail_sync.store(true, Ordering::Relaxed);

        let err = pipeline
            .update_settings(&serde_json::json!({ "privacyMode": true }))
            .expect_err("tray sync failure must propagate");
        assert!(matches!(err, AppError::Tray(_)));
        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(window.applied_input.lock().unwrap().len(), 1);
        assert!(tray.icons.lock().unwrap().is_empty());

        // 仅托盘失败后同值重试：绝不重跑 apply_input_settings 或 apply_window_settings
        tray.fail_sync.store(false, Ordering::Relaxed);
        let retried = pipeline
            .update_settings(&serde_json::json!({ "privacyMode": true }))
            .expect("same-value retry should resync tray only");
        assert_eq!(retried.revision, 2);
        assert_eq!(window.applied_window.lock().unwrap().len(), 1);
        assert_eq!(window.applied_input.lock().unwrap().len(), 1);
        assert_eq!(
            tray.icons.lock().unwrap().as_slice(),
            &[TrayIconState::Alert]
        );
    }

    #[test]
    fn toggle_and_select_breed_share_unified_pipeline() {
        let (pipeline, store, _notifier, _window, tray, input) =
            build_pipeline(false, CapabilityState::PermissionRequired);

        let toggled = pipeline
            .toggle_setting("inputSyncEnabled")
            .expect("toggle inputSyncEnabled should succeed");
        assert!(toggled.settings.input_sync_enabled);
        assert_eq!(input.requests.load(Ordering::Relaxed), 1);
        assert_eq!(
            tray.icons.lock().unwrap().last().copied(),
            Some(TrayIconState::Running)
        );

        let breed = pipeline
            .select_breed("black")
            .expect("select_breed should succeed");
        assert_eq!(breed.settings.breed, "black");
        assert_eq!(store.saved.lock().unwrap().len(), 2);

        let same = pipeline
            .select_breed("black")
            .expect("repeating breed should succeed");
        assert_eq!(same.settings.breed, "black");
        assert_eq!(store.saved.lock().unwrap().len(), 2);
        assert_eq!(tray.synced_checks.lock().unwrap().len(), 3);
    }

    #[test]
    fn toggle_input_sync_degrades_gracefully_when_permission_cap_unsupported() {
        let (pipeline, _store, _notifier, _window, _tray, input) =
            build_pipeline(false, CapabilityState::Unsupported);

        let toggled = pipeline
            .toggle_setting("inputSyncEnabled")
            .expect("toggle inputSyncEnabled should succeed even when permission cap unsupported");
        assert!(toggled.settings.input_sync_enabled);
        assert_eq!(input.requests.load(Ordering::Relaxed), 0);
    }
}
