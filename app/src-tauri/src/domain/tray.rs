//! 托盘图标状态模型、菜单语义动作与健康度状态映射纯规则。

use crate::domain::settings::Settings;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TrayIconState {
    Default,
    Thinking,
    Sleep,
    Alert,
    Busy,
    Running,
    Error,
    Update,
    Template,
}

impl TrayIconState {
    pub fn from_str_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "default" | "idle" => Some(Self::Default),
            "thinking" => Some(Self::Thinking),
            "sleep" | "paused" => Some(Self::Sleep),
            "alert" | "privacy" | "notice" => Some(Self::Alert),
            "busy" => Some(Self::Busy),
            "running" | "active" => Some(Self::Running),
            "error" => Some(Self::Error),
            "update" => Some(Self::Update),
            "template" | "mono" => Some(Self::Template),
            _ => None,
        }
    }

    pub fn is_template(self) -> bool {
        matches!(self, Self::Template)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TrayHealthPresentation {
    pub icon_state: TrayIconState,
    pub tooltip: &'static str,
}

/// 托盘菜单语义动作（隔离具体 Tauri 菜单 ID）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TrayAction {
    ToggleVisible,
    OpenSettings,
    SelectBreed(&'static str),
    TogglePause,
    TogglePrivacy,
    ToggleClickThrough,
    ToggleInputSync,
    ToggleMonoMode,
    ResetPosition,
    Quit,
}

/// 纯规则：根据当前设置与输入监听运行态计算托盘状态（不含单色模式覆盖）
pub(crate) fn tray_state_with_health(s: &Settings, listener_running: bool) -> TrayIconState {
    if s.paused {
        TrayIconState::Sleep
    } else if s.privacy_mode || (s.input_sync_enabled && !listener_running) {
        TrayIconState::Alert
    } else if s.input_sync_enabled {
        TrayIconState::Running
    } else {
        TrayIconState::Default
    }
}

/// 纯规则：结合单色模板开关计算最终托盘图标状态
pub(crate) fn tray_state_for_mode(
    s: &Settings,
    listener_running: bool,
    mono_template_mode: bool,
) -> TrayIconState {
    if mono_template_mode {
        TrayIconState::Template
    } else {
        tray_state_with_health(s, listener_running)
    }
}

/// 纯规则：计算托盘健康度悬停提示文案（按平台能力开关区分提示文案，不依赖 OS 判断）
pub(crate) fn tray_tooltip(
    enabled: bool,
    paused: bool,
    listener_running: bool,
    can_open_privacy_settings: bool,
) -> &'static str {
    if enabled && !paused && !listener_running {
        if can_open_privacy_settings {
            "REA Clack Pet — 输入监控未生效（打开设置重新授权）"
        } else {
            "REA Clack Pet — 输入钩子未生效（请检查权限或重启应用）"
        }
    } else {
        "REA Clack Pet"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_state_parses_names_and_maps_settings() {
        assert_eq!(
            TrayIconState::from_str_name("thinking"),
            Some(TrayIconState::Thinking)
        );
        assert_eq!(
            TrayIconState::from_str_name("template"),
            Some(TrayIconState::Template)
        );
        assert_eq!(TrayIconState::from_str_name("unknown"), None);

        let mut s = Settings::default();
        assert_eq!(tray_state_with_health(&s, true), TrayIconState::Default);
        s.input_sync_enabled = true;
        assert_eq!(tray_state_with_health(&s, true), TrayIconState::Running);
        assert_eq!(tray_state_with_health(&s, false), TrayIconState::Alert);
        s.privacy_mode = true;
        assert_eq!(tray_state_with_health(&s, true), TrayIconState::Alert);
        s.paused = true;
        assert_eq!(tray_state_with_health(&s, false), TrayIconState::Sleep);
    }
}
