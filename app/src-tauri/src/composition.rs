//! 显式装配根：组装具体 Adapters 并注入到 Pipelines，注册 AppRuntime 与启动后台服务。

use std::sync::{Arc, Mutex};

use tauri::Manager;

use crate::adapters::fs_pet_pack_store::FsPetPackStore;
use crate::adapters::fs_settings_store::FsSettingsStore;
use crate::adapters::platform::input as platform_input;
use crate::adapters::platform::window as platform_window;
use crate::adapters::settings_window_adapter;
use crate::adapters::tauri_runtime::TauriRuntime;
use crate::adapters::tray_adapter::{self, TauriTrayGateway};
use crate::adapters::window_adapter::{self, HitRegionsState};
use crate::application::abilities::tray::compute_tray_state;
use crate::application::pipelines::permission::PermissionPipeline;
use crate::application::pipelines::pet_pack::{sanitize_startup_breed, PetPackPipeline};
use crate::application::pipelines::settings::SettingsPipeline;
use crate::domain::input::PanelStatus;
use crate::domain::settings::{Settings, APP_VERSION};
use crate::domain::tray::TrayAction;
use crate::providers::{
    AppLifecycle, PetPackStore, SettingsStore, TrayGateway, WindowController,
};

#[cfg(target_os = "macos")]
use crate::adapters::macos::input::MacOSInputAdapter as PlatformInputAdapter;
#[cfg(windows)]
use crate::adapters::windows::input::WindowsInputAdapter as PlatformInputAdapter;

#[derive(Clone)]
pub(crate) struct AppRuntime {
    pub settings: Arc<SettingsPipeline>,
    pub pet_pack: Arc<PetPackPipeline>,
    pub permission: Arc<PermissionPipeline>,
    pub window: Arc<dyn WindowController>,
    pub tray: Arc<dyn TrayGateway>,
    pub lifecycle: Arc<dyn AppLifecycle>,
}

impl AppRuntime {
    pub fn handle_tray_action(&self, action: TrayAction) {
        match action {
            TrayAction::ToggleVisible => {
                let _ = self.window.toggle_main_visibility();
            }
            TrayAction::OpenSettings => {
                let _ = self.window.open_settings();
            }
            TrayAction::SelectBreed(breed) => {
                let _ = self.settings.select_breed(&breed);
            }
            TrayAction::TogglePause => {
                let _ = self.settings.toggle_setting("paused");
            }
            TrayAction::TogglePrivacy => {
                let _ = self.settings.toggle_setting("privacyMode");
            }
            TrayAction::ToggleClickThrough => {
                let _ = self.settings.toggle_setting("clickThrough");
            }
            TrayAction::ToggleInputSync => {
                let _ = self.settings.toggle_setting("inputSyncEnabled");
            }
            TrayAction::ToggleMonoMode => {
                self.settings.toggle_tray_mono();
            }
            TrayAction::ResetPosition => {
                let _ = self.window.reset_position();
            }
            TrayAction::Quit => {
                self.lifecycle.quit();
            }
        }
    }

    pub fn on_system_theme_changed(&self) {
        let light_mono = platform_window::tray_prefers_light_monochrome();
        if let Err(err) = self.tray.on_system_theme_changed(light_mono) {
            log::warn!("系统主题变更刷新托盘图标失败: {err}");
        }
    }
}

pub(crate) fn bootstrap(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    platform_window::configure_app_policy(app);

    let handle = app.handle().clone();
    let main_thread_id = std::thread::current().id();
    let store = Arc::new(FsSettingsStore::new(handle.clone()));
    let pet_pack_store = Arc::new(FsPetPackStore::new(handle.clone()));
    let initial_packs = pet_pack_store.list();
    let mut loaded = store.load();
    if sanitize_startup_breed(&mut loaded, &initial_packs) {
        log::warn!("启动设置中的角色未安装，已回落为默认角色 bingo");
    }
    let settings_state = Arc::new(Mutex::new(loaded.clone()));
    let hit_regions = Arc::new(HitRegionsState::default());

    let tauri_runtime = Arc::new(TauriRuntime::new(handle.clone(), Arc::clone(&hit_regions)));
    let tray_gateway = Arc::new(TauriTrayGateway::new(handle.clone(), main_thread_id));
    let input_gateway = Arc::new(PlatformInputAdapter::new());

    let settings_pipeline = Arc::new(
        SettingsPipeline::new(
            Arc::clone(&settings_state),
            store,
            tauri_runtime.clone(),
            tauri_runtime.clone(),
            tray_gateway.clone(),
            input_gateway.clone(),
        )
        .with_pet_pack_store(pet_pack_store.clone()),
    );
    let pet_pack_pipeline = Arc::new(PetPackPipeline::new(
        pet_pack_store,
        settings_pipeline.clone(),
        tray_gateway.clone(),
        tauri_runtime.clone(),
    ));
    let permission_pipeline = Arc::new(PermissionPipeline::new(
        input_gateway,
        tray_gateway.clone(),
        tauri_runtime.clone(),
    ));

    let runtime = AppRuntime {
        settings: settings_pipeline,
        pet_pack: pet_pack_pipeline,
        permission: permission_pipeline,
        window: tauri_runtime.clone(),
        tray: tray_gateway.clone(),
        lifecycle: tauri_runtime,
    };
    app.manage(runtime.clone());

    let init_icon_state = compute_tray_state(
        &loaded,
        tray_gateway.is_listener_running(),
        tray_gateway.is_mono_mode(),
    );
    let tray_runtime = runtime.clone();
    tray_adapter::setup(
        &handle,
        &loaded,
        &initial_packs,
        init_icon_state,
        tray_gateway.as_ref(),
        Arc::new(move |action| tray_runtime.handle_tray_action(action)),
    )?;

    window_adapter::ensure_visible(&handle);
    settings_window_adapter::create_hidden(&handle).map_err(|e| e.to_string())?;
    window_adapter::spawn_clickthrough_watcher(
        handle.clone(),
        Arc::clone(&settings_state),
        Arc::clone(&hit_regions),
    );

    let perm_pipeline = Arc::clone(&runtime.permission);
    let health_cb = Arc::new(move |s: &Settings, running: bool, status: &PanelStatus| {
        perm_pipeline.sync_input_health(s, running, Some(status));
    });
    platform_input::start_emitter(&handle, Arc::clone(&settings_state), health_cb);

    runtime.settings.apply_startup_settings(&loaded);
    log::info!(
        "REA Clack Pet 启动,版本 {}(输入同步: {})",
        APP_VERSION,
        if loaded.input_sync_enabled {
            "已授权"
        } else {
            "关闭"
        }
    );
    Ok(())
}
