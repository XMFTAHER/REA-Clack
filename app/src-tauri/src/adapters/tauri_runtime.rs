//! Tauri 运行时适配器：实现 SettingsNotifier、WindowController 与 AppLifecycle。

use std::sync::Arc;

use tauri::{AppHandle, Emitter};

use crate::adapters::settings_window_adapter;
use crate::adapters::window_adapter::{self, HitRegionsState};
use crate::domain::error::AppError;
use crate::domain::input::{HitRegion, PanelStatus};
use crate::domain::settings::{Settings, VersionedSettings};
use crate::providers::{AppLifecycle, SettingsNotifier, WindowController};

pub(crate) struct TauriRuntime {
    app: AppHandle,
    hit_regions: Arc<HitRegionsState>,
}

impl TauriRuntime {
    pub fn new(app: AppHandle, hit_regions: Arc<HitRegionsState>) -> Self {
        Self { app, hit_regions }
    }
}

impl SettingsNotifier for TauriRuntime {
    fn emit_settings(&self, payload: &VersionedSettings) -> Result<(), AppError> {
        self.app
            .emit("pet-settings", payload)
            .map_err(|e| AppError::Notification(e.to_string()))
    }

    fn emit_panel_status(&self, status: &PanelStatus) -> Result<(), AppError> {
        self.app
            .emit_to("settings", "panel-status", status)
            .map_err(|e| AppError::Notification(e.to_string()))
    }

    fn emit_pet_packs_changed(&self) -> Result<(), AppError> {
        self.app
            .emit("pet-packs-changed", ())
            .map_err(|e| AppError::Notification(e.to_string()))
    }
}

impl WindowController for TauriRuntime {
    fn apply_window_settings(&self, settings: &Settings) -> Result<(), AppError> {
        window_adapter::apply_main_window_settings(&self.app, settings)
    }

    fn apply_input_settings(&self, settings: &Settings) -> Result<(), AppError> {
        crate::adapters::platform::window::apply_input_settings(&self.app, settings)
    }

    fn is_main_visible(&self) -> Result<bool, AppError> {
        window_adapter::is_main_visible(&self.app)
    }

    fn toggle_main_visibility(&self) -> Result<(), AppError> {
        window_adapter::toggle_main_visibility(&self.app)
    }

    fn open_settings(&self) -> Result<bool, AppError> {
        settings_window_adapter::open(&self.app)
    }

    fn begin_drag(&self) -> Result<(), AppError> {
        window_adapter::begin_drag(&self.app)
    }

    fn reset_position(&self) -> Result<(), AppError> {
        window_adapter::apply_reset_position(&self.app)
    }

    fn reset_window_bounds(&self, width: f64, height: f64) -> Result<(), AppError> {
        window_adapter::reset_window_bounds(&self.app, width, height)
    }

    fn set_hit_regions(&self, regions: Vec<HitRegion>) {
        *self.hit_regions.regions.lock().unwrap() = regions;
    }
}

impl AppLifecycle for TauriRuntime {
    fn quit(&self) {
        log::info!("请求退出应用");
        self.app.exit(0);
    }

    fn restart(&self) -> Result<(), AppError> {
        log::info!("请求重启应用");
        crate::adapters::platform::window::restart_app(&self.app)
    }
}
