//! Windows 全局键鼠输入同步适配器 —— 代际会话隔离、单锁隐私保护与唯一 LAST_STATUS 版本发布。

#![cfg(windows)]

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::MapVirtualKeyW;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetMessageW,
    GetWindowLongPtrW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, GUITHREADINFO,
    HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLMHF_INJECTED, MSG, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WM_QUIT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_XBUTTONDOWN, WM_XBUTTONUP,
};

use crate::domain::error::AppError;
use crate::domain::input::{
    evaluate_hook_permissions, filter_frame_for_privacy, next_status_revision, now_ms,
    windows_scan_to_code, CapabilityState, CursorPos, InputCapability, InputFrame, PanelStatus,
    PulseEvent, NO_CURSOR,
};
use crate::domain::settings::Settings;
use crate::providers::InputPermissionGateway;

const ES_PASSWORD: isize = 0x20;
const CURSOR_TICK_MS: u64 = 33;
const TYPING_ACTIVE_MS: u64 = 400;

pub(crate) type HealthStatusCallback = Arc<dyn Fn(&Settings, bool, &PanelStatus) + Send + Sync>;

#[derive(Default)]
pub(crate) struct WindowsInputAdapter;

impl WindowsInputAdapter {
    pub fn new() -> Self {
        Self
    }
}

impl InputPermissionGateway for WindowsInputAdapter {
    fn capability_state(&self, cap: InputCapability) -> CapabilityState {
        match cap {
            InputCapability::KeyboardActivity
            | InputCapability::PointerActivity
            | InputCapability::ScrollActivity
            | InputCapability::DeviceDiscovery
            | InputCapability::SecureInputDetection => CapabilityState::Available,
            InputCapability::TrackpadGesture
            | InputCapability::InputMonitoringPermission
            | InputCapability::AccessibilityPermission => CapabilityState::Unsupported,
        }
    }

    fn snapshot_frame(&self) -> InputFrame {
        snapshot_frame()
    }

    fn request_input_monitoring(&self) {
        if !ENABLED.load(Ordering::Acquire) {
            return;
        }
        let app = APP_HANDLE.lock().unwrap().clone();
        if let Some(app) = app {
            if let Err(e) = InputService::reinstall(&app) {
                log::error!("请求重装全局输入钩子失败: {e}");
            }
        }
    }

    fn open_privacy_settings(&self) -> Result<(), AppError> {
        Err(AppError::Permission(
            "Windows 平台无需且不支持输入监控隐私设置入口".into(),
        ))
    }
}

pub(crate) fn start_emitter(
    app: &AppHandle,
    settings: Arc<Mutex<Settings>>,
    on_status_change: HealthStatusCallback,
) {
    *APP_HANDLE.lock().unwrap() = Some(app.clone());
    *HEALTH_DISPATCH.lock().unwrap() = Some((Arc::clone(&settings), Arc::clone(&on_status_change)));
    let _ = ensure_health_dispatcher();
    InputService::start_emitter(app, settings, on_status_change);
}

#[derive(Default)]
struct InputShared {
    keys: BTreeSet<String>,
    buttons: BTreeSet<String>,
    pulses: Vec<PulseEvent>,
    last_keydown_ms: u64,
    privacy_mode: bool,
    paused: bool,
    system_privacy: bool,
    state_gen: u64,
}

impl InputShared {
    const fn new() -> Self {
        Self {
            keys: BTreeSet::new(),
            buttons: BTreeSet::new(),
            pulses: Vec::new(),
            last_keydown_ms: 0,
            privacy_mode: false,
            paused: false,
            system_privacy: false,
            state_gen: 0,
        }
    }

    fn clear(&mut self) {
        self.keys.clear();
        self.buttons.clear();
        self.pulses.clear();
        self.last_keydown_ms = 0;
    }

    fn bump_state_gen(&mut self) -> u64 {
        self.state_gen = self.state_gen.wrapping_add(1);
        CURRENT_STATE_GEN.store(self.state_gen, Ordering::Release);
        self.state_gen
    }
}

struct HookSession {
    gen_id: u64,
    thread_id: u32,
    handle: JoinHandle<()>,
}

#[derive(Clone)]
struct PublishedStatus {
    status: PanelStatus,
    hook_gen: u64,
    state_gen: u64,
}

#[derive(Clone, Copy)]
struct SampleGens {
    hook_gen: u64,
    state_gen: u64,
    running: bool,
    enabled: bool,
}

struct HealthDispatchMsg {
    running: bool,
    status: PanelStatus,
}

static HOOK_LIFECYCLE_LOCK: Mutex<()> = Mutex::new(());
static HOOK_SESSION: Mutex<Option<HookSession>> = Mutex::new(None);
static NEXT_HOOK_GEN: AtomicU64 = AtomicU64::new(0);
static ACTIVE_GEN: AtomicU64 = AtomicU64::new(0);
static CANCELLED_GEN: AtomicU64 = AtomicU64::new(0);
static RUNNING_GEN: AtomicU64 = AtomicU64::new(0);
static CURRENT_STATE_GEN: AtomicU64 = AtomicU64::new(0);
static RUNNING: AtomicBool = AtomicBool::new(false);
static ENABLED: AtomicBool = AtomicBool::new(false);
static HOOK_FAILED: AtomicBool = AtomicBool::new(false);

static SHARED: Mutex<InputShared> = Mutex::new(InputShared::new());
static PULSE_SEQ: AtomicU64 = AtomicU64::new(1);
static LAST_STATUS: Mutex<Option<PublishedStatus>> = Mutex::new(None);
static APP_HANDLE: Mutex<Option<AppHandle>> = Mutex::new(None);
static HEALTH_DISPATCH: Mutex<Option<(Arc<Mutex<Settings>>, HealthStatusCallback)>> =
    Mutex::new(None);
static HEALTH_DISPATCH_TX: OnceLock<mpsc::Sender<HealthDispatchMsg>> = OnceLock::new();

fn ensure_health_dispatcher() -> &'static mpsc::Sender<HealthDispatchMsg> {
    HEALTH_DISPATCH_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<HealthDispatchMsg>();
        let _ = std::thread::Builder::new()
            .name("win-health-dispatch".into())
            .spawn(move || {
                while let Ok(msg) = rx.recv() {
                    let dispatch = HEALTH_DISPATCH.lock().unwrap().clone();
                    if let Some((settings_store, cb)) = dispatch {
                        let snap = settings_store.lock().unwrap().clone();
                        cb(&snap, msg.running, &msg.status);
                    }
                }
            });
        tx
    })
}

fn dispatch_health_status(running: bool, status: &PanelStatus) {
    let _ = ensure_health_dispatcher().send(HealthDispatchMsg {
        running,
        status: status.clone(),
    });
}

pub(crate) fn scan_to_code(scan: u32, extended: bool) -> Option<String> {
    windows_scan_to_code(scan, extended).map(str::to_owned)
}

unsafe fn check_system_privacy() -> bool {
    let fg = GetForegroundWindow();
    if fg.is_invalid() {
        return true;
    }
    let mut gti = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    if GetGUIThreadInfo(0, &mut gti).is_err() || gti.hwndFocus.is_invalid() {
        return false;
    }
    let focus = gti.hwndFocus;
    let mut buf = [0u16; 128];
    let n = GetClassNameW(focus, &mut buf);
    if n <= 0 {
        return false;
    }
    let class = String::from_utf16_lossy(&buf[..n as usize]).to_ascii_lowercase();
    if class != "edit" {
        return false;
    }

    let style = GetWindowLongPtrW(focus, windows::Win32::UI::WindowsAndMessaging::GWL_STYLE);
    (style & ES_PASSWORD) != 0
}

unsafe extern "system" fn keyboard_proc(ncode: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if ncode >= 0 {
        let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let injected = (kb.flags.0 & LLKHF_INJECTED.0) != 0;
        if !injected && RUNNING.load(Ordering::Acquire) {
            let vk = kb.vkCode;
            let scan = kb.scanCode;
            let extended = (kb.flags.0 & 0x1) != 0;
            let msg = wparam.0 as u32;
            let is_down = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN);
            let is_up = matches!(msg, WM_KEYUP | WM_SYSKEYUP);
            if is_down || is_up {
                if let Ok(mut g) = SHARED.lock() {
                    if g.paused {
                        // 暂停期完全丢弃键盘事件
                    } else {
                        let sys_privacy = check_system_privacy();
                        if g.system_privacy != sys_privacy {
                            g.clear();
                            g.system_privacy = sys_privacy;
                            g.bump_state_gen();
                        }
                        if sys_privacy {
                            // 系统密码保护期完全丢弃键盘事件
                        } else if g.privacy_mode {
                            if is_down {
                                g.last_keydown_ms = now_ms();
                            }
                        } else {
                            let code = if vk == 0x13 {
                                Some("Pause".to_string())
                            } else {
                                scan_to_code(scan, extended)
                            };
                            if let Some(code) = code {
                                if is_down {
                                    if !g.keys.contains(&code) {
                                        g.pulses.push(PulseEvent {
                                            id: PULSE_SEQ.fetch_add(1, Ordering::Relaxed),
                                            code: code.clone(),
                                            at_ms: now_ms(),
                                        });
                                    }
                                    g.keys.insert(code);
                                    g.last_keydown_ms = now_ms();
                                } else {
                                    g.keys.remove(&code);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    CallNextHookEx(None, ncode, wparam, lparam)
}

unsafe extern "system" fn mouse_proc(ncode: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if ncode >= 0 {
        let ms = &*(lparam.0 as *const windows::Win32::UI::WindowsAndMessaging::MSLLHOOKSTRUCT);
        let injected = (ms.flags & LLMHF_INJECTED) != 0;
        if !injected && RUNNING.load(Ordering::Acquire) {
            let msg = wparam.0 as u32;
            let (code, is_wheel, wheel_code, down) = match msg {
                WM_LBUTTONDOWN => (Some("MouseLeft"), false, None, true),
                WM_LBUTTONUP => (Some("MouseLeft"), false, None, false),
                WM_RBUTTONDOWN => (Some("MouseRight"), false, None, true),
                WM_RBUTTONUP => (Some("MouseRight"), false, None, false),
                WM_MBUTTONDOWN => (Some("MouseMiddle"), false, None, true),
                WM_MBUTTONUP => (Some("MouseMiddle"), false, None, false),
                WM_XBUTTONDOWN => {
                    let hi = ((ms.mouseData >> 16) & 0xffff) as u16;
                    (
                        Some(if hi == 2 { "MouseBack" } else { "MouseForward" }),
                        false,
                        None,
                        true,
                    )
                }
                WM_XBUTTONUP => {
                    let hi = ((ms.mouseData >> 16) & 0xffff) as u16;
                    (
                        Some(if hi == 2 { "MouseBack" } else { "MouseForward" }),
                        false,
                        None,
                        false,
                    )
                }
                0x20A => {
                    let delta = (ms.mouseData >> 16) as u16 as i16;
                    let wcode = if delta > 0 {
                        Some("WheelUp")
                    } else if delta < 0 {
                        Some("WheelDown")
                    } else {
                        None
                    };
                    (None, true, wcode, false)
                }
                _ => (None, false, None, false),
            };

            if code.is_some() || (is_wheel && wheel_code.is_some()) {
                if let Ok(mut g) = SHARED.lock() {
                    if !g.paused {
                        let sys_privacy = check_system_privacy();
                        if g.system_privacy != sys_privacy {
                            g.clear();
                            g.system_privacy = sys_privacy;
                            g.bump_state_gen();
                        }
                        if !g.privacy_mode && !sys_privacy {
                            if let Some(wcode) = wheel_code {
                                g.pulses.push(PulseEvent {
                                    id: PULSE_SEQ.fetch_add(1, Ordering::Relaxed),
                                    code: wcode.into(),
                                    at_ms: now_ms(),
                                });
                            }
                            if let Some(bcode) = code {
                                if down {
                                    if !g.buttons.contains(bcode) {
                                        g.pulses.push(PulseEvent {
                                            id: PULSE_SEQ.fetch_add(1, Ordering::Relaxed),
                                            code: bcode.into(),
                                            at_ms: now_ms(),
                                        });
                                    }
                                    g.buttons.insert(bcode.into());
                                } else {
                                    g.buttons.remove(bcode);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    CallNextHookEx(None, ncode, wparam, lparam)
}

/// 每代钩子线程独享 RAII 清理守卫：钩子句柄仅存在于线程局部变量，绝不被他代跨线程误卸。
struct HookThreadCleanup {
    gen_id: u64,
    kb: Option<HHOOK>,
    mo: Option<HHOOK>,
}

impl Drop for HookThreadCleanup {
    fn drop(&mut self) {
        unsafe {
            if let Some(kb) = self.kb.take() {
                let _ = UnhookWindowsHookEx(kb);
            }
            if let Some(mo) = self.mo.take() {
                let _ = UnhookWindowsHookEx(mo);
            }
        }

        // 仅当未切换到更新代际时才清零 RUNNING，防止迟到线程清除新一代 RUNNING
        if RUNNING_GEN
            .compare_exchange(self.gen_id, 0, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            RUNNING.store(false, Ordering::Release);
        }

        let state_info = if let Ok(mut g) = SHARED.lock() {
            if ACTIVE_GEN.load(Ordering::Acquire) == self.gen_id {
                g.clear();
            }
            (g.paused, g.privacy_mode, g.system_privacy, g.state_gen)
        } else {
            (
                false,
                false,
                false,
                CURRENT_STATE_GEN.load(Ordering::Acquire),
            )
        };

        let is_current = ACTIVE_GEN.load(Ordering::Acquire) == self.gen_id;
        let is_cancelled = CANCELLED_GEN.load(Ordering::Acquire) >= self.gen_id;
        if is_current && !is_cancelled && ENABLED.load(Ordering::Acquire) {
            HOOK_FAILED.store(true, Ordering::Release);
            let (paused, privacy, system_privacy, state_gen) = state_info;
            let status = PanelStatus {
                revision: 0,
                permissions: evaluate_hook_permissions(true, false, paused, true),
                privacy,
                system_privacy,
                paused,
                typing_active: false,
            };
            let gens = SampleGens {
                hook_gen: self.gen_id,
                state_gen,
                running: false,
                enabled: true,
            };
            let (published, changed) = publish_status_for_gens(status, gens);
            if changed {
                dispatch_health_status(false, &published);
            }
        }
    }
}

unsafe fn hook_thread_main(gen_id: u64, tid_tx: mpsc::Sender<u32>, ready_tx: mpsc::Sender<bool>) {
    let tid = windows::Win32::System::Threading::GetCurrentThreadId();
    let _ = tid_tx.send(tid);

    let mut cleanup = HookThreadCleanup {
        gen_id,
        kb: None,
        mo: None,
    };

    if CANCELLED_GEN.load(Ordering::Acquire) >= gen_id {
        let _ = ready_tx.send(false);
        return;
    }

    let hmod = match GetModuleHandleW(PCWSTR::null()) {
        Ok(m) => m,
        Err(e) => {
            log::error!("GetModuleHandleW 失败: {e}");
            let _ = ready_tx.send(false);
            return;
        }
    };
    let hinst = windows::Win32::Foundation::HINSTANCE(hmod.0);
    let kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), Some(hinst), 0);
    let mo = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), Some(hinst), 0);
    match (kb, mo) {
        (Ok(kb_hook), Ok(mo_hook)) => {
            cleanup.kb = Some(kb_hook);
            cleanup.mo = Some(mo_hook);
            if CANCELLED_GEN.load(Ordering::Acquire) >= gen_id
                || ACTIVE_GEN.load(Ordering::Acquire) != gen_id
            {
                let _ = ready_tx.send(false);
                return;
            }
            RUNNING_GEN.store(gen_id, Ordering::Release);
            RUNNING.store(true, Ordering::Release);
            let _ = ready_tx.send(true);
        }
        (kb_res, mo_res) => {
            log::error!("钩子安装失败 kb={kb_res:?} mouse={mo_res:?}");
            if let Ok(kb_hook) = kb_res {
                cleanup.kb = Some(kb_hook);
            }
            if let Ok(mo_hook) = mo_res {
                cleanup.mo = Some(mo_hook);
            }
            let _ = ready_tx.send(false);
            return;
        }
    }

    let mut msg = MSG::default();
    loop {
        if CANCELLED_GEN.load(Ordering::Acquire) >= gen_id {
            break;
        }
        let ret = GetMessageW(&mut msg, None, 0, 0).0;
        if ret == 0 {
            break;
        }
        if ret < 0 {
            log::error!("Windows 钩子消息循环 GetMessageW 返回错误: {ret}");
            break;
        }
    }
}

pub(crate) struct InputService;

impl InputService {
    fn start_session_locked() -> Result<(), String> {
        let gen_id = NEXT_HOOK_GEN.fetch_add(1, Ordering::AcqRel) + 1;
        ACTIVE_GEN.store(gen_id, Ordering::Release);

        let (tid_tx, tid_rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let handle = std::thread::Builder::new()
            .name(format!("input-hooks-{gen_id}"))
            .spawn(move || unsafe { hook_thread_main(gen_id, tid_tx, ready_tx) })
            .map_err(|e| e.to_string())?;

        let tid = tid_rx.recv_timeout(Duration::from_secs(3)).ok();
        let ready = ready_rx
            .recv_timeout(Duration::from_secs(3))
            .unwrap_or(false);

        if !ready
            || !RUNNING.load(Ordering::Acquire)
            || RUNNING_GEN.load(Ordering::Acquire) != gen_id
        {
            CANCELLED_GEN.store(gen_id, Ordering::Release);
            if let Some(thread_id) = tid {
                unsafe {
                    let _ = PostThreadMessageW(thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            let _ = handle.join();
            return Err("全局输入钩子安装失败".into());
        }

        let thread_id = tid.unwrap_or(0);
        *HOOK_SESSION.lock().unwrap() = Some(HookSession {
            gen_id,
            thread_id,
            handle,
        });
        log::info!("全局输入同步已开启 (gen={gen_id})");
        Ok(())
    }

    pub fn start(_app: &AppHandle) -> Result<(), String> {
        let _lifecycle = HOOK_LIFECYCLE_LOCK.lock().unwrap();
        if let Some(session) = HOOK_SESSION.lock().unwrap().as_ref() {
            if RUNNING.load(Ordering::Acquire)
                && RUNNING_GEN.load(Ordering::Acquire) == session.gen_id
            {
                return Ok(());
            }
        }
        Self::stop_session_locked();
        Self::start_session_locked()
    }

    pub(crate) fn reinstall(app: &AppHandle) -> Result<(), String> {
        let res = {
            let _lifecycle = HOOK_LIFECYCLE_LOCK.lock().unwrap();
            Self::stop_session_locked();
            Self::start_session_locked()
        };

        let (paused, privacy, system_privacy, state_gen) = {
            let mut g = SHARED.lock().unwrap();
            g.clear();
            let sys_privacy = unsafe { check_system_privacy() };
            if g.system_privacy != sys_privacy {
                g.system_privacy = sys_privacy;
                g.bump_state_gen();
            }
            (g.paused, g.privacy_mode, g.system_privacy, g.state_gen)
        };
        let enabled = ENABLED.load(Ordering::Acquire);
        let hook_gen = ACTIVE_GEN.load(Ordering::Acquire);

        match res {
            Ok(()) => {
                HOOK_FAILED.store(false, Ordering::Release);
                let running = RUNNING.load(Ordering::Acquire);
                let candidate = PanelStatus {
                    revision: 0,
                    permissions: evaluate_hook_permissions(enabled, running, paused, false),
                    privacy,
                    system_privacy,
                    paused,
                    typing_active: false,
                };
                let (published, changed) = publish_status_for_gens(
                    candidate,
                    SampleGens {
                        hook_gen,
                        state_gen,
                        running,
                        enabled,
                    },
                );
                if changed {
                    dispatch_health_status(running, &published);
                }
                emit_status_frame(app, &published);
                Ok(())
            }
            Err(e) => {
                HOOK_FAILED.store(true, Ordering::Release);
                let running = RUNNING.load(Ordering::Acquire);
                let candidate = PanelStatus {
                    revision: 0,
                    permissions: evaluate_hook_permissions(enabled, running, paused, true),
                    privacy,
                    system_privacy,
                    paused,
                    typing_active: false,
                };
                let (published, changed) = publish_status_for_gens(
                    candidate,
                    SampleGens {
                        hook_gen,
                        state_gen,
                        running,
                        enabled,
                    },
                );
                if changed {
                    dispatch_health_status(running, &published);
                }
                emit_status_frame(app, &published);
                Err(e)
            }
        }
    }

    pub fn start_emitter(
        app: &AppHandle,
        settings: Arc<Mutex<Settings>>,
        _on_status_change: HealthStatusCallback,
    ) {
        if EMITTER_THREAD.lock().unwrap().is_some() {
            return;
        }
        let handle = app.clone();
        let emitter = std::thread::Builder::new()
            .name("input-emit".into())
            .spawn(move || emitter_loop(handle, settings))
            .map_err(|e| e.to_string())
            .expect("启动帧发射线程失败");
        EMITTER_THREAD.lock().unwrap().replace(emitter);
    }

    fn stop_session_locked() {
        let session = HOOK_SESSION.lock().unwrap().take();
        if let Some(sess) = session {
            CANCELLED_GEN.store(sess.gen_id, Ordering::Release);
            RUNNING.store(false, Ordering::Release);
            if sess.thread_id != 0 {
                unsafe {
                    let _ = PostThreadMessageW(sess.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
            let _ = sess.handle.join();
        }
    }

    pub fn stop(app: &AppHandle) {
        let had_session = {
            let _lifecycle = HOOK_LIFECYCLE_LOCK.lock().unwrap();
            let had_session =
                HOOK_SESSION.lock().unwrap().is_some() || RUNNING.load(Ordering::Acquire);
            Self::stop_session_locked();
            had_session
        };
        if !had_session {
            return;
        }

        let (paused, privacy, system_privacy, state_gen) = {
            let mut g = SHARED.lock().unwrap();
            g.clear();
            (g.paused, g.privacy_mode, g.system_privacy, g.state_gen)
        };
        let enabled = ENABLED.load(Ordering::Acquire);
        let hook_failed = HOOK_FAILED.load(Ordering::Acquire);
        let running = RUNNING.load(Ordering::Acquire);
        let hook_gen = ACTIVE_GEN.load(Ordering::Acquire);
        let status_candidate = PanelStatus {
            revision: 0,
            permissions: evaluate_hook_permissions(enabled, running, paused, hook_failed),
            privacy,
            system_privacy,
            paused,
            typing_active: false,
        };
        let (published, changed) = publish_status_for_gens(
            status_candidate,
            SampleGens {
                hook_gen,
                state_gen,
                running,
                enabled,
            },
        );
        if changed {
            dispatch_health_status(running, &published);
        }
        emit_status_frame(app, &published);
        log::info!("全局输入同步已停止");
    }
}

static FRAME_SEQ: AtomicU64 = AtomicU64::new(1);
static EMITTER_THREAD: Mutex<Option<std::thread::JoinHandle<()>>> = Mutex::new(None);

fn emit_status_frame(app: &AppHandle, status: &PanelStatus) {
    let frame = InputFrame {
        seq: FRAME_SEQ.fetch_add(1, Ordering::Relaxed),
        revision: status.revision,
        keys: vec![],
        buttons: vec![],
        cursor: NO_CURSOR,
        pointing_device: None,
        pulses: vec![],
        privacy: status.privacy,
        system_privacy: status.system_privacy,
        typing_active: status.typing_active,
        paused: status.paused,
        permissions: status.permissions.clone(),
    };
    let _ = app.emit("pet-input", &frame);
}

/// 唯一状态发布临界区：校验代际一致性并丢弃过期采样，分配单调 `revision` 后登记到 `LAST_STATUS`。
fn publish_status_for_gens(mut candidate: PanelStatus, gens: SampleGens) -> (PanelStatus, bool) {
    let mut last = LAST_STATUS.lock().unwrap();
    if ACTIVE_GEN.load(Ordering::Acquire) != gens.hook_gen
        || CURRENT_STATE_GEN.load(Ordering::Acquire) != gens.state_gen
        || RUNNING.load(Ordering::Acquire) != gens.running
        || ENABLED.load(Ordering::Acquire) != gens.enabled
    {
        let current = last
            .as_ref()
            .map(|entry| entry.status.clone())
            .unwrap_or(candidate);
        return (current, false);
    }

    let changed = last
        .as_ref()
        .map_or(true, |prev| !prev.status.same_state(&candidate));
    if changed {
        candidate.revision = next_status_revision();
        *last = Some(PublishedStatus {
            status: candidate.clone(),
            hook_gen: gens.hook_gen,
            state_gen: gens.state_gen,
        });
        (candidate, true)
    } else {
        if let Some(entry) = last.as_mut() {
            entry.hook_gen = gens.hook_gen;
            entry.state_gen = gens.state_gen;
        }
        (last.as_ref().unwrap().status.clone(), false)
    }
}

fn emitter_loop(app: AppHandle, _settings_store: Arc<Mutex<Settings>>) {
    let mut last_cursor = POINT {
        x: i32::MAX,
        y: i32::MAX,
    };
    let mut previous_frame: Option<InputFrame> = None;
    loop {
        std::thread::sleep(Duration::from_millis(CURSOR_TICK_MS));

        let mut pt = POINT {
            x: i32::MAX,
            y: i32::MAX,
        };
        unsafe {
            if windows::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt).is_err() {
                pt = last_cursor;
            }
        }
        let mut rel = POINT {
            x: -10000,
            y: -10000,
        };
        if pt.x != i32::MAX {
            if let Some(win) = app.get_webview_window("main") {
                if let (Ok(origin), Ok(scale)) = (win.outer_position(), win.scale_factor()) {
                    rel.x = ((pt.x - origin.x) as f64 / scale) as i32;
                    rel.y = ((pt.y - origin.y) as f64 / scale) as i32;
                }
            }
        }

        let (mut frame, status_candidate, gens) = {
            let mut g = match SHARED.lock() {
                Ok(g) => g,
                Err(_) => continue,
            };
            let sys_privacy = unsafe { check_system_privacy() };
            if g.system_privacy != sys_privacy {
                g.clear();
                g.system_privacy = sys_privacy;
                g.bump_state_gen();
            }

            let hook_gen = ACTIVE_GEN.load(Ordering::Acquire);
            let running = RUNNING.load(Ordering::Acquire);
            let enabled = ENABLED.load(Ordering::Acquire);
            let hook_failed = HOOK_FAILED.load(Ordering::Acquire);
            let state_gen = g.state_gen;
            let paused = g.paused;
            let privacy = g.privacy_mode;

            let now = now_ms();
            let typing_active = running
                && privacy
                && !paused
                && !sys_privacy
                && g.last_keydown_ms > 0
                && now.saturating_sub(g.last_keydown_ms) < TYPING_ACTIVE_MS;

            let raw_pulses = if running {
                std::mem::take(&mut g.pulses)
            } else {
                vec![]
            };
            let (raw_keys, raw_buttons) = if running {
                (
                    g.keys.iter().cloned().collect(),
                    g.buttons.iter().cloned().collect(),
                )
            } else {
                (vec![], vec![])
            };
            let (keys, buttons, pulses) = filter_frame_for_privacy(
                raw_keys,
                raw_buttons,
                raw_pulses,
                privacy,
                sys_privacy,
                paused,
            );
            let permissions = evaluate_hook_permissions(enabled, running, paused, hook_failed);
            let status_candidate = PanelStatus {
                revision: 0,
                permissions: permissions.clone(),
                privacy,
                system_privacy: sys_privacy,
                paused,
                typing_active,
            };

            let frame = InputFrame {
                seq: 0,
                revision: 0,
                keys,
                buttons,
                cursor: CursorPos {
                    x: rel.x as f64,
                    y: rel.y as f64,
                },
                pointing_device: None,
                pulses,
                privacy,
                system_privacy: sys_privacy,
                typing_active,
                paused,
                permissions,
            };
            last_cursor = pt;
            let gens = SampleGens {
                hook_gen,
                state_gen,
                running,
                enabled,
            };
            (frame, status_candidate, gens)
        };

        let (published_status, status_changed) = publish_status_for_gens(status_candidate, gens);
        frame.revision = published_status.revision;
        if status_changed {
            dispatch_health_status(gens.running, &published_status);
        }

        if previous_frame
            .as_ref()
            .map_or(true, |prev| !prev.same_payload(&frame))
        {
            frame.seq = FRAME_SEQ.fetch_add(1, Ordering::Relaxed);
            let _ = app.emit("pet-input", &frame);
            frame.seq = 0;
            frame.pulses.clear();
            previous_frame = Some(frame);
        }
    }
}

pub(crate) fn apply_enabled(app: &AppHandle, enabled: bool) -> Result<(), AppError> {
    ENABLED.store(enabled, Ordering::Release);
    if enabled {
        match InputService::start(app) {
            Ok(()) => {
                HOOK_FAILED.store(false, Ordering::Release);
                Ok(())
            }
            Err(e) => {
                log::error!("开启输入同步失败: {e}");
                HOOK_FAILED.store(true, Ordering::Release);
                let (paused, privacy, system_privacy, state_gen) = SHARED
                    .lock()
                    .map(|g| (g.paused, g.privacy_mode, g.system_privacy, g.state_gen))
                    .unwrap_or((
                        false,
                        false,
                        false,
                        CURRENT_STATE_GEN.load(Ordering::Acquire),
                    ));
                let running = RUNNING.load(Ordering::Acquire);
                let hook_gen = ACTIVE_GEN.load(Ordering::Acquire);
                let status = PanelStatus {
                    revision: 0,
                    permissions: evaluate_hook_permissions(true, running, paused, true),
                    privacy,
                    system_privacy,
                    paused,
                    typing_active: false,
                };
                let (published, changed) = publish_status_for_gens(
                    status,
                    SampleGens {
                        hook_gen,
                        state_gen,
                        running,
                        enabled: true,
                    },
                );
                if changed {
                    dispatch_health_status(running, &published);
                }
                Err(AppError::Permission(e))
            }
        }
    } else {
        HOOK_FAILED.store(false, Ordering::Release);
        InputService::stop(app);
        Ok(())
    }
}

pub(crate) fn apply_flags(privacy: bool, paused: bool) {
    let mut g = SHARED.lock().unwrap();
    let sys_privacy = unsafe { check_system_privacy() };
    let now_protected = privacy || paused || sys_privacy;
    if g.privacy_mode != privacy
        || g.paused != paused
        || g.system_privacy != sys_privacy
        || now_protected
    {
        g.clear();
    }
    g.privacy_mode = privacy;
    g.paused = paused;
    g.system_privacy = sys_privacy;
    g.bump_state_gen();
}

pub(crate) fn snapshot_frame() -> InputFrame {
    let (
        raw_keys,
        raw_buttons,
        shared_privacy,
        shared_paused,
        shared_sys_privacy,
        state_gen,
        hook_gen,
        running,
        enabled,
        hook_failed,
    ) = match SHARED.lock() {
        Ok(mut g) => {
            let sys_privacy = unsafe { check_system_privacy() };
            if g.system_privacy != sys_privacy {
                g.clear();
                g.system_privacy = sys_privacy;
                g.bump_state_gen();
            } else if sys_privacy {
                g.clear();
            }
            let hook_gen = ACTIVE_GEN.load(Ordering::Acquire);
            let running = RUNNING.load(Ordering::Acquire);
            let enabled = ENABLED.load(Ordering::Acquire);
            let hook_failed = HOOK_FAILED.load(Ordering::Acquire);
            (
                if running {
                    g.keys.iter().cloned().collect()
                } else {
                    vec![]
                },
                if running {
                    g.buttons.iter().cloned().collect()
                } else {
                    vec![]
                },
                g.privacy_mode,
                g.paused,
                sys_privacy,
                g.state_gen,
                hook_gen,
                running,
                enabled,
                hook_failed,
            )
        }
        Err(_) => (
            vec![],
            vec![],
            false,
            false,
            true,
            CURRENT_STATE_GEN.load(Ordering::Acquire),
            ACTIVE_GEN.load(Ordering::Acquire),
            RUNNING.load(Ordering::Acquire),
            ENABLED.load(Ordering::Acquire),
            HOOK_FAILED.load(Ordering::Acquire),
        ),
    };

    // 同一 LAST_STATUS 临界区内读取权威快照（若尚未初始化则就地登记初始权威快照）
    let (auth_status, initialized_now) = {
        let mut last = LAST_STATUS.lock().unwrap();
        if let Some(entry) = last.as_ref() {
            (entry.status.clone(), false)
        } else {
            let initial = PanelStatus {
                revision: next_status_revision(),
                permissions: evaluate_hook_permissions(
                    enabled,
                    running,
                    shared_paused,
                    hook_failed,
                ),
                privacy: shared_privacy,
                system_privacy: shared_sys_privacy,
                paused: shared_paused,
                typing_active: false,
            };
            *last = Some(PublishedStatus {
                status: initial.clone(),
                hook_gen,
                state_gen,
            });
            (initial, true)
        }
    };
    if initialized_now {
        dispatch_health_status(running, &auth_status);
    }

    let (keys, buttons, pulses) = filter_frame_for_privacy(
        raw_keys,
        raw_buttons,
        vec![],
        shared_privacy || auth_status.privacy,
        shared_sys_privacy || auth_status.system_privacy,
        shared_paused || auth_status.paused,
    );
    InputFrame {
        seq: 0,
        revision: auth_status.revision,
        keys,
        buttons,
        cursor: NO_CURSOR,
        pointing_device: None,
        pulses,
        privacy: auth_status.privacy,
        system_privacy: auth_status.system_privacy,
        typing_active: auth_status.typing_active,
        paused: auth_status.paused,
        permissions: auth_status.permissions,
    }
}

#[allow(dead_code)]
fn vk_to_scan(vk: u32) -> u32 {
    unsafe {
        MapVirtualKeyW(
            vk,
            windows::Win32::UI::Input::KeyboardAndMouse::MAP_VIRTUAL_KEY_TYPE(0),
        )
    }
}
