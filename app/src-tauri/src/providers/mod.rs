//! 消费方窄 Provider 契约，仅依赖 domain 层纯类型与错误枚举。

use crate::domain::error::AppError;
use crate::domain::input::{CapabilityState, HitRegion, InputCapability, InputFrame, PanelStatus};
use crate::domain::pet_pack::{PetPackSummary, ReapetBundleV1, ValidatedReapetBundle};
use crate::domain::settings::{Settings, VersionedSettings};
use crate::domain::tray::{TrayHealthPresentation, TrayIconState};

/// 宠物包持久化存储契约：负责用户导入宠物包的列表、存在性检查、读取、原子写入与删除。
pub(crate) trait PetPackStore: Send + Sync {
    fn list(&self) -> Vec<PetPackSummary>;
    fn exists(&self, id: &str) -> bool {
        self.list().iter().any(|p| p.id == id)
    }
    fn read_bundle(&self, id: &str) -> Result<ReapetBundleV1, AppError>;
    fn save_bundle(&self, bundle: &ValidatedReapetBundle) -> Result<PetPackSummary, AppError>;
    fn delete(&self, id: &str) -> Result<(), AppError>;
}

/// 设置持久化存储契约：负责从持久介质加载与原子写盘。
pub(crate) trait SettingsStore: Send + Sync {
    /// 启动加载设置；文件缺失或损坏时内部自愈并回落默认值。
    fn load(&self) -> Settings;
    /// 原子化保存设置；失败返回 `AppError::Persistence`，不静默吞错。
    fn save(&self, settings: &Settings) -> Result<(), AppError>;
}

/// 设置与面板状态广播契约：向前端视图通知带单调版本号的配置或监听状态变化。
pub(crate) trait SettingsNotifier: Send + Sync {
    /// 广播完整设置快照（`pet-settings`）。
    fn emit_settings(&self, payload: &VersionedSettings) -> Result<(), AppError>;
    /// 向设置面板推送权限与隐私状态（`panel-status`）。
    fn emit_panel_status(&self, status: &PanelStatus) -> Result<(), AppError>;
    /// 广播宠物包列表变更通知（`pet-packs-changed`）。
    fn emit_pet_packs_changed(&self) -> Result<(), AppError>;
}

/// 窗口与输入运行时控制契约：拆分为独立副作用入口以便失败隔离与精准重试。
pub(crate) trait WindowController: Send + Sync {
    fn apply_window_settings(&self, settings: &Settings) -> Result<(), AppError>;
    fn apply_input_settings(&self, settings: &Settings) -> Result<(), AppError>;
    fn is_main_visible(&self) -> Result<bool, AppError>;
    fn toggle_main_visibility(&self) -> Result<(), AppError>;
    fn open_settings(&self) -> Result<bool, AppError>;
    fn begin_drag(&self) -> Result<(), AppError>;
    fn reset_position(&self) -> Result<(), AppError>;
    fn reset_window_bounds(&self, width: f64, height: f64) -> Result<(), AppError>;
    fn set_hit_regions(&self, regions: Vec<HitRegion>);
}

/// 全局输入与系统权限网关契约（内建 Capability Discovery）。
pub(crate) trait InputPermissionGateway: Send + Sync {
    fn capability_state(&self, cap: InputCapability) -> CapabilityState;
    fn supports(&self, cap: InputCapability) -> bool {
        matches!(self.capability_state(cap), CapabilityState::Available)
    }
    fn snapshot_frame(&self) -> InputFrame;
    fn request_input_monitoring(&self);
    fn open_privacy_settings(&self) -> Result<(), AppError>;
}

/// 系统托盘网关契约：封装菜单勾选状态、图标切换、健康度防回滚与系统主题同步（需保证并发/主线程时序安全）。
pub(crate) trait TrayGateway: Send + Sync {
    fn sync_menu_checks(&self, settings: &Settings);
    fn refresh_breeds(
        &self,
        settings: &Settings,
        settings_revision: u64,
        packs: &[PetPackSummary],
        packs_revision: u64,
    ) -> Result<(), AppError>;
    fn sync_for_settings(&self, settings: &Settings, revision: u64) -> Result<(), AppError>;
    fn sync_health(
        &self,
        fallback_settings: &Settings,
        listener_running: bool,
        health_revision: u64,
        can_open_privacy_settings: bool,
        health: TrayHealthPresentation,
    ) -> Result<(), AppError>;
    fn toggle_mono_mode(&self) -> Result<(), AppError>;
    fn apply_status_override(&self, state: TrayIconState) -> Result<(), AppError>;
    fn on_system_theme_changed(&self, light_monochrome: bool) -> Result<(), AppError>;
    fn is_mono_mode(&self) -> bool;
    fn is_listener_running(&self) -> bool;
}

/// 应用生命周期控制契约。
pub(crate) trait AppLifecycle: Send + Sync {
    fn quit(&self);
    fn restart(&self) -> Result<(), AppError>;
}
