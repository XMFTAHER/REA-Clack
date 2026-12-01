//! 系统托盘适配器 —— 主线程同步回传错误、单锁最新三元组、health_revision 防回滚与主题切换响应。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::ThreadId;
use std::time::Duration;

use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{TrayIcon, TrayIconBuilder},
    AppHandle, Wry,
};

use crate::domain::error::AppError;
use crate::domain::pet_pack::{is_builtin_pet_id, is_valid_pet_id, PetPackSummary, BUILTIN_BREEDS};
use crate::domain::settings::Settings;
use crate::domain::tray::{
    tray_state_for_mode, tray_tooltip, TrayAction, TrayHealthPresentation, TrayIconState,
};
use crate::providers::TrayGateway;

pub(crate) const TRAY_ID: &str = "rea-clack-tray";

pub(crate) const MI_TOGGLE_VISIBLE: &str = "mi-visible";
pub(crate) const MI_SETTINGS: &str = "mi-settings";
pub(crate) const MI_TOGGLE_PAUSE: &str = "mi-pause";
pub(crate) const MI_TOGGLE_PRIVACY: &str = "mi-privacy";
pub(crate) const MI_TOGGLE_CLICKTHROUGH: &str = "mi-clickthrough";
pub(crate) const MI_TOGGLE_INPUT_SYNC: &str = "mi-input-sync";
pub(crate) const MI_TOGGLE_TRAY_MONO: &str = "mi-tray-mono";
pub(crate) const MI_CHAR_BINGO: &str = "mi-char-bingo";
pub(crate) const MI_CHAR_PIG: &str = "mi-char-pig";
pub(crate) const MI_CHAR_BLACK: &str = "mi-char-black";
pub(crate) const MI_CHAR_SIAMESE: &str = "mi-char-siamese";
pub(crate) const MI_CHAR_PACK_PREFIX: &str = "mi-char-pack:";
pub(crate) const MI_RESET_POS: &str = "mi-resetpos";
pub(crate) const MI_QUIT: &str = "mi-quit";

const ICON_COLOR_44: &[u8] = include_bytes!("../../icons/tray/tray-color-44.png");
const ICON_COLOR_32: &[u8] = include_bytes!("../../icons/tray/tray-color-32.png");
const ICON_TEMPLATE_44: &[u8] = include_bytes!("../../icons/tray/tray-template-44.png");
const ICON_TEMPLATE_32: &[u8] = include_bytes!("../../icons/tray/tray-template-32.png");
const ICON_TEMPLATE_WHITE_32: &[u8] = include_bytes!("../../icons/tray/tray-template-white-32.png");
const ICON_STATUS_THINKING: &[u8] = include_bytes!("../../icons/tray/tray-status-thinking.png");
const ICON_STATUS_SLEEP: &[u8] = include_bytes!("../../icons/tray/tray-status-sleep.png");
const ICON_STATUS_ALERT: &[u8] = include_bytes!("../../icons/tray/tray-status-alert.png");
const ICON_STATUS_BUSY: &[u8] = include_bytes!("../../icons/tray/tray-status-busy.png");
const ICON_STATUS_RUNNING: &[u8] = include_bytes!("../../icons/tray/tray-status-running.png");
const ICON_STATUS_ERROR: &[u8] = include_bytes!("../../icons/tray/tray-status-error.png");
const ICON_STATUS_UPDATE: &[u8] = include_bytes!("../../icons/tray/tray-status-update.png");
const ICON_STATUS_THINKING_32: &[u8] =
    include_bytes!("../../icons/tray/tray-status-thinking-32.png");
const ICON_STATUS_SLEEP_32: &[u8] = include_bytes!("../../icons/tray/tray-status-sleep-32.png");
const ICON_STATUS_ALERT_32: &[u8] = include_bytes!("../../icons/tray/tray-status-alert-32.png");
const ICON_STATUS_BUSY_32: &[u8] = include_bytes!("../../icons/tray/tray-status-busy-32.png");
const ICON_STATUS_RUNNING_32: &[u8] = include_bytes!("../../icons/tray/tray-status-running-32.png");
const ICON_STATUS_ERROR_32: &[u8] = include_bytes!("../../icons/tray/tray-status-error-32.png");
const ICON_STATUS_UPDATE_32: &[u8] = include_bytes!("../../icons/tray/tray-status-update-32.png");

#[derive(Clone)]
struct TrayMenuHandles {
    char_menu: Submenu<Wry>,
    char_items: Vec<(String, CheckMenuItem<Wry>)>,
    pause: CheckMenuItem<Wry>,
    privacy: CheckMenuItem<Wry>,
    clickthrough: CheckMenuItem<Wry>,
    input_sync: CheckMenuItem<Wry>,
    tray_mono: CheckMenuItem<Wry>,
}

struct TrayStateInner {
    latest_settings: Settings,
    settings_revision: u64,
    latest_packs: Vec<PetPackSummary>,
    packs_revision: u64,
    health_revision: u64,
    listener_running: bool,
    can_open_privacy_settings: bool,
    mono_mode: bool,
    light_monochrome: bool,
    status_override: Option<TrayIconState>,
    has_health_tooltip: bool,
    desired_generation: u64,
    applied_generation: u64,
    failed_generation: Option<u64>,
    handles: Option<TrayMenuHandles>,
}

impl Default for TrayStateInner {
    fn default() -> Self {
        Self {
            latest_settings: Settings::default(),
            settings_revision: 0,
            latest_packs: Vec::new(),
            packs_revision: 0,
            health_revision: 0,
            listener_running: true,
            can_open_privacy_settings: true,
            mono_mode: false,
            light_monochrome: false,
            status_override: None,
            has_health_tooltip: false,
            desired_generation: 0,
            applied_generation: 0,
            failed_generation: None,
            handles: None,
        }
    }
}

impl TrayStateInner {
    fn with_theme(light_monochrome: bool) -> Self {
        Self {
            light_monochrome,
            ..Self::default()
        }
    }

    fn record_settings(&mut self, settings: &Settings, revision: u64) {
        if (revision == 0 && self.settings_revision == 0)
            || (revision > 0 && revision >= self.settings_revision)
        {
            self.latest_settings = settings.clone();
            self.settings_revision = revision.max(1);
        }
        self.status_override = None;
        self.desired_generation += 1;
    }

    /// 记录宠物包列表刷新；拒绝低于已记录 `packs_revision` 的过期刷新，且不让过期 `settings_revision` 覆盖较新角色选择。
    fn record_packs_refresh(
        &mut self,
        settings: &Settings,
        settings_revision: u64,
        packs: &[PetPackSummary],
        packs_revision: u64,
    ) -> bool {
        if packs_revision > 0 && packs_revision < self.packs_revision {
            return false;
        }
        if packs_revision > 0 {
            self.packs_revision = packs_revision;
            self.latest_packs = packs.to_vec();
        }
        if (settings_revision == 0 && self.settings_revision == 0)
            || (settings_revision > 0 && settings_revision >= self.settings_revision)
        {
            self.latest_settings = settings.clone();
            self.settings_revision = settings_revision.max(1);
        }
        true
    }

    /// 记录健康回调；若 `health_revision` 低于已记录版本则拒绝（返回 `false`）。
    /// 若存在先前失败代际 (`failed_generation`)，允许触发一次补刷而不覆盖更新状态。
    fn record_health(
        &mut self,
        fallback_settings: &Settings,
        listener_running: bool,
        health_revision: u64,
        can_open_privacy_settings: bool,
    ) -> bool {
        if health_revision > 0 && health_revision < self.health_revision {
            return self.failed_generation.is_some();
        }
        if health_revision > 0 {
            self.health_revision = health_revision;
        }
        // 一旦已同步权威设置版本，健康回调绝不再用线程内可能过时的快照反写 latest_settings
        if self.settings_revision == 0 {
            self.latest_settings = fallback_settings.clone();
        }
        self.listener_running = listener_running;
        self.can_open_privacy_settings = can_open_privacy_settings;
        self.has_health_tooltip = true;
        self.status_override = None;
        self.desired_generation += 1;
        true
    }

    fn toggle_mono(&mut self) -> (Settings, bool) {
        self.mono_mode = !self.mono_mode;
        self.status_override = None;
        self.desired_generation += 1;
        (self.latest_settings.clone(), self.mono_mode)
    }

    fn apply_override(&mut self, state: TrayIconState) -> Option<(Settings, bool)> {
        let switched_to_template = state == TrayIconState::Template;
        if switched_to_template {
            self.mono_mode = true;
            self.status_override = None;
        } else {
            self.status_override = Some(state);
        }
        self.desired_generation += 1;
        if switched_to_template {
            Some((self.latest_settings.clone(), true))
        } else {
            None
        }
    }

    /// 仅当处于单色模式（或当前显示 Template）且深浅偏好确实改变时才要求刷新托盘图标。
    fn record_theme_changed(&mut self, light_monochrome: bool) -> bool {
        if self.light_monochrome == light_monochrome {
            return false;
        }
        self.light_monochrome = light_monochrome;
        if self.mono_mode || self.status_override == Some(TrayIconState::Template) {
            self.desired_generation += 1;
            true
        } else {
            false
        }
    }

    /// 始终依据当前锁内最新三元组 `(latest_settings, listener_running, mono_mode)` 与最新主题计算真实图标与悬停提示。
    fn resolve_presentation(&self) -> (TrayIconState, Option<&'static str>, bool) {
        let icon = self.status_override.unwrap_or_else(|| {
            tray_state_for_mode(&self.latest_settings, self.listener_running, self.mono_mode)
        });
        let tooltip = if self.has_health_tooltip {
            Some(tray_tooltip(
                self.latest_settings.input_sync_enabled,
                self.latest_settings.paused,
                self.listener_running,
                self.can_open_privacy_settings,
            ))
        } else {
            None
        };
        (icon, tooltip, self.light_monochrome)
    }
}

const TRAY_RETRY_MAX_ATTEMPTS: usize = 5;
const TRAY_RETRY_DELAY: Duration = Duration::from_secs(1);

pub(crate) struct TauriTrayGateway {
    app: AppHandle,
    main_thread_id: ThreadId,
    shared: Arc<Mutex<TrayStateInner>>,
    retry_scheduled: Arc<AtomicBool>,
}

impl TauriTrayGateway {
    pub fn new(app: AppHandle, main_thread_id: ThreadId) -> Self {
        let initial_light_mono = crate::adapters::platform::window::tray_prefers_light_monochrome();
        Self {
            app,
            main_thread_id,
            shared: Arc::new(Mutex::new(TrayStateInner::with_theme(initial_light_mono))),
            retry_scheduled: Arc::new(AtomicBool::new(false)),
        }
    }

    fn set_initial_state(
        &self,
        init_settings: &Settings,
        init_packs: &[PetPackSummary],
        handles: TrayMenuHandles,
    ) {
        if let Ok(mut guard) = self.shared.lock() {
            if guard.settings_revision == 0 {
                guard.latest_settings = init_settings.clone();
            }
            if guard.packs_revision == 0 {
                guard.latest_packs = init_packs.to_vec();
                guard.packs_revision = 1;
            }
            guard.handles = Some(handles);
        }
    }

    fn refresh_non_templated_theme(&self) {
        refresh_non_templated_theme_into(&self.shared);
    }

    fn flush_once(&self) -> Result<(), AppError> {
        self.refresh_non_templated_theme();
        flush_via_app_or_main(&self.app, self.main_thread_id, &self.shared)
    }

    /// 在主线程直接执行或从工作线程通过有界 `sync_channel` 同步等待主线程结果；
    /// 失败时启动单实例有界后台恢复任务（最多 5 次、每次间隔 1s）尝试自愈 `failed_generation`。
    fn flush_sync(&self) -> Result<(), AppError> {
        let res = self.flush_once();
        if res.is_err() {
            self.schedule_recovery_retry();
        }
        res
    }

    fn schedule_recovery_retry(&self) {
        if self
            .retry_scheduled
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        let app = self.app.clone();
        let main_thread_id = self.main_thread_id;
        let shared = Arc::clone(&self.shared);
        let retry_flag = Arc::clone(&self.retry_scheduled);
        if std::thread::Builder::new()
            .name("tray-recovery-retry".into())
            .spawn(move || {
                struct ResetFlag(Arc<AtomicBool>);
                impl Drop for ResetFlag {
                    fn drop(&mut self) {
                        self.0.store(false, Ordering::Release);
                    }
                }
                let _reset = ResetFlag(retry_flag);
                let _ = run_bounded_tray_retry(
                    TRAY_RETRY_MAX_ATTEMPTS,
                    TRAY_RETRY_DELAY,
                    || {
                        refresh_non_templated_theme_into(&shared);
                        if shared.lock().unwrap().failed_generation.is_none() {
                            return Ok(true);
                        }
                        flush_via_app_or_main(&app, main_thread_id, &shared)?;
                        Ok(shared.lock().unwrap().failed_generation.is_none())
                    },
                    std::thread::sleep,
                );
            })
            .is_err()
        {
            self.retry_scheduled.store(false, Ordering::Release);
        }
    }

    fn sync_menu_checks_inner(&self, fallback_settings: &Settings, _mono_mode: bool) {
        let shared = Arc::clone(&self.shared);
        let fallback = fallback_settings.clone();
        let update_checks = move || {
            let (h, settings, mono_mode) = {
                let Ok(guard) = shared.lock() else {
                    return;
                };
                let Some(h) = guard.handles.clone() else {
                    return;
                };
                let effective = if guard.settings_revision > 0 {
                    guard.latest_settings.clone()
                } else {
                    fallback
                };
                (h, effective, guard.mono_mode)
            };
            let breed = settings.breed.as_str();
            for (id, item) in &h.char_items {
                let _ = item.set_checked(is_breed_checked(id, breed));
            }
            let _ = h.pause.set_checked(settings.paused);
            let _ = h.privacy.set_checked(settings.privacy_mode);
            let _ = h.clickthrough.set_checked(settings.click_through);
            let _ = h.input_sync.set_checked(settings.input_sync_enabled);
            let _ = h.tray_mono.set_checked(mono_mode);
        };

        if std::thread::current().id() == self.main_thread_id {
            update_checks();
        } else {
            let _ = self.app.run_on_main_thread(update_checks);
        }
    }
}

fn refresh_non_templated_theme_into(shared: &Arc<Mutex<TrayStateInner>>) {
    if !crate::adapters::platform::window::TRAY_PREFERS_TEMPLATED {
        let light_mono = crate::adapters::platform::window::tray_prefers_light_monochrome();
        if let Ok(mut guard) = shared.lock() {
            guard.record_theme_changed(light_mono);
        }
    }
}

fn flush_via_app_or_main(
    app: &AppHandle,
    main_thread_id: ThreadId,
    shared: &Arc<Mutex<TrayStateInner>>,
) -> Result<(), AppError> {
    if std::thread::current().id() == main_thread_id {
        return flush_latest_tray_state(shared, |icon, tooltip, light_mono| {
            apply_tray_on_main(app, icon, tooltip, light_mono)
        });
    }

    let app_cloned = app.clone();
    let shared_cloned = Arc::clone(shared);
    let (tx, rx) = mpsc::sync_channel::<Result<(), AppError>>(1);
    app.run_on_main_thread(move || {
        let res = flush_latest_tray_state(&shared_cloned, |icon, tooltip, light_mono| {
            apply_tray_on_main(&app_cloned, icon, tooltip, light_mono)
        });
        let _ = tx.send(res);
    })
    .map_err(|e| AppError::Tray(e.to_string()))?;

    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|e| AppError::Tray(format!("等待主线程刷新托盘超时或通道关闭: {e}")))?
}

fn run_bounded_tray_retry<F, S>(
    max_attempts: usize,
    delay: Duration,
    mut attempt_fn: F,
    mut sleep_fn: S,
) -> bool
where
    F: FnMut() -> Result<bool, AppError>,
    S: FnMut(Duration),
{
    for attempt in 0..max_attempts {
        sleep_fn(delay);
        match attempt_fn() {
            Ok(true) => return true,
            Ok(false) => {}
            Err(e) => {
                log::warn!(
                    "托盘失败代际第 {}/{} 次恢复重试失败: {e}",
                    attempt + 1,
                    max_attempts
                );
            }
        }
    }
    false
}

/// 在单锁下按最新 generation 与最新三元组刷新托盘图标与 tooltip，记录成功或失败代际并向上传播错误。
fn flush_latest_tray_state<F>(
    shared: &Arc<Mutex<TrayStateInner>>,
    mut apply_fn: F,
) -> Result<(), AppError>
where
    F: FnMut(TrayIconState, Option<&'static str>, bool) -> Result<(), AppError>,
{
    let (generation, icon, tooltip, light_mono) = {
        let guard = shared.lock().unwrap();
        if guard.applied_generation >= guard.desired_generation && guard.failed_generation.is_none()
        {
            return Ok(());
        }
        let (icon, tooltip, light_mono) = guard.resolve_presentation();
        (guard.desired_generation, icon, tooltip, light_mono)
    };

    match apply_fn(icon, tooltip, light_mono) {
        Ok(()) => {
            let mut guard = shared.lock().unwrap();
            if generation > guard.applied_generation {
                guard.applied_generation = generation;
            }
            if guard.failed_generation.is_some_and(|fg| generation >= fg) {
                guard.failed_generation = None;
            }
            Ok(())
        }
        Err(err) => {
            let mut guard = shared.lock().unwrap();
            let prev = guard.failed_generation.unwrap_or(0);
            guard.failed_generation = Some(prev.max(generation));
            Err(err)
        }
    }
}

fn apply_tray_on_main(
    app: &AppHandle,
    state: TrayIconState,
    tooltip: Option<&str>,
    light_monochrome: bool,
) -> Result<(), AppError> {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return Err(AppError::Tray("托盘图标实例不存在".into()));
    };
    let bytes = select_icon_bytes(
        state,
        crate::adapters::platform::window::TRAY_DEFAULT_USE_44,
        light_monochrome,
    );
    let icon = Image::from_bytes(bytes)
        .map(|img| img.to_owned())
        .map_err(|e| AppError::Tray(e.to_string()))?;
    if crate::adapters::platform::window::TRAY_PREFERS_TEMPLATED && state.is_template() {
        tray.set_icon_templated(Some(icon))
            .map_err(|e| AppError::Tray(e.to_string()))?;
    } else {
        tray.set_icon(Some(icon))
            .map_err(|e| AppError::Tray(e.to_string()))?;
    }
    if let Some(tip) = tooltip {
        tray.set_tooltip(Some(tip))
            .map_err(|e| AppError::Tray(e.to_string()))?;
    }
    Ok(())
}

impl TrayGateway for TauriTrayGateway {
    fn sync_menu_checks(&self, s: &Settings) {
        let mono = self.is_mono_mode();
        self.sync_menu_checks_inner(s, mono);
    }

    fn refresh_breeds(
        &self,
        settings: &Settings,
        settings_revision: u64,
        packs: &[PetPackSummary],
        packs_revision: u64,
    ) -> Result<(), AppError> {
        let char_menu = {
            let mut guard = self.shared.lock().unwrap();
            if !guard.record_packs_refresh(settings, settings_revision, packs, packs_revision) {
                return Ok(());
            }
            guard.handles.as_ref().map(|h| h.char_menu.clone())
        };
        let Some(char_menu) = char_menu else {
            return Ok(());
        };

        let apply_submenu = |app: &AppHandle, shared: &Arc<Mutex<TrayStateInner>>| -> Result<(), AppError> {
            let (breed, latest_packs) = {
                let guard = shared.lock().unwrap();
                (guard.latest_settings.breed.clone(), guard.latest_packs.clone())
            };
            let new_items = populate_char_submenu(app, &char_menu, &breed, &latest_packs)
                .map_err(|e| AppError::Tray(e.to_string()))?;
            let mut guard = shared.lock().unwrap();
            if let Some(handles) = guard.handles.as_mut() {
                handles.char_items = new_items;
            }
            Ok(())
        };

        if std::thread::current().id() == self.main_thread_id {
            return apply_submenu(&self.app, &self.shared);
        }

        let app_cloned = self.app.clone();
        let shared_cloned = Arc::clone(&self.shared);
        let (tx, rx) = mpsc::sync_channel::<Result<(), AppError>>(1);
        self.app
            .run_on_main_thread(move || {
                let (breed, latest_packs) = {
                    let guard = shared_cloned.lock().unwrap();
                    (guard.latest_settings.breed.clone(), guard.latest_packs.clone())
                };
                let res = populate_char_submenu(&app_cloned, &char_menu, &breed, &latest_packs)
                    .map_err(|e| AppError::Tray(e.to_string()))
                    .map(|new_items| {
                        let mut guard = shared_cloned.lock().unwrap();
                        if let Some(handles) = guard.handles.as_mut() {
                            handles.char_items = new_items;
                        }
                    });
                let _ = tx.send(res);
            })
            .map_err(|e| AppError::Tray(e.to_string()))?;

        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|e| AppError::Tray(format!("等待主线程刷新角色菜单超时或通道关闭: {e}")))?
    }

    fn sync_for_settings(&self, s: &Settings, revision: u64) -> Result<(), AppError> {
        let (latest, mono) = {
            let mut guard = self.shared.lock().unwrap();
            guard.record_settings(s, revision);
            (guard.latest_settings.clone(), guard.mono_mode)
        };
        self.sync_menu_checks_inner(&latest, mono);
        self.flush_sync()
    }

    fn sync_health(
        &self,
        fallback_settings: &Settings,
        listener_running: bool,
        health_revision: u64,
        can_open_privacy_settings: bool,
        _health: TrayHealthPresentation,
    ) -> Result<(), AppError> {
        let should_flush = {
            let mut guard = self.shared.lock().unwrap();
            guard.record_health(
                fallback_settings,
                listener_running,
                health_revision,
                can_open_privacy_settings,
            )
        };
        if !should_flush {
            return Ok(());
        }
        self.flush_sync()
    }

    fn toggle_mono_mode(&self) -> Result<(), AppError> {
        let (latest, mono) = {
            let mut guard = self.shared.lock().unwrap();
            guard.toggle_mono()
        };
        self.sync_menu_checks_inner(&latest, mono);
        self.flush_sync()
    }

    fn apply_status_override(&self, state: TrayIconState) -> Result<(), AppError> {
        let menu_sync = {
            let mut guard = self.shared.lock().unwrap();
            guard.apply_override(state)
        };
        if let Some((latest, mono)) = menu_sync {
            self.sync_menu_checks_inner(&latest, mono);
        }
        self.flush_sync()
    }

    fn on_system_theme_changed(&self, light_monochrome: bool) -> Result<(), AppError> {
        let should_flush = {
            let mut guard = self.shared.lock().unwrap();
            guard.record_theme_changed(light_monochrome)
        };
        if !should_flush {
            return Ok(());
        }
        self.flush_sync()
    }

    fn is_mono_mode(&self) -> bool {
        self.shared.lock().unwrap().mono_mode
    }

    fn is_listener_running(&self) -> bool {
        self.shared.lock().unwrap().listener_running
    }
}

pub(crate) fn select_icon_bytes(
    state: TrayIconState,
    use_44: bool,
    light_monochrome: bool,
) -> &'static [u8] {
    match state {
        TrayIconState::Default => {
            if use_44 {
                ICON_COLOR_44
            } else {
                ICON_COLOR_32
            }
        }
        TrayIconState::Thinking => {
            if use_44 {
                ICON_STATUS_THINKING
            } else {
                ICON_STATUS_THINKING_32
            }
        }
        TrayIconState::Sleep => {
            if use_44 {
                ICON_STATUS_SLEEP
            } else {
                ICON_STATUS_SLEEP_32
            }
        }
        TrayIconState::Alert => {
            if use_44 {
                ICON_STATUS_ALERT
            } else {
                ICON_STATUS_ALERT_32
            }
        }
        TrayIconState::Busy => {
            if use_44 {
                ICON_STATUS_BUSY
            } else {
                ICON_STATUS_BUSY_32
            }
        }
        TrayIconState::Running => {
            if use_44 {
                ICON_STATUS_RUNNING
            } else {
                ICON_STATUS_RUNNING_32
            }
        }
        TrayIconState::Error => {
            if use_44 {
                ICON_STATUS_ERROR
            } else {
                ICON_STATUS_ERROR_32
            }
        }
        TrayIconState::Update => {
            if use_44 {
                ICON_STATUS_UPDATE
            } else {
                ICON_STATUS_UPDATE_32
            }
        }
        TrayIconState::Template => {
            if use_44 {
                ICON_TEMPLATE_44
            } else if light_monochrome {
                ICON_TEMPLATE_WHITE_32
            } else {
                ICON_TEMPLATE_32
            }
        }
    }
}

fn png_bytes(state: TrayIconState) -> &'static [u8] {
    select_icon_bytes(
        state,
        crate::adapters::platform::window::TRAY_DEFAULT_USE_44,
        crate::adapters::platform::window::tray_prefers_light_monochrome(),
    )
}

pub(crate) fn load_icon(state: TrayIconState) -> tauri::Result<Image<'static>> {
    let img = Image::from_bytes(png_bytes(state))?;
    Ok(img.to_owned())
}

fn builtin_char_menu_id(id: &str) -> Option<&'static str> {
    match id {
        "bingo" => Some(MI_CHAR_BINGO),
        "pig" => Some(MI_CHAR_PIG),
        "black" => Some(MI_CHAR_BLACK),
        "siamese" => Some(MI_CHAR_SIAMESE),
        _ => None,
    }
}

fn is_breed_checked(item_id: &str, current_breed: &str) -> bool {
    if item_id == "siamese" {
        current_breed == "siamese" || current_breed == "huangzongzi"
    } else {
        current_breed == item_id
    }
}

fn populate_char_submenu(
    app: &AppHandle,
    char_menu: &Submenu<Wry>,
    current_breed: &str,
    packs: &[PetPackSummary],
) -> tauri::Result<Vec<(String, CheckMenuItem<Wry>)>> {
    if let Ok(existing) = char_menu.items() {
        for item in existing {
            let _ = char_menu.remove(&item);
        }
    }

    let mut char_items = Vec::with_capacity(BUILTIN_BREEDS.len() + packs.len());
    for (id, label) in BUILTIN_BREEDS {
        let Some(menu_id) = builtin_char_menu_id(id) else {
            continue;
        };
        let item = CheckMenuItem::with_id(
            app,
            menu_id,
            *label,
            true,
            is_breed_checked(id, current_breed),
            None::<&str>,
        )?;
        char_menu.append(&item)?;
        char_items.push(((*id).to_string(), item));
    }

    let user_packs: Vec<&PetPackSummary> = packs
        .iter()
        .filter(|p| is_valid_pet_id(&p.id) && !is_builtin_pet_id(&p.id))
        .collect();
    if !user_packs.is_empty() {
        let sep = PredefinedMenuItem::separator(app)?;
        char_menu.append(&sep)?;
        for pack in user_packs {
            let menu_id = format!("{MI_CHAR_PACK_PREFIX}{}", pack.id);
            let item = CheckMenuItem::with_id(
                app,
                menu_id,
                &pack.name,
                true,
                is_breed_checked(&pack.id, current_breed),
                None::<&str>,
            )?;
            char_menu.append(&item)?;
            char_items.push((pack.id.clone(), item));
        }
    }

    Ok(char_items)
}

fn menu_id_to_action(id: &str) -> Option<TrayAction> {
    match id {
        MI_TOGGLE_VISIBLE => Some(TrayAction::ToggleVisible),
        MI_SETTINGS => Some(TrayAction::OpenSettings),
        MI_CHAR_BINGO => Some(TrayAction::SelectBreed("bingo".into())),
        MI_CHAR_PIG => Some(TrayAction::SelectBreed("pig".into())),
        MI_CHAR_BLACK => Some(TrayAction::SelectBreed("black".into())),
        MI_CHAR_SIAMESE => Some(TrayAction::SelectBreed("siamese".into())),
        MI_TOGGLE_PAUSE => Some(TrayAction::TogglePause),
        MI_TOGGLE_PRIVACY => Some(TrayAction::TogglePrivacy),
        MI_TOGGLE_CLICKTHROUGH => Some(TrayAction::ToggleClickThrough),
        MI_TOGGLE_INPUT_SYNC => Some(TrayAction::ToggleInputSync),
        MI_TOGGLE_TRAY_MONO => Some(TrayAction::ToggleMonoMode),
        MI_RESET_POS => Some(TrayAction::ResetPosition),
        MI_QUIT => Some(TrayAction::Quit),
        _ => id.strip_prefix(MI_CHAR_PACK_PREFIX).and_then(|pack_id| {
            if is_valid_pet_id(pack_id) && !is_builtin_pet_id(pack_id) {
                Some(TrayAction::SelectBreed(pack_id.to_string()))
            } else {
                None
            }
        }),
    }
}

pub(crate) fn setup(
    app: &AppHandle,
    init_settings: &Settings,
    init_packs: &[PetPackSummary],
    init_state: TrayIconState,
    gateway: &TauriTrayGateway,
    on_action: Arc<dyn Fn(TrayAction) + Send + Sync>,
) -> tauri::Result<TrayIcon> {
    let mono = gateway.is_mono_mode();

    let show_hide = MenuItem::with_id(
        app,
        MI_TOGGLE_VISIBLE,
        "显示 / 隐藏桌宠",
        true,
        None::<&str>,
    )?;
    let char_menu = Submenu::new(app, "切换角色", true)?;
    let char_items = populate_char_submenu(app, &char_menu, &init_settings.breed, init_packs)?;
    let settings = MenuItem::with_id(app, MI_SETTINGS, "打开设置...", true, None::<&str>)?;
    let pause = CheckMenuItem::with_id(
        app,
        MI_TOGGLE_PAUSE,
        "暂停同步",
        true,
        init_settings.paused,
        None::<&str>,
    )?;
    let privacy = CheckMenuItem::with_id(
        app,
        MI_TOGGLE_PRIVACY,
        "隐私模式",
        true,
        init_settings.privacy_mode,
        None::<&str>,
    )?;
    let clickthrough = CheckMenuItem::with_id(
        app,
        MI_TOGGLE_CLICKTHROUGH,
        "鼠标穿透",
        true,
        init_settings.click_through,
        None::<&str>,
    )?;
    let input_sync = CheckMenuItem::with_id(
        app,
        MI_TOGGLE_INPUT_SYNC,
        "全局键鼠同步",
        true,
        init_settings.input_sync_enabled,
        None::<&str>,
    )?;
    let tray_mono = CheckMenuItem::with_id(
        app,
        MI_TOGGLE_TRAY_MONO,
        "单色托盘图标",
        true,
        mono,
        None::<&str>,
    )?;
    let resetpos = MenuItem::with_id(app, MI_RESET_POS, "重置桌宠位置", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MI_QUIT, "退出 REA Clack Pet", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let sep4 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_hide,
            &char_menu,
            &sep1,
            &settings,
            &sep2,
            &input_sync,
            &pause,
            &privacy,
            &clickthrough,
            &tray_mono,
            &sep3,
            &resetpos,
            &sep4,
            &quit,
        ],
    )?;

    gateway.set_initial_state(
        init_settings,
        init_packs,
        TrayMenuHandles {
            char_menu,
            char_items,
            pause,
            privacy,
            clickthrough,
            input_sync,
            tray_mono,
        },
    );

    let icon = load_icon(init_state)?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(crate::adapters::platform::window::TRAY_MENU_ON_LEFT_CLICK)
        .tooltip("REA Clack Pet · Bingo")
        .on_menu_event(move |_app, event| {
            if let Some(action) = menu_id_to_action(event.id.as_ref()) {
                on_action(action);
            }
        });
    builder =
        if crate::adapters::platform::window::TRAY_PREFERS_TEMPLATED && init_state.is_template() {
            builder.icon_templated(icon)
        } else {
            builder.icon(icon)
        };
    builder.build(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ICON_ICO: &[u8] = include_bytes!("../../icons/icon.ico");

    #[test]
    fn all_bingo_tray_icons_decode_cleanly() {
        let states = [
            TrayIconState::Default,
            TrayIconState::Thinking,
            TrayIconState::Sleep,
            TrayIconState::Alert,
            TrayIconState::Busy,
            TrayIconState::Running,
            TrayIconState::Error,
            TrayIconState::Update,
            TrayIconState::Template,
        ];
        for state in states {
            let img = load_icon(state).expect("tray PNG must decode");
            assert!(img.width() >= 32, "width too small for {:?}", state);
            assert!(img.height() >= 32, "height too small for {:?}", state);
            assert!(!img.rgba().is_empty());
        }
    }

    #[test]
    fn stale_health_flush_never_overwrites_mono_template_or_paused_sleep_icon() {
        let shared = Arc::new(Mutex::new(TrayStateInner::default()));
        let active_settings = Settings {
            input_sync_enabled: true,
            paused: false,
            ..Settings::default()
        };
        let paused_settings = Settings {
            input_sync_enabled: true,
            paused: true,
            ..Settings::default()
        };

        // 场景 A：后台健康刷新与单色模式并发竞争
        shared.lock().unwrap().record_settings(&active_settings, 1);
        assert!(shared
            .lock()
            .unwrap()
            .record_health(&active_settings, true, 1, true));
        let queued_task_1 = Arc::clone(&shared);

        shared.lock().unwrap().toggle_mono();
        let queued_task_2 = Arc::clone(&shared);

        let mut applied_icons = Vec::new();
        flush_latest_tray_state(&queued_task_1, |icon, _tip, _light| {
            applied_icons.push(icon);
            Ok(())
        })
        .unwrap();
        flush_latest_tray_state(&queued_task_2, |icon, _tip, _light| {
            applied_icons.push(icon);
            Ok(())
        })
        .unwrap();
        assert_eq!(applied_icons, vec![TrayIconState::Template]);

        // 场景 B：关闭单色后，主线程先提交 paused=true (rev=2)，输入线程随后带过期 paused=false 触发健康回调
        shared.lock().unwrap().toggle_mono();
        shared.lock().unwrap().record_settings(&paused_settings, 2);
        assert!(shared
            .lock()
            .unwrap()
            .record_health(&active_settings, false, 2, true));

        let mut applied_b = Vec::new();
        flush_latest_tray_state(&shared, |icon, tip, _light| {
            applied_b.push((icon, tip));
            Ok(())
        })
        .unwrap();
        assert_eq!(
            applied_b,
            vec![(TrayIconState::Sleep, Some("REA Clack Pet"))]
        );

        // 场景 C：running=false (health_revision=10) 后迟到 running=true (health_revision=9) 绝不回滚 Alert
        shared.lock().unwrap().record_settings(&active_settings, 3);
        assert!(shared
            .lock()
            .unwrap()
            .record_health(&active_settings, false, 10, true));
        flush_latest_tray_state(&shared, |_icon, _tip, _light| Ok(())).unwrap();

        let accepted_stale = shared
            .lock()
            .unwrap()
            .record_health(&active_settings, true, 9, true);
        assert!(!accepted_stale);
        assert!(!shared.lock().unwrap().listener_running);
        assert_eq!(
            shared.lock().unwrap().resolve_presentation().0,
            TrayIconState::Alert
        );
    }

    #[test]
    fn system_theme_change_refreshes_only_when_mono_mode_and_preference_changed() {
        let shared = Arc::new(Mutex::new(TrayStateInner::with_theme(false)));
        let settings = Settings::default();
        shared.lock().unwrap().record_settings(&settings, 1);
        flush_latest_tray_state(&shared, |_, _, _| Ok(())).unwrap();

        // 非单色模式下切换系统深浅色，不触发多余托盘刷新
        assert!(!shared.lock().unwrap().record_theme_changed(true));

        // 开启单色模式，并刷新一次
        shared.lock().unwrap().toggle_mono();
        let mut flushed_themes = Vec::new();
        flush_latest_tray_state(&shared, |icon, _, light| {
            flushed_themes.push((icon, light));
            Ok(())
        })
        .unwrap();
        assert_eq!(flushed_themes, vec![(TrayIconState::Template, true)]);

        // 同值主题重复事件不刷新
        assert!(!shared.lock().unwrap().record_theme_changed(true));

        // 切换到浅色任务栏（light_monochrome=false），立即触发单色图标刷新并切换图标字节
        assert!(shared.lock().unwrap().record_theme_changed(false));
        flush_latest_tray_state(&shared, |icon, _, light| {
            flushed_themes.push((icon, light));
            assert_eq!(select_icon_bytes(icon, false, light), ICON_TEMPLATE_32);
            Ok(())
        })
        .unwrap();
        assert_eq!(
            flushed_themes,
            vec![
                (TrayIconState::Template, true),
                (TrayIconState::Template, false)
            ]
        );
    }

    #[test]
    fn flush_failure_marks_failed_generation_and_recovers_on_next_flush() {
        let shared = Arc::new(Mutex::new(TrayStateInner::default()));
        shared
            .lock()
            .unwrap()
            .record_settings(&Settings::default(), 1);

        let err = flush_latest_tray_state(&shared, |_, _, _| {
            Err(AppError::Tray("tooltip failed".into()))
        })
        .expect_err("flush error must propagate");
        assert!(matches!(err, AppError::Tray(_)));
        assert_eq!(shared.lock().unwrap().failed_generation, Some(1));

        // 下次健康或重试刷新可顺带补刷并清除 failed_generation
        assert!(shared
            .lock()
            .unwrap()
            .record_health(&Settings::default(), true, 1, true));
        flush_latest_tray_state(&shared, |_, _, _| Ok(())).unwrap();
        assert_eq!(shared.lock().unwrap().failed_generation, None);
    }

    #[test]
    fn all_tray_matrix_variants_decode_with_exact_dimensions() {
        let states = [
            TrayIconState::Default,
            TrayIconState::Thinking,
            TrayIconState::Sleep,
            TrayIconState::Alert,
            TrayIconState::Busy,
            TrayIconState::Running,
            TrayIconState::Error,
            TrayIconState::Update,
            TrayIconState::Template,
        ];
        for use_44 in [true, false] {
            let expected_dim = if use_44 { 44 } else { 32 };
            for light_mono in [false, true] {
                for state in states {
                    let bytes = select_icon_bytes(state, use_44, light_mono);
                    let img = Image::from_bytes(bytes).expect("tray matrix PNG must decode");
                    assert_eq!(
                        img.width(),
                        expected_dim,
                        "width mismatch for {:?} use_44={use_44} light_mono={light_mono}",
                        state
                    );
                    assert_eq!(
                        img.height(),
                        expected_dim,
                        "height mismatch for {:?} use_44={use_44} light_mono={light_mono}",
                        state
                    );
                    assert!(!img.rgba().is_empty());
                }
            }
        }
        assert_ne!(
            select_icon_bytes(TrayIconState::Template, false, false),
            select_icon_bytes(TrayIconState::Template, false, true),
            "Windows light/dark taskbar monochrome icons must differ"
        );
    }

    #[test]
    fn windows_app_ico_contains_all_nine_dpi_entries_with_valid_headers() {
        assert!(ICON_ICO.len() > 6 + 9 * 16);
        let reserved = u16::from_le_bytes([ICON_ICO[0], ICON_ICO[1]]);
        let ico_type = u16::from_le_bytes([ICON_ICO[2], ICON_ICO[3]]);
        let count = u16::from_le_bytes([ICON_ICO[4], ICON_ICO[5]]);
        assert_eq!(reserved, 0);
        assert_eq!(ico_type, 1);
        assert_eq!(count, 9);

        let expected_sizes = [16u32, 20, 24, 32, 40, 48, 64, 128, 256];
        let mut parsed_sizes = Vec::new();
        for i in 0..usize::from(count) {
            let base = 6 + i * 16;
            let w = if ICON_ICO[base] == 0 {
                256
            } else {
                u32::from(ICON_ICO[base])
            };
            let h = if ICON_ICO[base + 1] == 0 {
                256
            } else {
                u32::from(ICON_ICO[base + 1])
            };
            assert_eq!(w, h);
            let data_size = u32::from_le_bytes([
                ICON_ICO[base + 8],
                ICON_ICO[base + 9],
                ICON_ICO[base + 10],
                ICON_ICO[base + 11],
            ]) as usize;
            let offset = u32::from_le_bytes([
                ICON_ICO[base + 12],
                ICON_ICO[base + 13],
                ICON_ICO[base + 14],
                ICON_ICO[base + 15],
            ]) as usize;
            assert!(offset + data_size <= ICON_ICO.len());
            let payload = &ICON_ICO[offset..offset + data_size];
            let is_png = payload.starts_with(b"\x89PNG\r\n\x1a\n");
            let is_bmp_dib = payload.len() >= 4
                && u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]) == 40;
            assert!(
                is_png || is_bmp_dib,
                "ICO entry {w}x{h} missing PNG/BMP header"
            );
            parsed_sizes.push(w);
        }
        assert_eq!(parsed_sizes, expected_sizes);
    }

    #[test]
    fn bounded_tray_retry_recovers_after_transient_failure_and_clears_failed_generation() {
        let shared = Arc::new(Mutex::new(TrayStateInner::with_theme(true)));
        {
            let mut g = shared.lock().unwrap();
            g.record_settings(&Settings::default(), 1);
        }

        let mut attempts = 0usize;
        // 首次触发失败记录 failed_generation
        let first = flush_latest_tray_state(&shared, |_, _, _| {
            attempts += 1;
            Err(AppError::Tray("transient fail".into()))
        });
        assert!(first.is_err());
        assert_eq!(shared.lock().unwrap().failed_generation, Some(1));

        // 后台有界重试：前 2 次继续失败，第 3 次成功恢复并清空 failed_generation
        let mut sleeps = 0usize;
        let recovered = run_bounded_tray_retry(
            5,
            Duration::from_millis(10),
            || {
                flush_latest_tray_state(&shared, |_, _, _| {
                    attempts += 1;
                    if attempts < 4 {
                        Err(AppError::Tray("still busy".into()))
                    } else {
                        Ok(())
                    }
                })?;
                Ok(shared.lock().unwrap().failed_generation.is_none())
            },
            |_| sleeps += 1,
        );

        assert!(recovered);
        assert_eq!(sleeps, 3);
        assert_eq!(attempts, 4);
        assert_eq!(shared.lock().unwrap().failed_generation, None);
    }

    #[test]
    fn bounded_tray_retry_stops_at_max_attempts_without_infinite_loop() {
        let shared = Arc::new(Mutex::new(TrayStateInner::with_theme(false)));
        {
            let mut g = shared.lock().unwrap();
            g.record_settings(&Settings::default(), 1);
        }
        let _ = flush_latest_tray_state(&shared, |_, _, _| Err(AppError::Tray("down".into())));

        let mut attempts = 0usize;
        let mut sleeps = 0usize;
        let recovered = run_bounded_tray_retry(
            5,
            Duration::from_millis(10),
            || {
                attempts += 1;
                flush_latest_tray_state(&shared, |_, _, _| {
                    Err(AppError::Tray("still down".into()))
                })?;
                Ok(shared.lock().unwrap().failed_generation.is_none())
            },
            |_| sleeps += 1,
        );

        assert!(!recovered);
        assert_eq!(attempts, 5);
        assert_eq!(sleeps, 5);
        assert_eq!(shared.lock().unwrap().failed_generation, Some(1));
    }

    #[test]
    fn menu_id_to_action_handles_all_builtins_and_dynamic_packs() {
        assert_eq!(
            menu_id_to_action(MI_CHAR_BINGO),
            Some(TrayAction::SelectBreed("bingo".into()))
        );
        assert_eq!(
            menu_id_to_action(MI_CHAR_PIG),
            Some(TrayAction::SelectBreed("pig".into()))
        );
        assert_eq!(
            menu_id_to_action(MI_CHAR_BLACK),
            Some(TrayAction::SelectBreed("black".into()))
        );
        assert_eq!(
            menu_id_to_action(MI_CHAR_SIAMESE),
            Some(TrayAction::SelectBreed("siamese".into()))
        );
        assert_eq!(
            menu_id_to_action("mi-char-pack:custom-shiba_1"),
            Some(TrayAction::SelectBreed("custom-shiba_1".into()))
        );
        assert_eq!(menu_id_to_action("mi-char-pack:bingo"), None);
        assert_eq!(menu_id_to_action("mi-char-pack:Bad!Id"), None);
        assert_eq!(menu_id_to_action("mi-char-pack:"), None);

        assert!(is_breed_checked("siamese", "huangzongzi"));
        assert!(is_breed_checked("pig", "pig"));
        assert!(!is_breed_checked("bingo", "pig"));
    }

    #[test]
    fn tray_refresh_breeds_ignores_stale_pack_and_settings_revisions() {
        use crate::domain::pet_pack::{
            CapabilitiesSummary, DimensionsSummary, PetManifestSummary, PointSummary,
            StageAlignmentSummary,
        };
        use std::collections::BTreeMap;

        let make_summary = |id: &str| PetPackSummary {
            id: id.into(),
            name: id.into(),
            subtitle: None,
            renderer_kind: "procedural-cat".into(),
            builtin: false,
            avatar_data_url: None,
            manifest: PetManifestSummary {
                schema_version: 1,
                id: id.into(),
                name: id.into(),
                subtitle: None,
                author: None,
                version: None,
                renderer_kind: "procedural-cat".into(),
                avatar: None,
                assets: serde_json::json!({ "palette": "palette.json" }),
                stage_alignment: StageAlignmentSummary {
                    source_size: DimensionsSummary { w: 564.0, h: 480.0 },
                    ground_anchor: PointSummary { x: 230.0, y: 330.0 },
                    target_world_height: None,
                    asset_to_world: Some(1.0),
                    world_anchor: None,
                    render_margin: None,
                    provides_own_shadow: Some(false),
                    extra: BTreeMap::new(),
                },
                capabilities: CapabilitiesSummary {
                    paw_ik: None,
                    gaze_tracking: true,
                    mouth_mode: "none".into(),
                    lip_sync: false,
                    drag_physics: false,
                    click_reactions: false,
                    wireframe_debug: false,
                    walking_sprite: None,
                    states: vec!["idle".into()],
                    expressions: vec![],
                    motions: vec![],
                    extra: BTreeMap::new(),
                },
                interactions: serde_json::json!({ "hitZones": [] }),
                handover: serde_json::json!({ "style": "cat-duel" }),
                extra: BTreeMap::new(),
            },
        };

        let mut inner = TrayStateInner::default();
        let pig_settings = Settings {
            breed: "pig".into(),
            ..Settings::default()
        };
        inner.record_settings(&pig_settings, 5);

        // 较新的 packs_revision=3 到达
        assert!(inner.record_packs_refresh(
            &pig_settings,
            5,
            &[make_summary("custom-new")],
            3,
        ));
        assert_eq!(inner.packs_revision, 3);
        assert_eq!(inner.latest_packs.len(), 1);
        assert_eq!(inner.latest_packs[0].id, "custom-new");

        // 迟到的旧 packs_revision=2 必须被拒绝
        let stale_settings = Settings {
            breed: "bingo".into(),
            ..Settings::default()
        };
        assert!(!inner.record_packs_refresh(&stale_settings, 2, &[], 2));
        assert_eq!(inner.packs_revision, 3);
        assert_eq!(inner.latest_packs.len(), 1);
        assert_eq!(inner.latest_settings.breed, "pig");

        // 较新的 packs_revision=4 但携带较旧 settings_revision=2：保留最新 breed="pig"
        assert!(inner.record_packs_refresh(&stale_settings, 2, &[], 4));
        assert_eq!(inner.packs_revision, 4);
        assert!(inner.latest_packs.is_empty());
        assert_eq!(inner.latest_settings.breed, "pig");

        // rev=0 不会覆盖已建立的 settings_revision=5
        inner.record_settings(&stale_settings, 0);
        assert_eq!(inner.latest_settings.breed, "pig");
    }
}
