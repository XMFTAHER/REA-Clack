//! 输入模型、权限评估、窗口命中区域、Set-1 扫描码表及纯滚轮/触控板过滤判定逻辑。

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub(crate) const SCROLL_MAY_BEGIN: i64 = 128;
pub(crate) const SCROLL_ENDED: i64 = 4;
pub(crate) const SCROLL_CANCELLED: i64 = 8;
pub(crate) const TRACKPAD_SCROLL_THRESHOLD: i64 = 18;
pub(crate) const TRACKPAD_SCROLL_COOLDOWN: Duration = Duration::from_millis(220);
pub(crate) const MOUSE_SCROLL_COOLDOWN: Duration = Duration::from_millis(90);
pub(crate) const SCROLL_IDLE_RESET: Duration = Duration::from_millis(220);
pub(crate) const CURSOR_JITTER_THRESHOLD: f64 = 2.0;

pub(crate) const NO_CURSOR: CursorPos = CursorPos {
    x: -10000.0,
    y: -10000.0,
};

static STATUS_REVISION: AtomicU64 = AtomicU64::new(0);

/// 获取并递增输入/权限状态单调版本号（严格递增，用于前端防乱序覆盖）。
pub(crate) fn next_status_revision() -> u64 {
    STATUS_REVISION.fetch_add(1, Ordering::AcqRel) + 1
}

/// 读取当前最新的输入/权限状态单调版本号。
pub(crate) fn current_status_revision() -> u64 {
    STATUS_REVISION.load(Ordering::Acquire)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct PulseEvent {
    pub id: u64,
    pub code: String,
    #[serde(rename = "atMs")]
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Permissions {
    pub input_monitoring: bool,
    pub accessibility: bool,
    pub supported: bool,
    pub listener_running: bool,
    #[serde(default)]
    pub can_request_permission: bool,
    #[serde(default)]
    pub can_open_privacy_settings: bool,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub(crate) struct CursorPos {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PointingDevice {
    Mouse,
    Trackpad,
}

/// 输入能力枚举：区分通用能力与平台扩展能力，供上层按能力降级而非判断 OS。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum InputCapability {
    // 通用能力
    KeyboardActivity,
    PointerActivity,
    ScrollActivity,
    DeviceDiscovery,
    // 扩展能力
    TrackpadGesture,
    SecureInputDetection,
    InputMonitoringPermission,
    AccessibilityPermission,
}

/// 单项输入能力当前可用状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CapabilityState {
    Available,
    Unsupported,
    PermissionRequired,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputFrame {
    pub seq: u64,
    #[serde(default)]
    pub revision: u64,
    pub keys: Vec<String>,
    pub buttons: Vec<String>,
    pub cursor: CursorPos,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pointing_device: Option<PointingDevice>,
    pub pulses: Vec<PulseEvent>,
    pub privacy: bool,
    pub system_privacy: bool,
    pub typing_active: bool,
    pub paused: bool,
    pub permissions: Permissions,
}

impl InputFrame {
    /// 比较除 `seq` 与 `revision` 外的实际载荷是否相等，避免无变更刷帧。
    pub fn same_payload(&self, other: &Self) -> bool {
        self.keys == other.keys
            && self.buttons == other.buttons
            && self.cursor == other.cursor
            && self.pointing_device == other.pointing_device
            && self.pulses == other.pulses
            && self.privacy == other.privacy
            && self.system_privacy == other.system_privacy
            && self.typing_active == other.typing_active
            && self.paused == other.paused
            && self.permissions == other.permissions
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PanelStatus {
    #[serde(default)]
    pub revision: u64,
    pub permissions: Permissions,
    pub privacy: bool,
    pub system_privacy: bool,
    pub paused: bool,
    pub typing_active: bool,
}

impl PanelStatus {
    /// 比较除 `revision` 外的实质状态是否一致。
    pub fn same_state(&self, other: &Self) -> bool {
        self.permissions == other.permissions
            && self.privacy == other.privacy
            && self.system_privacy == other.system_privacy
            && self.paused == other.paused
            && self.typing_active == other.typing_active
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HitRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub kind: String, // "ellipse" | "rect"
    #[serde(default)]
    pub recovery: bool,
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 纯规则：评估输入监听权限状态与用户引导文案
pub(crate) fn evaluate_permissions(
    enabled: bool,
    input_mon: bool,
    ax_trusted: bool,
    running: bool,
    paused: bool,
    tap_failed: bool,
) -> Permissions {
    let allowed = input_mon || ax_trusted;
    let message = match (enabled, allowed, paused, running, tap_failed) {
        (false, ..) => "全局输入同步已关闭",
        (true, false, ..) => "全局输入同步已开启但未取得权限：若覆盖安装前已授权，请先在「输入监控」中取消勾选或移除旧项后重新添加并重启",
        (true, true, true, ..) => "已暂停 · 休息中",
        (true, true, false, false, true) => {
            "监听未启动：请在「输入监控」中取消勾选或移除旧项后重新勾选 REA Clack Pet 并重启应用"
        }
        (true, true, false, false, false) => "正在连接输入监听",
        (true, true, false, true, _) => "",
    };
    Permissions {
        input_monitoring: input_mon,
        accessibility: ax_trusted,
        supported: true,
        listener_running: running,
        can_request_permission: true,
        can_open_privacy_settings: true,
        message: message.into(),
    }
}

/// 纯规则：评估无单独权限弹窗平台（如 Windows 低级钩子）的监听权限状态
#[allow(dead_code)]
pub(crate) fn evaluate_hook_permissions(
    enabled: bool,
    running: bool,
    paused: bool,
    hook_failed: bool,
) -> Permissions {
    let message = match (enabled, paused, running, hook_failed) {
        (false, ..) => "全局输入同步已关闭",
        (true, true, ..) => "已暂停 · 休息中",
        (true, false, true, _) => "",
        (true, false, false, true) => {
            "监听未启动：输入钩子安装失败或已被系统停用，请尝试切换输入同步或点击「重启应用」恢复"
        }
        (true, false, false, false) => "正在连接输入监听",
    };
    Permissions {
        input_monitoring: running,
        accessibility: true,
        supported: true,
        listener_running: running,
        can_request_permission: false,
        can_open_privacy_settings: false,
        message: message.into(),
    }
}

/// 纯规则：在隐私模式、系统密码保护或暂停状态下清空瞬时按键、鼠标键及脉冲，避免快照或实时帧泄露输入。
pub(crate) fn filter_frame_for_privacy(
    keys: Vec<String>,
    buttons: Vec<String>,
    pulses: Vec<PulseEvent>,
    privacy: bool,
    system_privacy: bool,
    paused: bool,
) -> (Vec<String>, Vec<String>, Vec<PulseEvent>) {
    if privacy || system_privacy || paused {
        (Vec::new(), Vec::new(), Vec::new())
    } else {
        (keys, buttons, pulses)
    }
}

/// 纯规则：Set-1 硬件扫描码（含 E0 扩展前缀）→ Web `KeyboardEvent.code` 显式查表映射。
#[allow(dead_code)]
pub(crate) fn windows_scan_to_code(scan: u32, extended: bool) -> Option<&'static str> {
    if scan == 0 {
        return None;
    }
    if extended {
        return match scan {
            0x1C => Some("NumpadEnter"),
            0x1D => Some("ControlRight"),
            0x35 => Some("NumpadDivide"),
            0x36 => Some("ShiftRight"),
            0x38 => Some("AltRight"),
            0x47 => Some("Home"),
            0x48 => Some("ArrowUp"),
            0x49 => Some("PageUp"),
            0x4A => Some("NumpadSubtract"),
            0x4B => Some("ArrowLeft"),
            0x4D => Some("ArrowRight"),
            0x4E => Some("NumpadAdd"),
            0x4F => Some("End"),
            0x50 => Some("ArrowDown"),
            0x51 => Some("PageDown"),
            0x52 => Some("Insert"),
            0x53 => Some("Delete"),
            0x5B => Some("MetaLeft"),
            0x5C => Some("MetaRight"),
            0x5D => Some("ContextMenu"),
            0x37 => Some("PrintScreen"),
            _ => None,
        };
    }
    let code = match scan {
        0x01 => "Escape",
        0x02 => "Digit1",
        0x03 => "Digit2",
        0x04 => "Digit3",
        0x05 => "Digit4",
        0x06 => "Digit5",
        0x07 => "Digit6",
        0x08 => "Digit7",
        0x09 => "Digit8",
        0x0A => "Digit9",
        0x0B => "Digit0",
        0x0C => "Minus",
        0x0D => "Equal",
        0x0E => "Backspace",
        0x0F => "Tab",
        // 第一字母行（QWERTYUIOP）
        0x10 => "KeyQ",
        0x11 => "KeyW",
        0x12 => "KeyE",
        0x13 => "KeyR",
        0x14 => "KeyT",
        0x15 => "KeyY",
        0x16 => "KeyU",
        0x17 => "KeyI",
        0x18 => "KeyO",
        0x19 => "KeyP",
        0x1A => "BracketLeft",
        0x1B => "BracketRight",
        0x1C => "Enter",
        0x1D => "ControlLeft",
        // 第二字母行（ASDFGHJKL）
        0x1E => "KeyA",
        0x1F => "KeyS",
        0x20 => "KeyD",
        0x21 => "KeyF",
        0x22 => "KeyG",
        0x23 => "KeyH",
        0x24 => "KeyJ",
        0x25 => "KeyK",
        0x26 => "KeyL",
        0x27 => "Semicolon",
        0x28 => "Quote",
        0x29 => "Backquote",
        0x2A => "ShiftLeft",
        0x2B => "Backslash",
        // 第三字母行（ZXCVBNM）
        0x2C => "KeyZ",
        0x2D => "KeyX",
        0x2E => "KeyC",
        0x2F => "KeyV",
        0x30 => "KeyB",
        0x31 => "KeyN",
        0x32 => "KeyM",
        0x33 => "Comma",
        0x34 => "Period",
        0x35 => "Slash",
        0x36 => "ShiftRight",
        0x37 => "NumpadMultiply",
        0x38 => "AltLeft",
        0x39 => "Space",
        0x3A => "CapsLock",
        0x3B => "F1",
        0x3C => "F2",
        0x3D => "F3",
        0x3E => "F4",
        0x3F => "F5",
        0x40 => "F6",
        0x41 => "F7",
        0x42 => "F8",
        0x43 => "F9",
        0x44 => "F10",
        0x45 => "NumLock",
        0x46 => "ScrollLock",
        0x47 => "Numpad7",
        0x48 => "Numpad8",
        0x49 => "Numpad9",
        0x4A => "NumpadSubtract",
        0x4B => "Numpad4",
        0x4C => "Numpad5",
        0x4D => "Numpad6",
        0x4E => "NumpadAdd",
        0x4F => "Numpad1",
        0x50 => "Numpad2",
        0x51 => "Numpad3",
        0x52 => "Numpad0",
        0x53 => "NumpadDecimal",
        0x56 => "IntlBackslash",
        0x57 => "F11",
        0x58 => "F12",
        0x73 => "IntlRo",
        0x7D => "IntlYen",
        _ => return None,
    };
    Some(code)
}

/// 纯规则：滚轮与触控板连续滚动/惯性过滤状态机
#[derive(Debug, Default)]
pub(crate) struct ScrollTracker {
    accum_x: i64,
    accum_y: i64,
    last_scroll_event: Option<Instant>,
    last_scroll_pulse: Option<Instant>,
}

impl ScrollTracker {
    pub fn reset(&mut self) {
        self.accum_x = 0;
        self.accum_y = 0;
        self.last_scroll_event = None;
        self.last_scroll_pulse = None;
    }

    pub fn record_scroll(
        &mut self,
        delta_y: i64,
        delta_x: i64,
        continuous: bool,
        phase: i64,
        momentum: i64,
        now: Instant,
    ) -> Option<&'static str> {
        if continuous {
            // 丢弃松手后的系统惯性滚动事件
            if momentum != 0 {
                return None;
            }
            if phase == SCROLL_MAY_BEGIN
                || phase == SCROLL_ENDED
                || phase == SCROLL_CANCELLED
                || self
                    .last_scroll_event
                    .is_some_and(|prev| now.duration_since(prev) > SCROLL_IDLE_RESET)
            {
                self.accum_x = 0;
                self.accum_y = 0;
            }
            if phase == SCROLL_ENDED || phase == SCROLL_CANCELLED {
                return None;
            }

            if self
                .last_scroll_pulse
                .is_some_and(|prev| now.duration_since(prev) < TRACKPAD_SCROLL_COOLDOWN)
            {
                self.last_scroll_event = Some(now);
                return None;
            }

            // 反向滑动时立即清零旧累计，避免拖拽方向切换迟滞
            if (self.accum_y > 0 && delta_y < 0) || (self.accum_y < 0 && delta_y > 0) {
                self.accum_y = 0;
            }
            if (self.accum_x > 0 && delta_x < 0) || (self.accum_x < 0 && delta_x > 0) {
                self.accum_x = 0;
            }

            self.accum_y += delta_y;
            self.accum_x += delta_x;
            self.last_scroll_event = Some(now);

            let abs_y = self.accum_y.abs();
            let abs_x = self.accum_x.abs();
            if abs_y.max(abs_x) < TRACKPAD_SCROLL_THRESHOLD {
                return None;
            }

            // 轴向主次判定，抑制斜向手势抖动
            let code = if abs_y * 2 >= abs_x * 3 || abs_y >= abs_x {
                if self.accum_y > 0 {
                    "WheelUp"
                } else {
                    "WheelDown"
                }
            } else if self.accum_x > 0 {
                "WheelLeft"
            } else {
                "WheelRight"
            };

            self.accum_x = 0;
            self.accum_y = 0;
            self.last_scroll_pulse = Some(now);
            Some(code)
        } else {
            if self
                .last_scroll_pulse
                .is_some_and(|prev| now.duration_since(prev) < MOUSE_SCROLL_COOLDOWN)
            {
                return None;
            }
            let code = match (delta_y, delta_x) {
                (y, _) if y > 0 => "WheelUp",
                (y, _) if y < 0 => "WheelDown",
                (_, x) if x > 0 => "WheelLeft",
                (_, x) if x < 0 => "WheelRight",
                _ => return None,
            };
            self.last_scroll_pulse = Some(now);
            Some(code)
        }
    }
}

/// 纯规则：触控板微颤防抖（无按键/脉冲时忽略 < 2.0px 的静止微抖）
pub(crate) fn stabilize_trackpad_cursor(
    pointing_device: PointingDevice,
    has_activity: bool,
    next_cursor: CursorPos,
    last_emitted_cursor: Option<CursorPos>,
) -> CursorPos {
    if pointing_device == PointingDevice::Trackpad && !has_activity {
        if let Some(prev) = last_emitted_cursor {
            if (next_cursor.x - prev.x).hypot(next_cursor.y - prev.y) < CURSOR_JITTER_THRESHOLD {
                return prev;
            }
        }
    }
    next_cursor
}

/// 纯规则：命中区域几何判定
pub(crate) fn hit_test(r: &HitRegion, x: f64, y: f64) -> bool {
    let cx = r.x + r.width / 2.0;
    let cy = r.y + r.height / 2.0;
    let dx = (x - cx) / (r.width / 2.0);
    let dy = (y - cy) / (r.height / 2.0);
    match r.kind.as_str() {
        "ellipse" => dx * dx + dy * dy <= 1.0,
        _ => dx.abs() <= 1.0 && dy.abs() <= 1.0,
    }
}

/// 纯规则：判断光标在当前穿透模式下是否命中可交互区域
pub(crate) fn is_interactive_at(
    regions: &[HitRegion],
    cursor: CursorPos,
    click_through: bool,
) -> bool {
    if click_through {
        regions
            .iter()
            .any(|r| r.recovery && hit_test(r, cursor.x, cursor.y))
    } else {
        regions.iter().any(|r| hit_test(r, cursor.x, cursor.y))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_set1_scan_table_maps_all_az_keys_accurately() {
        let expected = [
            (0x10, "KeyQ"),
            (0x11, "KeyW"),
            (0x12, "KeyE"),
            (0x13, "KeyR"),
            (0x14, "KeyT"),
            (0x15, "KeyY"),
            (0x16, "KeyU"),
            (0x17, "KeyI"),
            (0x18, "KeyO"),
            (0x19, "KeyP"),
            (0x1E, "KeyA"),
            (0x1F, "KeyS"),
            (0x20, "KeyD"),
            (0x21, "KeyF"),
            (0x22, "KeyG"),
            (0x23, "KeyH"),
            (0x24, "KeyJ"),
            (0x25, "KeyK"),
            (0x26, "KeyL"),
            (0x2C, "KeyZ"),
            (0x2D, "KeyX"),
            (0x2E, "KeyC"),
            (0x2F, "KeyV"),
            (0x30, "KeyB"),
            (0x31, "KeyN"),
            (0x32, "KeyM"),
        ];
        assert_eq!(expected.len(), 26);
        for (scan, code) in expected {
            assert_eq!(
                windows_scan_to_code(scan, false),
                Some(code),
                "scan {scan:#x} mismatch"
            );
        }
        assert_eq!(windows_scan_to_code(0x1C, true), Some("NumpadEnter"));
        assert_eq!(windows_scan_to_code(0x48, true), Some("ArrowUp"));
        assert_eq!(windows_scan_to_code(0x73, false), Some("IntlRo"));
        assert_eq!(windows_scan_to_code(0x7D, false), Some("IntlYen"));
        assert_eq!(windows_scan_to_code(0, false), None);
    }

    #[test]
    fn filter_frame_for_privacy_clears_keys_buttons_and_pulses() {
        let keys = vec!["KeyA".to_string()];
        let buttons = vec!["MouseLeft".to_string()];
        let pulses = vec![PulseEvent {
            id: 1,
            code: "KeyA".to_string(),
            at_ms: 100,
        }];

        let (k1, b1, p1) = filter_frame_for_privacy(
            keys.clone(),
            buttons.clone(),
            pulses.clone(),
            false,
            false,
            false,
        );
        assert_eq!(k1, keys);
        assert_eq!(b1, buttons);
        assert_eq!(p1, pulses);

        for (privacy, sys_privacy, paused) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
        ] {
            let (k, b, p) = filter_frame_for_privacy(
                keys.clone(),
                buttons.clone(),
                pulses.clone(),
                privacy,
                sys_privacy,
                paused,
            );
            assert!(k.is_empty());
            assert!(b.is_empty());
            assert!(p.is_empty());
        }
    }

    #[test]
    fn trackpad_filters_momentum_and_throttles_bursts() {
        let mut tracker = ScrollTracker::default();
        let mut pulses = Vec::new();
        let t0 = Instant::now();

        // 惯性滚动事件必须被完全过滤
        if let Some(code) = tracker.record_scroll(-25, 0, true, 0, 2, t0) {
            pulses.push(code);
        }
        assert!(pulses.is_empty());

        // 连续细粒度触控板滚动累计未达阈值不触发，达阈值后在冷却时间内仅触发 1 次
        for i in 0..15 {
            if let Some(code) =
                tracker.record_scroll(-4, 0, true, 2, 0, t0 + Duration::from_millis(i * 12))
            {
                pulses.push(code);
            }
        }
        assert_eq!(pulses, vec!["WheelDown"]);

        // 冷却期过后再累计足够距离可触发第 2 次
        for i in 0..8 {
            if let Some(code) =
                tracker.record_scroll(5, 0, true, 2, 0, t0 + Duration::from_millis(260 + i * 12))
            {
                pulses.push(code);
            }
        }
        assert_eq!(pulses, vec!["WheelDown", "WheelUp"]);
    }

    #[test]
    fn discrete_mouse_wheel_triggers_within_mouse_cooldown() {
        let mut tracker = ScrollTracker::default();
        let mut pulses = Vec::new();
        let t0 = Instant::now();

        if let Some(code) = tracker.record_scroll(-3, 0, false, 0, 0, t0) {
            pulses.push(code);
        }
        if let Some(code) =
            tracker.record_scroll(-3, 0, false, 0, 0, t0 + Duration::from_millis(20))
        {
            pulses.push(code);
        }
        assert_eq!(pulses, vec!["WheelDown"]);

        if let Some(code) =
            tracker.record_scroll(3, 0, false, 0, 0, t0 + Duration::from_millis(120))
        {
            pulses.push(code);
        }
        assert_eq!(pulses, vec!["WheelDown", "WheelUp"]);
    }
}
