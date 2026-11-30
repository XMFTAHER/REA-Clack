//! 窗口行为适配器：拖动 / 跨平台主屏居中重置 / 尺寸校准 / 命中区域白名单穿透 watcher。

use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, PhysicalSize, WebviewWindow};

use crate::domain::error::AppError;
use crate::domain::input::{is_interactive_at, CursorPos, HitRegion};
use crate::domain::settings::Settings;

pub(crate) const WINDOW_W: f64 = 564.0;
pub(crate) const WINDOW_H: f64 = 480.0;

#[derive(Default)]
pub(crate) struct HitRegionsState {
    pub regions: Mutex<Vec<HitRegion>>,
}

pub(crate) fn ensure_visible(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
    }
}

pub(crate) fn is_main_visible(app: &AppHandle) -> Result<bool, AppError> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::Window("main 窗口不存在".into()))?;
    win.is_visible()
        .map_err(|e| AppError::Window(e.to_string()))
}

pub(crate) fn toggle_main_visibility(app: &AppHandle) -> Result<(), AppError> {
    if let Some(win) = app.get_webview_window("main") {
        match win.is_visible() {
            Ok(true) => {
                let _ = win.hide();
                let _ = app.emit("pet-action", "hide");
            }
            Ok(false) => {
                let _ = win.show();
                let _ = app.emit("pet-action", "show");
            }
            Err(_) => {}
        }
    }
    Ok(())
}

pub(crate) fn begin_drag(app: &AppHandle) -> Result<(), AppError> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::Window("main 窗口不存在".into()))?;
    win.start_dragging()
        .map_err(|e| AppError::Window(e.to_string()))
}

/// 纯函数（macOS 逻辑点坐标）：分别基于显示器 `monitor_scale` 将主屏物理原点与物理尺寸换算为全局逻辑点坐标，
/// 再减去窗口自身逻辑宽高，消除跨屏混合 DPI（如 1x↔2x）下的错位。
#[allow(dead_code)]
pub(crate) fn compute_primary_center_logical_pos(
    monitor_pos_px: (i32, i32),
    monitor_size_px: (u32, u32),
    monitor_scale: f64,
    window_logical_size: (f64, f64),
) -> (f64, f64) {
    let scale = if monitor_scale > 0.0 && monitor_scale.is_finite() {
        monitor_scale
    } else {
        1.0
    };
    let mx = f64::from(monitor_pos_px.0) / scale;
    let my = f64::from(monitor_pos_px.1) / scale;
    let mw = f64::from(monitor_size_px.0) / scale;
    let mh = f64::from(monitor_size_px.1) / scale;
    (
        mx + (mw - window_logical_size.0) / 2.0,
        my + (mh - window_logical_size.1) / 2.0,
    )
}

/// 纯函数（Windows 物理像素坐标）：直接在虚拟桌面物理坐标系下用主屏物理原点、主屏物理尺寸与窗口物理尺寸计算居中坐标。
#[allow(dead_code)]
pub(crate) fn compute_primary_center_physical_pos(
    monitor_pos_px: (i32, i32),
    monitor_size_px: (u32, u32),
    window_size_px: (u32, u32),
) -> (i32, i32) {
    let mx = i64::from(monitor_pos_px.0);
    let my = i64::from(monitor_pos_px.1);
    let mw = i64::from(monitor_size_px.0);
    let mh = i64::from(monitor_size_px.1);
    let ww = i64::from(window_size_px.0);
    let wh = i64::from(window_size_px.1);
    ((mx + (mw - ww) / 2) as i32, (my + (mh - wh) / 2) as i32)
}

/// 纯函数（Windows 跨 DPI 物理像素居中）：先按当前缩放把窗口外框换算回逻辑尺寸，
/// 再按目标显示器 `monitor_scale` 换算为目标物理宽高，消除跨屏迁移前的尺寸失真。
#[allow(dead_code)]
pub(crate) fn compute_primary_center_physical_from_logical(
    monitor_pos_px: (i32, i32),
    monitor_size_px: (u32, u32),
    monitor_scale: f64,
    window_outer_px: (u32, u32),
    window_current_scale: f64,
) -> (i32, i32) {
    let target_scale = if monitor_scale > 0.0 && monitor_scale.is_finite() {
        monitor_scale
    } else {
        1.0
    };
    let current_scale = if window_current_scale > 0.0 && window_current_scale.is_finite() {
        window_current_scale
    } else {
        1.0
    };
    let expected_w = (f64::from(window_outer_px.0) / current_scale * target_scale)
        .round()
        .max(1.0) as u32;
    let expected_h = (f64::from(window_outer_px.1) / current_scale * target_scale)
        .round()
        .max(1.0) as u32;
    compute_primary_center_physical_pos(monitor_pos_px, monitor_size_px, (expected_w, expected_h))
}

pub(crate) fn apply_reset_position(app: &AppHandle) -> Result<(), AppError> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::Window("main 窗口不存在".into()))?;

    let monitor = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| win.current_monitor().ok().flatten());

    if let Some(m) = monitor {
        crate::adapters::platform::window::position_main_window_centered(&win, &m)
    } else {
        win.center().map_err(|e| AppError::Window(e.to_string()))
    }
}

pub(crate) fn reset_window_bounds(
    app: &AppHandle,
    width: f64,
    height: f64,
) -> Result<(), AppError> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::Window("main 窗口不存在".into()))?;
    win.set_size(PhysicalSize::new(width as u32, height as u32))
        .map_err(|e| AppError::Window(e.to_string()))
}

pub(crate) fn apply_main_window_settings(app: &AppHandle, s: &Settings) -> Result<(), AppError> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::Window("main 窗口不存在".into()))?;
    win.set_always_on_top(s.always_on_top)
        .map_err(|e| AppError::Window(e.to_string()))
}

pub(crate) fn cursor_in_window(win: &WebviewWindow) -> Option<CursorPos> {
    let cursor = win.cursor_position().ok()?;
    let origin = win.outer_position().ok()?;
    let window_scale = win.scale_factor().ok()?;
    let cursor_scale = crate::adapters::platform::window::cursor_scale(win)?;
    Some(CursorPos {
        x: cursor.x / cursor_scale - f64::from(origin.x) / window_scale,
        y: cursor.y / cursor_scale - f64::from(origin.y) / window_scale,
    })
}

/// 穿透 watcher:命中区域白名单常驻生效(33ms 轮询)
pub(crate) fn spawn_clickthrough_watcher(
    app: AppHandle,
    settings: Arc<Mutex<Settings>>,
    hit_regions: Arc<HitRegionsState>,
) {
    std::thread::spawn(move || {
        let mut last_interactive: Option<bool> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(33));
            let Some(win) = app.get_webview_window("main") else {
                continue;
            };
            let click_through = settings.lock().unwrap().click_through;
            let Some(cursor) = cursor_in_window(&win) else {
                continue;
            };
            let regions = hit_regions.regions.lock().unwrap().clone();
            let interactive = is_interactive_at(&regions, cursor, click_through);

            if last_interactive != Some(interactive) {
                // 区域内 → 可交互(false = 不忽略光标事件)
                let _ = win.set_ignore_cursor_events(!interactive);
                last_interactive = Some(interactive);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_primary_center_logical_pos_handles_mixed_dpi_monitors() {
        // macOS：1x 副屏窗口 (564x480 logical) 重置到 2x Retina 主屏 (0,0), 2880x1800 physical (= 1440x900 logical)
        let (x, y) = compute_primary_center_logical_pos((0, 0), (2880, 1800), 2.0, (564.0, 480.0));
        assert!((x - 438.0).abs() < 1e-6);
        assert!((y - 210.0).abs() < 1e-6);

        // macOS：2x Retina 窗口 (1128x960 physical / 2.0 = 564x480 logical) 重置到 1x 主屏 (1440, 0), 1920x1080 physical
        let (x2, y2) =
            compute_primary_center_logical_pos((1440, 0), (1920, 1080), 1.0, (564.0, 480.0));
        assert!((x2 - (1440.0 + 678.0)).abs() < 1e-6);
        assert!((y2 - 300.0).abs() < 1e-6);

        // 主屏在负坐标区域（如 2x 主屏在 (-2880, 0) → 逻辑起点 -1440）
        let (x3, y3) =
            compute_primary_center_logical_pos((-2880, 0), (2880, 1800), 2.0, (564.0, 480.0));
        assert!((x3 - (-1440.0 + 438.0)).abs() < 1e-6);
        assert!((y3 - 210.0).abs() < 1e-6);
    }

    #[test]
    fn compute_primary_center_physical_pos_handles_windows_mixed_dpi() {
        // Windows 150% DPI 主屏 (0, 0), 3840x2160 物理像素, 窗口在主屏下真实物理尺寸 846x720 (564*1.5 x 480*1.5)
        let (px1, py1) = compute_primary_center_physical_pos((0, 0), (3840, 2160), (846, 720));
        assert_eq!((px1, py1), (1497, 720));

        // Windows 100% DPI 副屏移回 200% DPI 主屏（位于右侧 1920, 0），使用主屏目标物理尺寸 1128x960
        let (px2, py2) = compute_primary_center_physical_pos((1920, 0), (3840, 2160), (1128, 960));
        assert_eq!((px2, py2), (1920 + 1356, 600));

        // Windows 200% DPI 副屏移回负坐标 100% DPI 主屏 (-1920, 0), 1920x1080
        let (px3, py3) = compute_primary_center_physical_pos((-1920, 0), (1920, 1080), (564, 480));
        assert_eq!((px3, py3), (-1920 + 678, 300));
    }

    #[test]
    fn compute_primary_center_physical_from_logical_handles_cross_dpi_transitions() {
        // 200% DPI 副屏窗口 (1128x960 px @ 2.0) 重置到 100% DPI 主屏 (0, 0) 1920x1080 @ 1.0
        // 换算后预期目标物理尺寸 564x480 -> (678, 300)
        let (px1, py1) = compute_primary_center_physical_from_logical(
            (0, 0),
            (1920, 1080),
            1.0,
            (1128, 960),
            2.0,
        );
        assert_eq!((px1, py1), (678, 300));

        // 100% DPI 副屏窗口 (564x480 px @ 1.0) 重置到 200% DPI 主屏 (1920, 0) 3840x2160 @ 2.0
        // 换算后预期目标物理尺寸 1128x960 -> (1920 + 1356, 600)
        let (px2, py2) = compute_primary_center_physical_from_logical(
            (1920, 0),
            (3840, 2160),
            2.0,
            (564, 480),
            1.0,
        );
        assert_eq!((px2, py2), (1920 + 1356, 600));
    }
}
