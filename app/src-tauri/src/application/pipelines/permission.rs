//! 权限与输入健康度编排管线（基于 Capability Discovery 按能力降级并透传失败）。

use std::sync::Arc;

use crate::application::abilities::tray::compute_tray_health;
use crate::domain::error::AppError;
use crate::domain::input::{CapabilityState, InputCapability, InputFrame, PanelStatus};
use crate::domain::settings::Settings;
use crate::providers::{InputPermissionGateway, SettingsNotifier, TrayGateway};

pub(crate) struct PermissionPipeline {
    input_gateway: Arc<dyn InputPermissionGateway>,
    tray: Arc<dyn TrayGateway>,
    notifier: Arc<dyn SettingsNotifier>,
}

impl PermissionPipeline {
    pub fn new(
        input_gateway: Arc<dyn InputPermissionGateway>,
        tray: Arc<dyn TrayGateway>,
        notifier: Arc<dyn SettingsNotifier>,
    ) -> Self {
        Self {
            input_gateway,
            tray,
            notifier,
        }
    }

    /// 按能力发现触发输入监控授权请求；若系统未弹窗导致仍缺权限，则自动打开隐私设置兜底并透传失败。
    pub fn request_input_monitoring(&self) -> Result<InputFrame, AppError> {
        if !self
            .input_gateway
            .supports(InputCapability::InputMonitoringPermission)
            && self
                .input_gateway
                .capability_state(InputCapability::InputMonitoringPermission)
                == CapabilityState::PermissionRequired
        {
            self.input_gateway.request_input_monitoring();
            if self
                .input_gateway
                .capability_state(InputCapability::InputMonitoringPermission)
                == CapabilityState::PermissionRequired
            {
                self.input_gateway.open_privacy_settings()?;
            }
        }
        Ok(self.input_gateway.snapshot_frame())
    }

    /// 打开系统隐私设置面板；在不支持该扩展能力的平台上返回显式拒绝，避免伪报成功。
    pub fn open_privacy_settings(&self) -> Result<(), AppError> {
        match self
            .input_gateway
            .capability_state(InputCapability::InputMonitoringPermission)
        {
            CapabilityState::Unsupported => Err(AppError::Permission(
                "当前平台不支持系统输入监控设置入口".into(),
            )),
            CapabilityState::Available
            | CapabilityState::PermissionRequired
            | CapabilityState::Unavailable => self.input_gateway.open_privacy_settings(),
        }
    }

    /// 同步输入监听健康度到托盘图标、悬停提示及设置面板状态（不覆盖已提交设置）。
    pub fn sync_input_health(
        &self,
        settings: &Settings,
        listener_running: bool,
        panel_status: Option<&PanelStatus>,
    ) {
        let can_open_privacy_settings = self
            .input_gateway
            .capability_state(InputCapability::InputMonitoringPermission)
            != CapabilityState::Unsupported;
        let health = compute_tray_health(
            settings,
            listener_running,
            self.tray.is_mono_mode(),
            can_open_privacy_settings,
        );
        let health_revision = panel_status.map_or(0, |s| s.revision);
        if let Err(err) = self.tray.sync_health(
            settings,
            listener_running,
            health_revision,
            can_open_privacy_settings,
            health,
        ) {
            log::warn!("同步输入监听托盘图标失败: {err}");
        }
        if let Some(status) = panel_status {
            let _ = self.notifier.emit_panel_status(status);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::input::{Permissions, NO_CURSOR};
    use crate::domain::settings::VersionedSettings;
    use crate::domain::tray::{TrayHealthPresentation, TrayIconState};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct MockInputGateway {
        perm_cap: Mutex<CapabilityState>,
        grant_on_request: bool,
        requests: AtomicUsize,
        open_calls: AtomicUsize,
        fail_open: bool,
    }

    impl MockInputGateway {
        fn new(perm_cap: CapabilityState, grant_on_request: bool, fail_open: bool) -> Self {
            Self {
                perm_cap: Mutex::new(perm_cap),
                grant_on_request,
                requests: AtomicUsize::new(0),
                open_calls: AtomicUsize::new(0),
                fail_open,
            }
        }

        fn current_cap(&self) -> CapabilityState {
            *self.perm_cap.lock().unwrap()
        }
    }

    impl InputPermissionGateway for MockInputGateway {
        fn capability_state(&self, cap: InputCapability) -> CapabilityState {
            let current = self.current_cap();
            match cap {
                InputCapability::InputMonitoringPermission => current,
                InputCapability::TrackpadGesture => {
                    if current == CapabilityState::Unsupported {
                        CapabilityState::Unsupported
                    } else {
                        CapabilityState::Available
                    }
                }
                _ => CapabilityState::Available,
            }
        }

        fn snapshot_frame(&self) -> InputFrame {
            let current = self.current_cap();
            let supported = current != CapabilityState::Unsupported;
            InputFrame {
                seq: 0,
                revision: 1,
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
                    input_monitoring: current == CapabilityState::Available,
                    accessibility: false,
                    supported,
                    listener_running: false,
                    can_request_permission: supported,
                    can_open_privacy_settings: supported,
                    message: if current == CapabilityState::PermissionRequired {
                        "需要授权".into()
                    } else {
                        String::new()
                    },
                },
            }
        }

        fn request_input_monitoring(&self) {
            self.requests.fetch_add(1, Ordering::Relaxed);
            if self.grant_on_request {
                *self.perm_cap.lock().unwrap() = CapabilityState::Available;
            }
        }

        fn open_privacy_settings(&self) -> Result<(), AppError> {
            self.open_calls.fetch_add(1, Ordering::Relaxed);
            if self.fail_open {
                Err(AppError::Permission("cannot open".into()))
            } else {
                Ok(())
            }
        }
    }

    struct MockTray {
        icons: Mutex<Vec<TrayIconState>>,
        tooltips: Mutex<Vec<String>>,
        health_revisions: Mutex<Vec<u64>>,
        mono: AtomicBool,
        running: AtomicBool,
    }

    impl Default for MockTray {
        fn default() -> Self {
            Self {
                icons: Mutex::new(Vec::new()),
                tooltips: Mutex::new(Vec::new()),
                health_revisions: Mutex::new(Vec::new()),
                mono: AtomicBool::new(false),
                running: AtomicBool::new(true),
            }
        }
    }

    impl TrayGateway for MockTray {
        fn sync_menu_checks(&self, _settings: &Settings) {}
        fn refresh_breeds(
            &self,
            _settings: &Settings,
            _settings_revision: u64,
            _packs: &[crate::domain::pet_pack::PetPackSummary],
            _packs_revision: u64,
        ) -> Result<(), AppError> {
            Ok(())
        }
        fn sync_for_settings(&self, _settings: &Settings, _revision: u64) -> Result<(), AppError> {
            Ok(())
        }
        fn sync_health(
            &self,
            _fallback_settings: &Settings,
            listener_running: bool,
            health_revision: u64,
            _can_open_privacy_settings: bool,
            health: TrayHealthPresentation,
        ) -> Result<(), AppError> {
            self.running.store(listener_running, Ordering::Relaxed);
            self.health_revisions.lock().unwrap().push(health_revision);
            self.icons.lock().unwrap().push(health.icon_state);
            self.tooltips
                .lock()
                .unwrap()
                .push(health.tooltip.to_string());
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
            self.mono.load(Ordering::Relaxed)
        }
        fn is_listener_running(&self) -> bool {
            self.running.load(Ordering::Relaxed)
        }
    }

    #[derive(Default)]
    struct MockNotifier {
        panel_statuses: Mutex<Vec<PanelStatus>>,
    }

    impl SettingsNotifier for MockNotifier {
        fn emit_settings(&self, _payload: &VersionedSettings) -> Result<(), AppError> {
            Ok(())
        }
        fn emit_panel_status(&self, status: &PanelStatus) -> Result<(), AppError> {
            self.panel_statuses.lock().unwrap().push(status.clone());
            Ok(())
        }
        fn emit_pet_packs_changed(&self) -> Result<(), AppError> {
            Ok(())
        }
    }

    #[test]
    fn request_input_monitoring_falls_back_to_open_privacy_when_still_required() {
        let input = Arc::new(MockInputGateway::new(
            CapabilityState::PermissionRequired,
            false,
            false,
        ));
        let tray = Arc::new(MockTray::default());
        let notifier = Arc::new(MockNotifier::default());
        let pipeline = PermissionPipeline::new(input.clone(), tray, notifier);

        assert!(!input.supports(InputCapability::InputMonitoringPermission));
        assert!(input.supports(InputCapability::TrackpadGesture));

        let frame = pipeline.request_input_monitoring().unwrap();
        assert_eq!(input.requests.load(Ordering::Relaxed), 1);
        assert_eq!(input.open_calls.load(Ordering::Relaxed), 1);
        assert!(!frame.permissions.input_monitoring);
        assert_eq!(frame.permissions.message, "需要授权");
    }

    #[test]
    fn request_input_monitoring_propagates_fallback_open_failure() {
        let input = Arc::new(MockInputGateway::new(
            CapabilityState::PermissionRequired,
            false,
            true,
        ));
        let tray = Arc::new(MockTray::default());
        let notifier = Arc::new(MockNotifier::default());
        let pipeline = PermissionPipeline::new(input.clone(), tray, notifier);

        let err = pipeline
            .request_input_monitoring()
            .expect_err("fallback open failure must propagate");
        assert_eq!(input.requests.load(Ordering::Relaxed), 1);
        assert_eq!(input.open_calls.load(Ordering::Relaxed), 1);
        assert!(matches!(err, AppError::Permission(_)));
    }

    #[test]
    fn request_input_monitoring_skips_privacy_fallback_when_granted() {
        let input = Arc::new(MockInputGateway::new(
            CapabilityState::PermissionRequired,
            true,
            false,
        ));
        let tray = Arc::new(MockTray::default());
        let notifier = Arc::new(MockNotifier::default());
        let pipeline = PermissionPipeline::new(input.clone(), tray, notifier);

        let frame = pipeline.request_input_monitoring().unwrap();
        assert_eq!(input.requests.load(Ordering::Relaxed), 1);
        assert_eq!(input.open_calls.load(Ordering::Relaxed), 0);
        assert!(frame.permissions.input_monitoring);
    }

    #[test]
    fn unsupported_extended_capabilities_reject_privacy_settings_explicitly() {
        let input = Arc::new(MockInputGateway::new(
            CapabilityState::Unsupported,
            false,
            true,
        ));
        let tray = Arc::new(MockTray::default());
        let notifier = Arc::new(MockNotifier::default());
        let pipeline = PermissionPipeline::new(input.clone(), tray, notifier);

        assert!(!input.supports(InputCapability::TrackpadGesture));
        assert!(!input.supports(InputCapability::InputMonitoringPermission));

        let frame = pipeline.request_input_monitoring().unwrap();
        assert_eq!(input.requests.load(Ordering::Relaxed), 0);
        assert_eq!(input.open_calls.load(Ordering::Relaxed), 0);
        assert!(!frame.permissions.supported);

        let err = pipeline
            .open_privacy_settings()
            .expect_err("unsupported platform must return explicit rejection");
        assert!(matches!(err, AppError::Permission(_)));
        assert_eq!(input.open_calls.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn open_privacy_settings_propagates_execution_failure_when_supported() {
        let input = Arc::new(MockInputGateway::new(
            CapabilityState::PermissionRequired,
            false,
            true,
        ));
        let tray = Arc::new(MockTray::default());
        let notifier = Arc::new(MockNotifier::default());
        let pipeline = PermissionPipeline::new(input.clone(), tray, notifier);

        let err = pipeline
            .open_privacy_settings()
            .expect_err("open_privacy_settings failure should propagate");
        assert_eq!(input.open_calls.load(Ordering::Relaxed), 1);
        assert!(matches!(err, AppError::Permission(_)));
    }

    #[test]
    fn sync_input_health_updates_tray_alert_tooltip_and_panel_status_per_capability() {
        let input = Arc::new(MockInputGateway::new(
            CapabilityState::PermissionRequired,
            false,
            false,
        ));
        let tray = Arc::new(MockTray::default());
        let notifier = Arc::new(MockNotifier::default());
        let pipeline = PermissionPipeline::new(input.clone(), tray.clone(), notifier.clone());

        let settings = Settings {
            input_sync_enabled: true,
            paused: false,
            ..Settings::default()
        };
        let status = PanelStatus {
            revision: 1,
            permissions: Permissions {
                input_monitoring: false,
                accessibility: false,
                supported: true,
                listener_running: false,
                can_request_permission: true,
                can_open_privacy_settings: true,
                message: "未取得权限".into(),
            },
            privacy: false,
            system_privacy: false,
            paused: false,
            typing_active: false,
        };

        pipeline.sync_input_health(&settings, false, Some(&status));
        assert!(!tray.is_listener_running());
        assert_eq!(
            tray.icons.lock().unwrap().as_slice(),
            &[TrayIconState::Alert]
        );
        assert_eq!(
            tray.tooltips.lock().unwrap().as_slice(),
            &["REA Clack Pet — 输入监控未生效（打开设置重新授权）"]
        );
        assert_eq!(
            notifier.panel_statuses.lock().unwrap().as_slice(),
            &[status]
        );

        // Windows 风格（不支持输入监控设置入口）下的失败提示文案
        *input.perm_cap.lock().unwrap() = CapabilityState::Unsupported;
        pipeline.sync_input_health(&settings, false, None);
        assert_eq!(
            tray.tooltips.lock().unwrap().last().map(String::as_str),
            Some("REA Clack Pet — 输入钩子未生效（请检查权限或重启应用）")
        );

        pipeline.sync_input_health(&settings, true, None);
        assert!(tray.is_listener_running());
        assert_eq!(
            tray.icons.lock().unwrap().as_slice(),
            &[
                TrayIconState::Alert,
                TrayIconState::Alert,
                TrayIconState::Running
            ]
        );
        assert_eq!(
            tray.tooltips.lock().unwrap().last().map(String::as_str),
            Some("REA Clack Pet")
        );
    }
}
