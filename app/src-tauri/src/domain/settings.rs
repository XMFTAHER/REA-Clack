//! 设置模型与合并校验 —— 字段与前端 src/types/protocol.ts 一一对应。

use serde::{Deserialize, Serialize};

pub(crate) const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub(crate) const SETTINGS_SCHEMA_VERSION: i32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    /// 持久化 schema 版本(迁移用);不在前端协议中暴露
    #[serde(rename = "schemaVersion")]
    pub schema_version: i32,
    pub keyboard_sound: bool,
    pub mouse_sound: bool,
    pub keyboard_tone: String, // "mx-clear" | "mx-blue"
    pub mouse_tone: String,    // "crisp" | "g502"
    pub keyboard_volume: i32,  // 0..=100
    pub mouse_volume: i32,     // 0..=100
    pub breed: String,         // 宠物角色 ID（内置或用户导入包，符合 is_valid_pet_id）
    pub handover_animation: bool,
    pub duel_voice: bool,
    pub scale: f64, // 0.65..=1.40
    pub show_key_labels: bool,
    pub show_key_bubbles: bool,
    pub privacy_mode: bool,
    pub paused: bool,
    pub click_through: bool,
    pub always_on_top: bool,
    pub reduced_motion: bool,
    pub animation_enabled: bool,
    pub idle_sleep_enabled: bool,
    pub input_sync_enabled: bool, // 全局输入同步授权,默认 false
}

/// 仅供 IPC 线路传输的带单调版本号设置载荷；磁盘 `settings.json` 仍保持纯净 `Settings` 结构。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VersionedSettings {
    #[serde(flatten)]
    pub settings: Settings,
    #[serde(default)]
    pub revision: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema_version: SETTINGS_SCHEMA_VERSION,
            keyboard_sound: false,
            mouse_sound: false,
            keyboard_tone: "mx-clear".into(),
            mouse_tone: "crisp".into(),
            keyboard_volume: 50,
            mouse_volume: 50,
            breed: "bingo".into(),
            handover_animation: true,
            duel_voice: true,
            scale: 1.0,
            show_key_labels: false,
            show_key_bubbles: true,
            privacy_mode: false,
            paused: false,
            click_through: false,
            always_on_top: true,
            reduced_motion: false,
            animation_enabled: true,
            idle_sleep_enabled: true,
            input_sync_enabled: false,
        }
    }
}

impl Settings {
    /// 用 JSON 补丁合并:未知字段忽略、类型不符逐字段回落现值、数值越界钳制。
    /// 返回新对象;`changed` 指示是否有字段实际变化。
    pub fn merged_with(&self, patch: &serde_json::Value) -> (Settings, bool) {
        merge_patch(self, patch)
    }

    /// 数值范围钳制与枚举回落
    pub fn sanitize(s: Settings) -> Settings {
        sanitize(s)
    }
}

/// 纯函数：逐字段校验并合并 JSON 补丁；无效类型/越界枚举保留现值而不覆写，有效数值按约定范围钳制。
pub(crate) fn merge_patch(current: &Settings, patch: &serde_json::Value) -> (Settings, bool) {
    let mut out = current.clone();
    let Some(pat) = patch.as_object() else {
        return (out, false);
    };
    let Ok(serde_json::Value::Object(mut cur)) = serde_json::to_value(current) else {
        return (out, false);
    };

    for (k, v) in pat {
        if !cur.contains_key(k) || k == "schemaVersion" {
            continue;
        }
        // 音量字段与前端一致：拒绝小数（如 50.5），但对超出 i32 的大整数（如 5000000000）按 i64/u64 钳制到 0..=100
        if k == "keyboardVolume" || k == "mouseVolume" {
            if let Some(n) = v.as_i64() {
                cur.insert(k.clone(), serde_json::json!(n.clamp(0, 100)));
            } else if let Some(u) = v.as_u64() {
                cur.insert(k.clone(), serde_json::json!(u.min(100)));
            }
            continue;
        }
        // IPC 补丁遇到非法枚举值时保留 current 原值，绝不回落默认值覆盖用户当前合法配置
        if k == "keyboardTone" {
            if let Some(s) = v.as_str() {
                if is_valid_keyboard_tone(s) {
                    cur.insert(k.clone(), serde_json::json!(s));
                }
            }
            continue;
        }
        if k == "mouseTone" {
            if let Some(s) = v.as_str() {
                if is_valid_mouse_tone(s) {
                    cur.insert(k.clone(), serde_json::json!(s));
                }
            }
            continue;
        }
        if k == "breed" {
            if let Some(s) = v.as_str() {
                if is_valid_breed(s) {
                    cur.insert(k.clone(), serde_json::json!(s));
                }
            }
            continue;
        }
        if k == "scale" {
            if let Some(n) = v.as_f64() {
                if n.is_finite() {
                    cur.insert(k.clone(), serde_json::json!(n.clamp(0.65, 1.40)));
                }
            }
            continue;
        }
        let mut probe = cur.clone();
        probe.insert(k.clone(), v.clone());
        if serde_json::from_value::<Settings>(serde_json::Value::Object(probe)).is_ok() {
            cur.insert(k.clone(), v.clone());
        }
    }

    let mut changed = false;
    if let Ok(parsed) = serde_json::from_value::<Settings>(serde_json::Value::Object(cur)) {
        let sanitized = sanitize(parsed);
        changed = sanitized != *current;
        out = sanitized;
    }
    (out, changed)
}

fn is_valid_keyboard_tone(s: &str) -> bool {
    matches!(s, "mx-clear" | "mx-blue")
}

fn is_valid_mouse_tone(s: &str) -> bool {
    matches!(s, "crisp" | "g502")
}

fn is_valid_breed(s: &str) -> bool {
    crate::domain::pet_pack::is_valid_pet_id(s)
}

/// 纯函数：磁盘加载损坏修复与数值范围钳制（非法枚举回落默认值）
pub(crate) fn sanitize(mut s: Settings) -> Settings {
    s.keyboard_volume = s.keyboard_volume.clamp(0, 100);
    s.mouse_volume = s.mouse_volume.clamp(0, 100);
    if !s.scale.is_finite() {
        s.scale = 1.0;
    }
    s.scale = s.scale.clamp(0.65, 1.40);
    if !is_valid_keyboard_tone(&s.keyboard_tone) {
        s.keyboard_tone = "mx-clear".into();
    }
    if !is_valid_mouse_tone(&s.mouse_tone) {
        s.mouse_tone = "crisp".into();
    }
    if !is_valid_breed(&s.breed) {
        s.breed = "bingo".into();
    }
    s.schema_version = SETTINGS_SCHEMA_VERSION;
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_matches_frontend_contract() {
        let s = Settings::default();
        assert!(!s.input_sync_enabled, "全局输入同步必须默认关闭");
        assert_eq!(s.scale, 1.0);
        assert!(s.always_on_top);
    }

    #[test]
    fn merge_clamps_and_drops_unknown() {
        let base = Settings::default();
        let patch = serde_json::json!({
            "scale": 9.9,           // 越界 → 钳制到 1.4
            "keyboardVolume": -5,   // 越界 → 钳制到 0
            "breed": "not!valid",   // 非法角色 ID 格式 → 保留原值 bingo
            "unknownField": 1,      // 未知 → 忽略
            "paused": true          // 合法
        });
        let (merged, changed) = base.merged_with(&patch);
        assert!(changed);
        assert!((merged.scale - 1.4).abs() < 1e-9);
        assert_eq!(merged.keyboard_volume, 0);
        assert_eq!(merged.breed, "bingo");
        assert!(merged.paused);

        let (pig_merged, pig_changed) = base.merged_with(&serde_json::json!({ "breed": "pig" }));
        assert!(pig_changed);
        assert_eq!(pig_merged.breed, "pig");

        let (custom_merged, custom_changed) =
            base.merged_with(&serde_json::json!({ "breed": "custom-shiba_1" }));
        assert!(custom_changed);
        assert_eq!(custom_merged.breed, "custom-shiba_1");
    }

    #[test]
    fn merge_bad_types_falls_back() {
        let base = Settings::default();
        let patch = serde_json::json!({ "scale": "big", "paused": "yes" });
        let (merged, changed) = base.merged_with(&patch);
        assert!(!changed);
        assert_eq!(merged.scale, 1.0);
        assert!(!merged.paused);
    }

    #[test]
    fn merge_bad_field_does_not_reject_valid_siblings() {
        let base = Settings::default();
        let patch = serde_json::json!({
            "paused": true,
            "keyboardVolume": 50.5,
            "breed": "black"
        });
        let (merged, changed) = base.merged_with(&patch);
        assert!(changed);
        assert!(merged.paused);
        assert_eq!(merged.breed, "black");
        assert_eq!(merged.keyboard_volume, 50);

        // 超出 i32 范围的合法大整数必须按 0..=100 钳制而非回落
        let huge = serde_json::json!({
            "keyboardVolume": 5_000_000_000_i64,
            "mouseVolume": -9_000_000_000_i64
        });
        let (clamped, clamped_changed) = base.merged_with(&huge);
        assert!(clamped_changed);
        assert_eq!(clamped.keyboard_volume, 100);
        assert_eq!(clamped.mouse_volume, 0);

        // 非法枚举在 merge_patch 中必须保留当前合法值而非回落默认 bingo
        let siamese_base = Settings {
            breed: "siamese".into(),
            keyboard_tone: "mx-blue".into(),
            mouse_tone: "g502".into(),
            ..Settings::default()
        };
        let invalid_enum_patch = serde_json::json!({
            "breed": "unknown_invalid_!",
            "keyboardTone": "bad-tone",
            "mouseTone": "bad-mouse",
            "paused": true
        });
        let (preserved, preserved_changed) = siamese_base.merged_with(&invalid_enum_patch);
        assert!(preserved_changed);
        assert_eq!(preserved.breed, "siamese");
        assert_eq!(preserved.keyboard_tone, "mx-blue");
        assert_eq!(preserved.mouse_tone, "g502");
        assert!(preserved.paused);

        let sanitized_valid = Settings::sanitize(Settings {
            breed: "custom-pack_2".into(),
            ..Settings::default()
        });
        assert_eq!(sanitized_valid.breed, "custom-pack_2");

        let sanitized_invalid = Settings::sanitize(Settings {
            breed: "Invalid/Breed".into(),
            ..Settings::default()
        });
        assert_eq!(sanitized_invalid.breed, "bingo");
    }
}
