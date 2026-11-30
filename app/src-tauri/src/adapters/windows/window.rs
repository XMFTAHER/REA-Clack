//! Windows 窗口与托盘平台适配细节。

#![cfg(windows)]

use core::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{App, AppHandle, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows::core::w;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

use crate::adapters::window_adapter::{
    compute_primary_center_physical_from_logical, WINDOW_H, WINDOW_W,
};
use crate::adapters::windows::input;
use crate::domain::error::AppError;
use crate::domain::settings::Settings;

pub(crate) const TRAY_PREFERS_TEMPLATED: bool = false;
pub(crate) const TRAY_MENU_ON_LEFT_CLICK: bool = false;
pub(crate) const TRAY_DEFAULT_USE_44: bool = false;

static RESTART_REQUESTED: AtomicBool = AtomicBool::new(false);

/// 读取 Windows 任务栏浅色/深色主题（`SystemUsesLightTheme`）：
/// - `0`（深色任务栏）或读取失败 → 返回 `true`（选用白色单色图标）；
/// - `1`（浅色任务栏）→ 返回 `false`（选用黑色单色图标）。
pub(crate) fn tray_prefers_light_monochrome() -> bool {
    let mut val: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut val as *mut u32).cast::<c_void>()),
            Some(&mut size),
        )
    };
    if status == ERROR_SUCCESS && size == std::mem::size_of::<u32>() as u32 {
        val == 0
    } else {
        true
    }
}

pub(crate) fn configure_app_policy(_app: &mut App) {}

pub(crate) fn cursor_scale(win: &WebviewWindow) -> Option<f64> {
    win.scale_factor().ok()
}

/// Windows 虚拟桌面采用物理像素坐标系：先按目标主屏缩放预估目标物理尺寸完成首次迁移，
/// 再在跨屏 DPI 缩放生效后按实际 `outer_size` 与 `scale_factor` 二次校准居中位置。
pub(crate) fn position_main_window_centered(
    win: &WebviewWindow,
    monitor: &Monitor,
) -> Result<(), AppError> {
    let mpos = monitor.position();
    let msize = monitor.size();
    let mscale = monitor.scale_factor();
    let fallback_scale = if mscale > 0.0 && mscale.is_finite() {
        mscale
    } else {
        1.0
    };
    let current_scale = win.scale_factor().unwrap_or(fallback_scale);
    let win_phys = win.outer_size().unwrap_or_else(|_| {
        PhysicalSize::new(
            (WINDOW_W * current_scale).round() as u32,
            (WINDOW_H * current_scale).round() as u32,
        )
    });
    let (x1, y1) = compute_primary_center_physical_from_logical(
        (mpos.x, mpos.y),
        (msize.width, msize.height),
        mscale,
        (win_phys.width, win_phys.height),
        current_scale,
    );
    win.set_position(PhysicalPosition::new(x1, y1))
        .map_err(|e| AppError::Window(e.to_string()))?;

    let post_scale = win.scale_factor().unwrap_or(fallback_scale);
    if let Ok(post_phys) = win.outer_size() {
        let (x2, y2) = compute_primary_center_physical_from_logical(
            (mpos.x, mpos.y),
            (msize.width, msize.height),
            mscale,
            (post_phys.width, post_phys.height),
            post_scale,
        );
        if (x2, y2) != (x1, y1) {
            win.set_position(PhysicalPosition::new(x2, y2))
                .map_err(|e| AppError::Window(e.to_string()))?;
        }
    }
    Ok(())
}

pub(crate) fn apply_input_settings(app: &AppHandle, settings: &Settings) -> Result<(), AppError> {
    input::apply_flags(settings.privacy_mode, settings.paused);
    input::apply_enabled(app, settings.input_sync_enabled)
}

pub(crate) fn restart_app(app: &AppHandle) -> Result<(), AppError> {
    let exe =
        std::env::current_exe().map_err(|e| AppError::Window(format!("无法定位应用路径: {e}")))?;
    if !exe.is_file() {
        return Err(AppError::Window(format!(
            "重启目标不存在: {}",
            exe.display()
        )));
    }
    if RESTART_REQUESTED.swap(true, Ordering::AcqRel) {
        return Err(AppError::Window("应用已在重启中，请勿重复操作".into()));
    }
    app.restart()
}
