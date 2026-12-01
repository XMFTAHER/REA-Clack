//! REA Clack Pet —— 库入口(Tauri 2 四层架构)

pub(crate) mod adapters;
pub(crate) mod application;
pub(crate) mod composition;
pub(crate) mod domain;
pub(crate) mod entrypoints;
pub(crate) mod providers;

use tauri::{Emitter, Manager, WindowEvent};

use crate::adapters::settings_window_adapter;
use crate::entrypoints::commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // 单实例:重复启动 → 聚焦既有主窗并广播 show(single-instance 插件必须最先注册)
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.show();
        }
        // 重复启动时打开设置窗口(用户可见入口)
        let _ = settings_window_adapter::open(app);
        let _ = app.emit("pet-action", "show");
    }));

    builder
        .invoke_handler(tauri::generate_handler![
            commands::get_state,
            commands::get_settings_state,
            commands::update_settings,
            commands::quit_app,
            commands::restart_app,
            commands::app_version,
            commands::main_window_visible,
            commands::open_settings,
            commands::set_tray_status,
            commands::request_input_permission,
            commands::open_privacy_settings,
            commands::set_hit_regions,
            commands::begin_drag,
            commands::reset_position,
            commands::reset_window_bounds,
            commands::list_pet_packs,
            commands::read_pet_pack,
            commands::import_pet_pack,
            commands::export_pet_pack,
            commands::delete_pet_pack,
        ])
        .setup(|app| composition::bootstrap(app))
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => match window.label() {
                settings_window_adapter::SETTINGS_LABEL => {
                    // 设置窗口关闭 → 阻止销毁并隐藏(保活)
                    api.prevent_close();
                    settings_window_adapter::on_close_requested(window);
                }
                "main" => {
                    // 主窗关闭请求:阻止销毁并隐藏，桌宠退出统一走 quit_app
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit("pet-action", "hide");
                }
                _ => {}
            },
            WindowEvent::ThemeChanged(_) | WindowEvent::Focused(true) => {
                if let Some(runtime) = window.app_handle().try_state::<composition::AppRuntime>() {
                    runtime.on_system_theme_changed();
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("Tauri 运行失败");
}
