//! 设置相关内聚能力原子。

use crate::domain::settings::Settings;

/// 合并并校验设置补丁，返回 `(新设置, 是否发生变更)`。
pub(crate) fn merge_and_validate_settings(
    current: &Settings,
    patch: &serde_json::Value,
) -> (Settings, bool) {
    current.merged_with(patch)
}

/// 根据语义键名构建布尔翻转补丁；未知键返回 `None`。
pub(crate) fn build_toggle_patch(current: &Settings, key: &str) -> Option<serde_json::Value> {
    let flipped = match key {
        "paused" => !current.paused,
        "privacyMode" => !current.privacy_mode,
        "clickThrough" => !current.click_through,
        "inputSyncEnabled" => !current.input_sync_enabled,
        _ => return None,
    };
    let mut patch = serde_json::Map::new();
    patch.insert(key.into(), serde_json::json!(flipped));
    Some(serde_json::Value::Object(patch))
}

/// 构建切换角色品种的设置补丁。
pub(crate) fn build_breed_patch(breed: &str) -> serde_json::Value {
    serde_json::json!({ "breed": breed })
}

/// 判断是否需要触发输入监控权限引导（纯业务跃迁判定：仅在从关闭变为开启时触发；平台能力由 Capability Discovery 决定）。
pub(crate) fn should_request_input_permission(prev: &Settings, next: &Settings) -> bool {
    next.input_sync_enabled && !prev.input_sync_enabled
}
