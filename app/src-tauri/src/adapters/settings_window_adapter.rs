//! 设置窗口适配器：启动时预创建(隐藏)、打开显示、关闭即隐藏保活。

use tauri::{AppHandle, Manager};

use crate::domain::error::AppError;

pub(crate) const SETTINGS_LABEL: &str = "settings";
const SETTINGS_W: f64 = 740.0;
const SETTINGS_H: f64 = 660.0;

/// 启动时预创建隐藏窗口(在 setup 主线程调用,避免运行时创建的线程问题)
pub(crate) fn create_hidden(app: &AppHandle) -> Result<(), AppError> {
    tauri::WebviewWindowBuilder::new(
        app,
        SETTINGS_LABEL,
        tauri::WebviewUrl::App("settings.html".into()),
    )
    .title("REA Clack Pet 设置")
    .inner_size(SETTINGS_W, SETTINGS_H)
    .min_inner_size(560.0, 520.0)
    .resizable(true)
    .visible(false)
    .build()
    .map_err(|e| AppError::Window(e.to_string()))?;
    Ok(())
}

/// 打开(显示并聚焦)设置窗口;返回 true 表示窗口已可见
pub(crate) fn open(app: &AppHandle) -> Result<bool, AppError> {
    if let Some(win) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.unminimize();
        return Ok(true);
    }
    // 兜底:预创建失败时尝试运行时创建
    create_hidden(app)?;
    if let Some(win) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(true);
    }
    Err(AppError::Window("设置窗口创建失败".into()))
}

/// 关闭行为:隐藏而非销毁(注册于 on_window_event)
pub(crate) fn on_close_requested(win: &tauri::Window) {
    let _ = win.hide();
}
