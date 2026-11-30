//! macOS 输入监听适配器。事件监听只读，键位和按键脉冲只在内存中保留。

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopSource};
use core_graphics::event::{
    CGEvent, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType,
    CallbackResult, EventField, KeyCode,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::adapters::window_adapter::cursor_in_window;
use crate::domain::error::AppError;
use crate::domain::input::{
    current_status_revision, evaluate_permissions, filter_frame_for_privacy, next_status_revision,
    now_ms, stabilize_trackpad_cursor, CapabilityState, CursorPos, InputCapability, InputFrame,
    PanelStatus, PointingDevice, PulseEvent, ScrollTracker, NO_CURSOR, SCROLL_MAY_BEGIN,
};
use crate::domain::settings::Settings;
use crate::providers::InputPermissionGateway;

const TICK: Duration = Duration::from_millis(33);
const PERMISSION_CHECK: Duration = Duration::from_millis(500);
const RETRY_INTERVAL: Duration = Duration::from_secs(1);
const TYPING_ACTIVE: Duration = Duration::from_millis(400);
// Values from the macOS SDK's IOLLEvent.h and CGEventTypes.h.
const TOUCH_MOUSE_SUBTYPE: i64 = 3;
const SCROLL_PHASE: u32 = 99;
const SCROLL_MOMENTUM_PHASE: u32 = 123;
const TRACKPAD_HYSTERESIS: Duration = Duration::from_millis(450);

static PULSE_SEQ: AtomicU64 = AtomicU64::new(1);
static STATUS: Mutex<Option<PanelStatus>> = Mutex::new(None);

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}

pub(crate) type HealthStatusCallback = Arc<dyn Fn(&Settings, bool, &PanelStatus) + Send + Sync>;

#[derive(Default)]
pub(crate) struct MacOSInputAdapter;

impl MacOSInputAdapter {
    pub fn new() -> Self {
        Self
    }
}

impl InputPermissionGateway for MacOSInputAdapter {
    fn capability_state(&self, cap: InputCapability) -> CapabilityState {
        let input_mon = unsafe { CGPreflightListenEventAccess() };
        let ax_trusted = unsafe { AXIsProcessTrusted() };
        let allowed = input_mon || ax_trusted;
        match cap {
            InputCapability::PointerActivity => CapabilityState::Available,
            InputCapability::KeyboardActivity
            | InputCapability::ScrollActivity
            | InputCapability::DeviceDiscovery
            | InputCapability::TrackpadGesture
            | InputCapability::SecureInputDetection => {
                if allowed {
                    CapabilityState::Available
                } else {
                    CapabilityState::PermissionRequired
                }
            }
            InputCapability::InputMonitoringPermission => {
                if input_mon {
                    CapabilityState::Available
                } else {
                    CapabilityState::PermissionRequired
                }
            }
            InputCapability::AccessibilityPermission => {
                if ax_trusted {
                    CapabilityState::Available
                } else {
                    CapabilityState::PermissionRequired
                }
            }
        }
    }

    fn snapshot_frame(&self) -> InputFrame {
        snapshot_frame()
    }

    fn request_input_monitoring(&self) {
        request_input_monitoring();
    }

    fn open_privacy_settings(&self) -> Result<(), AppError> {
        open_privacy_settings()
    }
}

pub(crate) fn start_emitter(
    app: &AppHandle,
    settings: Arc<Mutex<Settings>>,
    on_status_change: HealthStatusCallback,
) {
    InputService::start_emitter(app, settings, on_status_change);
}

pub(crate) fn request_input_monitoring() {
    // 只有用户在设置中打开全局同步或主动点击请求授权时才调用系统授权弹窗。
    unsafe {
        if !CGPreflightListenEventAccess() {
            CGRequestListenEventAccess();
        }
    }
    let input_mon = unsafe { CGPreflightListenEventAccess() };
    let ax_trusted = unsafe { AXIsProcessTrusted() };
    if let Ok(mut guard) = STATUS.lock() {
        if let Some(status) = guard.as_mut() {
            if status.permissions.input_monitoring != input_mon
                || status.permissions.accessibility != ax_trusted
            {
                status.permissions.input_monitoring = input_mon;
                status.permissions.accessibility = ax_trusted;
                status.revision = next_status_revision();
            }
        }
    }
}

pub(crate) fn open_privacy_settings() -> Result<(), AppError> {
    // 先显式激活「系统设置」（即使在后台/最小化也能置前），失败直接透传错误
    match std::process::Command::new("/usr/bin/open")
        .args(["-b", "com.apple.systempreferences"])
        .output()
    {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(AppError::Permission(format!(
                "无法激活系统设置: exit={:?}, stderr={stderr}",
                out.status.code()
            )));
        }
        Err(err) => {
            return Err(AppError::Permission(format!("无法激活系统设置: {err}")));
        }
    }

    const MODERN_URI: &str =
        "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ListenEvent";
    const LEGACY_URI: &str =
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent";

    let mut errors = Vec::new();
    for uri in [MODERN_URI, LEGACY_URI] {
        match std::process::Command::new("/usr/bin/open")
            .arg(uri)
            .output()
        {
            Ok(out) if out.status.success() => return Ok(()),
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                errors.push(format!(
                    "{uri}: exit={:?}, stderr={stderr}",
                    out.status.code()
                ));
            }
            Err(err) => {
                errors.push(format!("{uri}: {err}"));
            }
        }
    }

    Err(AppError::Permission(format!(
        "无法打开系统设置（输入监控）: {}",
        errors.join("; ")
    )))
}

pub(crate) struct InputService;

impl InputService {
    pub fn start_emitter(
        app: &AppHandle,
        settings: Arc<Mutex<Settings>>,
        on_status_change: HealthStatusCallback,
    ) {
        let handle = app.clone();
        std::thread::Builder::new()
            .name("macos-input".into())
            .spawn(move || input_loop(handle, settings, on_status_change))
            .expect("启动 macOS 输入线程失败");
    }
}

pub(crate) fn snapshot_frame() -> InputFrame {
    let status = STATUS.lock().unwrap().clone().unwrap_or(PanelStatus {
        revision: current_status_revision(),
        permissions: evaluate_permissions(false, false, false, false, false, false),
        privacy: false,
        system_privacy: false,
        paused: false,
        typing_active: false,
    });
    let (keys, buttons, pulses) = filter_frame_for_privacy(
        vec![],
        vec![],
        vec![],
        status.privacy,
        status.system_privacy,
        status.paused,
    );
    InputFrame {
        seq: 0,
        revision: status.revision,
        keys,
        buttons,
        cursor: NO_CURSOR,
        pointing_device: Some(PointingDevice::Mouse),
        pulses,
        privacy: status.privacy,
        system_privacy: status.system_privacy,
        typing_active: status.typing_active,
        paused: status.paused,
        permissions: status.permissions,
    }
}

#[derive(Default)]
struct Capture {
    privacy: bool,
    keys: BTreeSet<&'static str>,
    buttons: BTreeSet<&'static str>,
    pulses: Vec<PulseEvent>,
    last_keydown: Option<Instant>,
    interrupted: bool,
    pointing_device: Option<PointingDevice>,
    scroll_device: Option<PointingDevice>,
    scroll_tracker: ScrollTracker,
    last_trackpad_seen: Option<Instant>,
}

impl Capture {
    fn clear_keys(&mut self) {
        self.keys.clear();
        self.pulses
            .retain(|p| p.code.starts_with("Mouse") || p.code.starts_with("Wheel"));
        self.last_keydown = None;
    }

    fn record(&mut self, kind: CGEventType, event: &CGEvent) {
        use CGEventType::*;
        let is_keyboard = matches!(kind, KeyDown | KeyUp | FlagsChanged);
        if is_keyboard {
            // 系统启用安全键盘输入后，清除旧键位和尚未发出的键盘脉冲。
            if secure_input() {
                self.clear_keys();
                return;
            }
            if self.privacy {
                if matches!(kind, KeyDown | FlagsChanged) {
                    self.last_keydown = Some(Instant::now());
                }
                return;
            }

            let key = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE) as u16;
            if let Some(code) = key_code(key) {
                if key == KeyCode::CAPS_LOCK && matches!(kind, FlagsChanged) {
                    self.pulses.push(pulse(code));
                    return;
                }
                let down = match kind {
                    KeyDown => true,
                    KeyUp => false,
                    _ => modifier_down(key, event.get_flags().bits()),
                };
                update_held(&mut self.keys, &mut self.pulses, code, down);
            }
        } else if !self.privacy {
            self.observe_pointing_device(kind, event);
            let button = match kind {
                LeftMouseDown | LeftMouseUp => "MouseLeft",
                RightMouseDown | RightMouseUp => "MouseRight",
                OtherMouseDown | OtherMouseUp => {
                    match event.get_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER) {
                        2 => "MouseMiddle",
                        3 => "MouseBack",
                        4 => "MouseForward",
                        _ => return,
                    }
                }
                ScrollWheel => {
                    let delta = event
                        .get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_1);
                    let horizontal = event
                        .get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_POINT_DELTA_AXIS_2);
                    let phase = event.get_integer_value_field(SCROLL_PHASE);
                    let momentum = event.get_integer_value_field(SCROLL_MOMENTUM_PHASE);
                    let continuous = event
                        .get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_IS_CONTINUOUS)
                        != 0;
                    if let Some(code) = self.scroll_tracker.record_scroll(
                        delta,
                        horizontal,
                        continuous,
                        phase,
                        momentum,
                        Instant::now(),
                    ) {
                        self.pulses.push(pulse(code));
                    }
                    return;
                }
                _ => return,
            };
            let down = matches!(kind, LeftMouseDown | RightMouseDown | OtherMouseDown);
            update_held(&mut self.buttons, &mut self.pulses, button, down);
        }
    }

    fn observe_pointing_device(&mut self, kind: CGEventType, event: &CGEvent) {
        let now = Instant::now();
        if matches!(kind, CGEventType::ScrollWheel) {
            let phase = event.get_integer_value_field(SCROLL_PHASE);
            let momentum = event.get_integer_value_field(SCROLL_MOMENTUM_PHASE);
            let continuous =
                event.get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_IS_CONTINUOUS) != 0;
            if phase == SCROLL_MAY_BEGIN || (continuous && phase != 0) {
                self.scroll_device = Some(PointingDevice::Trackpad);
                self.last_trackpad_seen = Some(now);
            } else if !continuous && phase == 0 && momentum == 0 {
                self.scroll_device = Some(PointingDevice::Mouse);
                self.last_trackpad_seen = None;
            }
            // Continuous scrolling and momentum can also come from a Magic Mouse.
            if let Some(device) = self.scroll_device {
                self.pointing_device = Some(device);
            }
        } else {
            let subtype = event.get_integer_value_field(EventField::MOUSE_EVENT_SUB_TYPE);
            match subtype {
                TOUCH_MOUSE_SUBTYPE => {
                    self.pointing_device = Some(PointingDevice::Trackpad);
                    self.last_trackpad_seen = Some(now);
                }
                0 => {
                    let is_explicit_click = matches!(
                        kind,
                        CGEventType::LeftMouseDown
                            | CGEventType::RightMouseDown
                            | CGEventType::OtherMouseDown
                    );
                    let in_trackpad_hysteresis = !is_explicit_click
                        && self
                            .last_trackpad_seen
                            .is_some_and(|t| now.duration_since(t) < TRACKPAD_HYSTERESIS);
                    if !in_trackpad_hysteresis {
                        self.pointing_device = Some(PointingDevice::Mouse);
                    }
                }
                _ => {}
            }
            self.scroll_device = None;
        }
    }
}

fn pulse(code: &str) -> PulseEvent {
    PulseEvent {
        id: PULSE_SEQ.fetch_add(1, Ordering::Relaxed),
        code: code.into(),
        at_ms: now_ms(),
    }
}

fn update_held(
    held: &mut BTreeSet<&'static str>,
    pulses: &mut Vec<PulseEvent>,
    code: &'static str,
    down: bool,
) {
    if down {
        if held.insert(code) {
            pulses.push(pulse(code));
        }
    } else {
        held.remove(code);
    }
}

// 只从输入线程和该线程的事件回调访问 Carbon 的安全输入状态。
fn secure_input() -> bool {
    unsafe { IsSecureEventInputEnabled() != 0 }
}

struct EventTap {
    _tap: CGEventTap<'static>,
    source: CFRunLoopSource,
}

impl EventTap {
    fn start(capture: Arc<Mutex<Capture>>) -> Result<Self, ()> {
        use CGEventType::*;
        let tap = CGEventTap::new(
            CGEventTapLocation::Session,
            CGEventTapPlacement::TailAppendEventTap,
            CGEventTapOptions::ListenOnly,
            vec![
                KeyDown,
                KeyUp,
                FlagsChanged,
                LeftMouseDown,
                LeftMouseUp,
                RightMouseDown,
                RightMouseUp,
                OtherMouseDown,
                OtherMouseUp,
                ScrollWheel,
                MouseMoved,
                LeftMouseDragged,
                RightMouseDragged,
                OtherMouseDragged,
            ],
            move |_, kind, event| {
                let mut capture = capture.lock().unwrap();
                match kind {
                    TapDisabledByTimeout | TapDisabledByUserInput => capture.interrupted = true,
                    _ if !capture.interrupted => capture.record(kind, event),
                    _ => {}
                }
                CallbackResult::Keep
            },
        )?;
        let source = tap.mach_port().create_runloop_source(0)?;
        CFRunLoop::get_current().add_source(&source, unsafe { kCFRunLoopDefaultMode });
        tap.enable();
        Ok(Self { _tap: tap, source })
    }
}

impl Drop for EventTap {
    fn drop(&mut self) {
        CFRunLoop::get_current().remove_source(&self.source, unsafe { kCFRunLoopDefaultMode });
    }
}

fn input_loop(
    app: AppHandle,
    settings_store: Arc<Mutex<Settings>>,
    on_status_change: HealthStatusCallback,
) {
    let capture = Arc::new(Mutex::new(Capture::default()));
    let mut tap = None;
    let mut input_mon = false;
    let mut ax_trusted = false;
    let mut allowed = false;
    let mut was_enabled = false;
    let mut tap_fail_count: u32 = 0;
    let mut next_permission_check = Instant::now();
    let mut next_retry = Instant::now();
    let mut previous_frame: Option<InputFrame> = None;
    let mut last_emitted_cursor: Option<CursorPos> = None;
    let mut pointing_device = PointingDevice::Mouse;
    let mut seq = 1;
    loop {
        let settings_snapshot = settings_store.lock().unwrap().clone();
        let enabled = settings_snapshot.input_sync_enabled;
        let privacy = settings_snapshot.privacy_mode;
        let paused = settings_snapshot.paused;

        let now = Instant::now();
        if enabled != was_enabled || now >= next_permission_check {
            if enabled {
                input_mon = unsafe { CGPreflightListenEventAccess() };
                ax_trusted = unsafe { AXIsProcessTrusted() };
                allowed = input_mon || ax_trusted;
            } else {
                input_mon = false;
                ax_trusted = false;
                allowed = false;
                tap_fail_count = 0;
            }
            next_permission_check = now + PERMISSION_CHECK;
            was_enabled = enabled;
        }

        let mut state = capture.lock().unwrap();
        if !allowed || paused || state.interrupted || !enabled {
            tap = None;
        }
        if tap.is_none() || privacy != state.privacy {
            state.scroll_tracker.reset();
            *state = Capture {
                privacy,
                ..Capture::default()
            };
        }
        if enabled && allowed && !paused && tap.is_none() && now >= next_retry {
            drop(state);
            match EventTap::start(Arc::clone(&capture)) {
                Ok(t) => {
                    tap = Some(t);
                    tap_fail_count = 0;
                }
                Err(()) => {
                    tap_fail_count = tap_fail_count.saturating_add(1);
                }
            }
            next_retry = now + RETRY_INTERVAL;
            state = capture.lock().unwrap();
        }

        let running = tap.is_some();
        let secure = running && secure_input();
        if secure {
            state.clear_keys();
        }
        if let Some(device) = state.pointing_device.take() {
            pointing_device = device;
        }
        let mut status = PanelStatus {
            revision: 0,
            permissions: evaluate_permissions(
                enabled,
                input_mon,
                ax_trusted,
                running,
                paused,
                tap_fail_count >= 2,
            ),
            privacy,
            system_privacy: secure,
            paused,
            typing_active: privacy
                && state
                    .last_keydown
                    .is_some_and(|at| at.elapsed() < TYPING_ACTIVE),
        };
        let (keys, buttons, pulses) = filter_frame_for_privacy(
            state.keys.iter().copied().map(str::to_owned).collect(),
            state.buttons.iter().copied().map(str::to_owned).collect(),
            std::mem::take(&mut state.pulses),
            privacy,
            secure,
            paused,
        );
        let mut frame = InputFrame {
            seq: 0,
            revision: 0,
            keys,
            buttons,
            cursor: NO_CURSOR,
            pointing_device: Some(pointing_device),
            pulses,
            privacy,
            system_privacy: secure,
            typing_active: status.typing_active,
            paused,
            permissions: status.permissions.clone(),
        };
        drop(state);

        if let Some(cursor) = app
            .get_webview_window("main")
            .as_ref()
            .and_then(cursor_in_window)
        {
            let rounded = CursorPos {
                x: cursor.x.round(),
                y: cursor.y.round(),
            };
            let has_activity =
                !(frame.pulses.is_empty() && frame.keys.is_empty() && frame.buttons.is_empty());
            let next_cursor = stabilize_trackpad_cursor(
                pointing_device,
                has_activity,
                rounded,
                last_emitted_cursor,
            );
            frame.cursor = next_cursor;
            last_emitted_cursor = Some(next_cursor);
        }
        let status_changed = {
            let mut last = STATUS.lock().unwrap();
            let changed = last.as_ref().map_or(true, |prev| !prev.same_state(&status));
            if changed {
                status.revision = next_status_revision();
                *last = Some(status.clone());
            } else if let Some(prev) = last.as_ref() {
                status.revision = prev.revision;
            }
            changed
        };
        if status_changed {
            on_status_change(&settings_snapshot, running, &status);
        }
        frame.revision = status.revision;
        if previous_frame
            .as_ref()
            .map_or(true, |prev| !prev.same_payload(&frame))
        {
            frame.seq = seq;
            let _ = app.emit_to("main", "pet-input", &frame);
            seq += 1;
            frame.seq = 0;
            frame.pulses.clear();
            previous_frame = Some(frame);
        }
        if running {
            CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, TICK, false);
        } else {
            std::thread::sleep(TICK);
        }
    }
}

// IOKit device-specific modifier bits distinguish left and right modifier keys.
fn modifier_down(key: u16, flags: u64) -> bool {
    let mask = match key {
        KeyCode::CONTROL => 0x0001,
        KeyCode::SHIFT => 0x0002,
        KeyCode::RIGHT_SHIFT => 0x0004,
        KeyCode::COMMAND => 0x0008,
        KeyCode::RIGHT_COMMAND => 0x0010,
        KeyCode::OPTION => 0x0020,
        KeyCode::RIGHT_OPTION => 0x0040,
        KeyCode::RIGHT_CONTROL => 0x2000,
        KeyCode::FUNCTION => 0x00800000,
        _ => return false,
    };
    flags & mask != 0
}

fn key_code(key: u16) -> Option<&'static str> {
    let code = match key {
        KeyCode::ANSI_A => "KeyA",
        KeyCode::ANSI_B => "KeyB",
        KeyCode::ANSI_C => "KeyC",
        KeyCode::ANSI_D => "KeyD",
        KeyCode::ANSI_E => "KeyE",
        KeyCode::ANSI_F => "KeyF",
        KeyCode::ANSI_G => "KeyG",
        KeyCode::ANSI_H => "KeyH",
        KeyCode::ANSI_I => "KeyI",
        KeyCode::ANSI_J => "KeyJ",
        KeyCode::ANSI_K => "KeyK",
        KeyCode::ANSI_L => "KeyL",
        KeyCode::ANSI_M => "KeyM",
        KeyCode::ANSI_N => "KeyN",
        KeyCode::ANSI_O => "KeyO",
        KeyCode::ANSI_P => "KeyP",
        KeyCode::ANSI_Q => "KeyQ",
        KeyCode::ANSI_R => "KeyR",
        KeyCode::ANSI_S => "KeyS",
        KeyCode::ANSI_T => "KeyT",
        KeyCode::ANSI_U => "KeyU",
        KeyCode::ANSI_V => "KeyV",
        KeyCode::ANSI_W => "KeyW",
        KeyCode::ANSI_X => "KeyX",
        KeyCode::ANSI_Y => "KeyY",
        KeyCode::ANSI_Z => "KeyZ",
        KeyCode::ANSI_0 => "Digit0",
        KeyCode::ANSI_1 => "Digit1",
        KeyCode::ANSI_2 => "Digit2",
        KeyCode::ANSI_3 => "Digit3",
        KeyCode::ANSI_4 => "Digit4",
        KeyCode::ANSI_5 => "Digit5",
        KeyCode::ANSI_6 => "Digit6",
        KeyCode::ANSI_7 => "Digit7",
        KeyCode::ANSI_8 => "Digit8",
        KeyCode::ANSI_9 => "Digit9",
        KeyCode::ANSI_EQUAL => "Equal",
        KeyCode::ANSI_MINUS => "Minus",
        KeyCode::ANSI_LEFT_BRACKET => "BracketLeft",
        KeyCode::ANSI_RIGHT_BRACKET => "BracketRight",
        KeyCode::ANSI_QUOTE => "Quote",
        KeyCode::ANSI_SEMICOLON => "Semicolon",
        KeyCode::ANSI_BACKSLASH => "Backslash",
        KeyCode::ANSI_COMMA => "Comma",
        KeyCode::ANSI_SLASH => "Slash",
        KeyCode::ANSI_PERIOD => "Period",
        KeyCode::ANSI_GRAVE => "Backquote",
        KeyCode::ISO_SECTION => "IntlBackslash",
        KeyCode::JIS_YEN => "IntlYen",
        KeyCode::JIS_UNDERSCORE => "IntlRo",
        KeyCode::JIS_EISU => "Lang2",
        KeyCode::JIS_KANA => "Lang1",
        KeyCode::RETURN => "Enter",
        KeyCode::TAB => "Tab",
        KeyCode::SPACE => "Space",
        KeyCode::DELETE => "Backspace",
        KeyCode::ESCAPE => "Escape",
        KeyCode::COMMAND => "MetaLeft",
        KeyCode::RIGHT_COMMAND => "MetaRight",
        KeyCode::SHIFT => "ShiftLeft",
        KeyCode::RIGHT_SHIFT => "ShiftRight",
        KeyCode::CAPS_LOCK => "CapsLock",
        KeyCode::OPTION => "AltLeft",
        KeyCode::RIGHT_OPTION => "AltRight",
        KeyCode::CONTROL => "ControlLeft",
        KeyCode::RIGHT_CONTROL => "ControlRight",
        KeyCode::FUNCTION => "Fn",
        KeyCode::HOME => "Home",
        KeyCode::PAGE_UP => "PageUp",
        KeyCode::FORWARD_DELETE => "Delete",
        KeyCode::END => "End",
        KeyCode::PAGE_DOWN => "PageDown",
        KeyCode::LEFT_ARROW => "ArrowLeft",
        KeyCode::RIGHT_ARROW => "ArrowRight",
        KeyCode::UP_ARROW => "ArrowUp",
        KeyCode::DOWN_ARROW => "ArrowDown",
        KeyCode::ANSI_KEYPAD_DECIMAL => "NumpadDecimal",
        KeyCode::ANSI_KEYPAD_MULTIPLY => "NumpadMultiply",
        KeyCode::ANSI_KEYPAD_PLUS => "NumpadAdd",
        KeyCode::ANSI_KEYPAD_CLEAR => "NumLock",
        KeyCode::ANSI_KEYPAD_DIVIDE => "NumpadDivide",
        KeyCode::ANSI_KEYPAD_ENTER => "NumpadEnter",
        KeyCode::ANSI_KEYPAD_MINUS => "NumpadSubtract",
        KeyCode::ANSI_KEYPAD_EQUAL => "NumpadEqual",
        KeyCode::JIS_KEYPAD_COMMA => "NumpadComma",
        KeyCode::ANSI_KEYPAD_0 => "Numpad0",
        KeyCode::ANSI_KEYPAD_1 => "Numpad1",
        KeyCode::ANSI_KEYPAD_2 => "Numpad2",
        KeyCode::ANSI_KEYPAD_3 => "Numpad3",
        KeyCode::ANSI_KEYPAD_4 => "Numpad4",
        KeyCode::ANSI_KEYPAD_5 => "Numpad5",
        KeyCode::ANSI_KEYPAD_6 => "Numpad6",
        KeyCode::ANSI_KEYPAD_7 => "Numpad7",
        KeyCode::ANSI_KEYPAD_8 => "Numpad8",
        KeyCode::ANSI_KEYPAD_9 => "Numpad9",
        KeyCode::F1 => "F1",
        KeyCode::F2 => "F2",
        KeyCode::F3 => "F3",
        KeyCode::F4 => "F4",
        KeyCode::F5 => "F5",
        KeyCode::F6 => "F6",
        KeyCode::F7 => "F7",
        KeyCode::F8 => "F8",
        KeyCode::F9 => "F9",
        KeyCode::F10 => "F10",
        KeyCode::F11 => "F11",
        KeyCode::F12 => "F12",
        KeyCode::F13 => "F13",
        KeyCode::F14 => "F14",
        KeyCode::F15 => "F15",
        KeyCode::F16 => "F16",
        KeyCode::F17 => "F17",
        KeyCode::F18 => "F18",
        KeyCode::F19 => "F19",
        KeyCode::F20 => "F20",
        _ => return None,
    };
    Some(code)
}
