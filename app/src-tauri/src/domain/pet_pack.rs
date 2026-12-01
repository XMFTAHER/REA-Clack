//! 通用桌宠包（.reapet / reapet-bundle/v1）领域模型、路径安全校验与纯 Rust Base64 编解码。

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::domain::error::AppError;

pub(crate) const REAPET_BUNDLE_FORMAT: &str = "reapet-bundle/v1";
pub(crate) const PET_MANIFEST_SCHEMA_VERSION: u32 = 1;
pub(crate) const PET_MANIFEST_FILENAME: &str = "pet.manifest.json";
pub(crate) const MAX_PACK_FILES: usize = 64;
pub(crate) const MAX_PACK_FILE_BYTES: usize = 10 * 1024 * 1024;
pub(crate) const MAX_PACK_TOTAL_BYTES: usize = 25 * 1024 * 1024;

pub(crate) const BUILTIN_BREEDS: &[(&str, &str)] = &[
    ("bingo", "Bingo（冰狗）"),
    ("pig", "粉色小猪"),
    ("black", "黑猫"),
    ("siamese", "暹罗猫"),
];

/// 按 ECMA-262 `Number::toString` 规则格式化有限 `f64`，与 JS `JSON.stringify` 逐字节一致（含 `0.000001`、`1e-7`、`1e20`、`1e+21` 等）。
pub(crate) fn format_ecmascript_f64(val: f64) -> String {
    if !val.is_finite() {
        return "null".into();
    }
    if val == 0.0 {
        return "0".into();
    }

    let negative = val.is_sign_negative();
    let abs_val = val.abs();
    let raw = serde_json::to_string(&abs_val).unwrap_or_else(|_| abs_val.to_string());

    let (mantissa, exp_offset) = match raw.find(['e', 'E']) {
        Some(idx) => {
            let exp: i32 = raw[idx + 1..].parse().unwrap_or(0);
            (&raw[..idx], exp)
        }
        None => (raw.as_str(), 0),
    };

    let (int_part, frac_part) = match mantissa.find('.') {
        Some(dot) => (&mantissa[..dot], &mantissa[dot + 1..]),
        None => (mantissa, ""),
    };

    let combined = format!("{int_part}{frac_part}");
    let lead_zeros = combined.bytes().take_while(|&b| b == b'0').count();
    let trimmed = combined[lead_zeros..].trim_end_matches('0');
    if trimmed.is_empty() {
        return "0".into();
    }

    let k = trimmed.len() as i32;
    let n = (int_part.len() as i32) - (lead_zeros as i32) + exp_offset;

    let mut out = String::with_capacity(trimmed.len() + 12);
    if negative {
        out.push('-');
    }

    if k <= n && n <= 21 {
        out.push_str(trimmed);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        let split = n as usize;
        out.push_str(&trimmed[..split]);
        out.push('.');
        out.push_str(&trimmed[split..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(trimmed);
    } else {
        if let Some(first) = trimmed.chars().next() {
            out.push(first);
        }
        let rest = &trimmed[1..];
        if !rest.is_empty() {
            out.push('.');
            out.push_str(rest);
        }
        out.push('e');
        let exp = n - 1;
        if exp >= 0 {
            out.push('+');
        }
        out.push_str(&exp.to_string());
    }

    out
}

fn to_js_json_bytes(val: &serde_json::Value) -> Result<Vec<u8>, AppError> {
    let mut out = Vec::with_capacity(512);
    write_js_json(val, &mut out)?;
    Ok(out)
}

fn write_js_json(val: &serde_json::Value, out: &mut Vec<u8>) -> Result<(), AppError> {
    match val {
        serde_json::Value::Null => out.extend_from_slice(b"null"),
        serde_json::Value::Bool(true) => out.extend_from_slice(b"true"),
        serde_json::Value::Bool(false) => out.extend_from_slice(b"false"),
        serde_json::Value::Number(num) => {
            if let Some(i) = num.as_i64() {
                out.extend_from_slice(i.to_string().as_bytes());
            } else if let Some(u) = num.as_u64() {
                out.extend_from_slice(u.to_string().as_bytes());
            } else if let Some(f) = num.as_f64() {
                out.extend_from_slice(format_ecmascript_f64(f).as_bytes());
            } else {
                out.extend_from_slice(num.to_string().as_bytes());
            }
        }
        serde_json::Value::String(s) => {
            serde_json::to_writer(&mut *out, s)
                .map_err(|e| AppError::Validation(format!("序列化字符串失败: {e}")))?;
        }
        serde_json::Value::Array(arr) => {
            out.push(b'[');
            for (idx, item) in arr.iter().enumerate() {
                if idx > 0 {
                    out.push(b',');
                }
                write_js_json(item, out)?;
            }
            out.push(b']');
        }
        serde_json::Value::Object(map) => {
            out.push(b'{');
            for (idx, (k, v)) in map.iter().enumerate() {
                if idx > 0 {
                    out.push(b',');
                }
                serde_json::to_writer(&mut *out, k)
                    .map_err(|e| AppError::Validation(format!("序列化键名失败: {e}")))?;
                out.push(b':');
                write_js_json(v, out)?;
            }
            out.push(b'}');
        }
    }
    Ok(())
}

fn serialize_js_f64<S>(val: &f64, serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    if val.is_finite() && val.fract() == 0.0 && val.abs() < 1e21 {
        let int_val = if *val == 0.0 { 0i128 } else { *val as i128 };
        serializer.serialize_i128(int_val)
    } else {
        serializer.serialize_f64(*val)
    }
}

fn serialize_js_opt_f64<S>(val: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    match val {
        Some(v) => serialize_js_f64(v, serializer),
        None => serializer.serialize_none(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DimensionsSummary {
    #[serde(serialize_with = "serialize_js_f64")]
    pub w: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PointSummary {
    #[serde(serialize_with = "serialize_js_f64")]
    pub x: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StageAlignmentSummary {
    pub source_size: DimensionsSummary,
    pub ground_anchor: PointSummary,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_js_opt_f64"
    )]
    pub target_world_height: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_js_opt_f64"
    )]
    pub asset_to_world: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub world_anchor: Option<PointSummary>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_js_opt_f64"
    )]
    pub render_margin: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provides_own_shadow: Option<bool>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapabilitiesSummary {
    #[serde(rename = "pawIK", default, skip_serializing_if = "Option::is_none")]
    pub paw_ik: Option<serde_json::Value>,
    #[serde(default)]
    pub gaze_tracking: bool,
    pub mouth_mode: String,
    #[serde(default)]
    pub lip_sync: bool,
    #[serde(default)]
    pub drag_physics: bool,
    #[serde(default)]
    pub click_reactions: bool,
    #[serde(default)]
    pub wireframe_debug: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub walking_sprite: Option<bool>,
    #[serde(default)]
    pub states: Vec<String>,
    #[serde(default)]
    pub expressions: Vec<String>,
    #[serde(default)]
    pub motions: Vec<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PetManifestSummary {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub renderer_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    pub assets: serde_json::Value,
    pub stage_alignment: StageAlignmentSummary,
    pub capabilities: CapabilitiesSummary,
    pub interactions: serde_json::Value,
    pub handover: serde_json::Value,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PetPackSummary {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    pub renderer_kind: String,
    pub builtin: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_data_url: Option<String>,
    pub manifest: PetManifestSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReapetFileEntry {
    pub encoding: String,
    pub mime: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReapetBundleV1 {
    pub format: String,
    pub exported_at: String,
    pub manifest: PetManifestSummary,
    pub files: BTreeMap<String, ReapetFileEntry>,
}

#[derive(Debug, Clone)]
pub(crate) struct ValidatedReapetBundle {
    pub manifest: PetManifestSummary,
    /// 包含规范化 `pet.manifest.json` 在内的全部已校验文件（总文件数 <= 64，总解码体积 <= 25 MiB）。
    pub files: Vec<(String, Vec<u8>)>,
}

/// 校验宠物 ID：`^[a-z0-9][a-z0-9_-]{1,47}$`（2..=48 字符，小写字母/数字开头）。
pub(crate) fn is_valid_pet_id(id: &str) -> bool {
    let len = id.len();
    if !(2..=48).contains(&len) {
        return false;
    }
    let bytes = id.as_bytes();
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

/// 判断是否为内置角色 ID（同时兼容历史遗留 `"huangzongzi"`）。
pub(crate) fn is_builtin_pet_id(id: &str) -> bool {
    BUILTIN_BREEDS.iter().any(|(b, _)| *b == id) || id == "huangzongzi"
}

/// 校验包内相对路径：禁止空串、前导 `/` 或 `\`、`..`、`\`、`:`、NUL、`//`，仅允许 `[a-zA-Z0-9._/-]` 且须以字母或数字开头。
pub(crate) fn is_safe_relative_path(rel: &str) -> bool {
    if rel.is_empty() || rel.len() > 256 {
        return false;
    }
    if rel.starts_with('/') || rel.starts_with('\\') || rel.ends_with('/') {
        return false;
    }
    if rel.contains("..")
        || rel.contains('\\')
        || rel.contains(':')
        || rel.contains('\0')
        || rel.contains("//")
    {
        return false;
    }
    let bytes = rel.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'))
    {
        return false;
    }
    rel.split('/')
        .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

/// 纯 Rust 流式 Base64 解码器（RFC 4648，零中间 Vec 分配，并在解码前/中严格限制最大输出字节数）。
pub(crate) fn decode_base64(input: &str) -> Result<Vec<u8>, AppError> {
    decode_base64_bounded(input, MAX_PACK_FILE_BYTES)
}

pub(crate) fn decode_base64_bounded(input: &str, max_decoded_bytes: usize) -> Result<Vec<u8>, AppError> {
    // O(1) 原始输入上限保护（允许最多 2x 空白/换行开销），防止恶意超大字符串在扫描阶段耗尽内存
    let max_raw_len = max_decoded_bytes.saturating_mul(2).saturating_add(64);
    if input.len() > max_raw_len {
        return Err(AppError::Validation(
            "Base64 编码输入长度超出允许上限".into(),
        ));
    }

    let non_ws_len = input.bytes().filter(|b| !b.is_ascii_whitespace()).count();
    if non_ws_len == 0 {
        return Ok(Vec::new());
    }
    if non_ws_len % 4 != 0 {
        return Err(AppError::Validation(
            "Base64 内容长度必须为 4 的倍数".into(),
        ));
    }
    let estimated_max_out = (non_ws_len / 4).saturating_mul(3);
    if estimated_max_out > max_decoded_bytes.saturating_add(3) {
        return Err(AppError::Validation(
            "Base64 解码体积超出单文件上限".into(),
        ));
    }

    let mut out = Vec::with_capacity(estimated_max_out.min(max_decoded_bytes));
    let total_chunks = non_ws_len / 4;
    let mut chunk = [0u8; 4];
    let mut chunk_pos = 0usize;
    let mut chunk_idx = 0usize;

    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        chunk[chunk_pos] = b;
        chunk_pos += 1;
        if chunk_pos < 4 {
            continue;
        }
        chunk_pos = 0;

        let is_last = chunk_idx + 1 == total_chunks;
        chunk_idx += 1;

        let pad_count = chunk.iter().filter(|&&c| c == b'=').count();
        if pad_count > 0 && !is_last {
            return Err(AppError::Validation(
                "Base64 填充符 '=' 仅允许出现在末尾".into(),
            ));
        }
        if pad_count > 2 {
            return Err(AppError::Validation("Base64 末尾填充符过多".into()));
        }
        if pad_count == 1 && chunk[3] != b'=' {
            return Err(AppError::Validation("Base64 填充位置不合法".into()));
        }
        if pad_count == 2 && (chunk[2] != b'=' || chunk[3] != b'=') {
            return Err(AppError::Validation("Base64 填充位置不合法".into()));
        }

        let v0 = decode_b64_char(chunk[0])?;
        let v1 = decode_b64_char(chunk[1])?;
        let v2 = if chunk[2] == b'=' {
            0
        } else {
            decode_b64_char(chunk[2])?
        };
        let v3 = if chunk[3] == b'=' {
            0
        } else {
            decode_b64_char(chunk[3])?
        };

        let append_len = if chunk[2] == b'=' {
            1
        } else if chunk[3] == b'=' {
            2
        } else {
            3
        };
        if out.len().saturating_add(append_len) > max_decoded_bytes {
            return Err(AppError::Validation(
                "Base64 解码体积超出单文件上限".into(),
            ));
        }

        out.push((v0 << 2) | (v1 >> 4));
        if chunk[2] != b'=' {
            out.push((v1 << 4) | (v2 >> 2));
        }
        if chunk[3] != b'=' {
            out.push((v2 << 6) | v3);
        }
    }

    Ok(out)
}

fn decode_b64_char(b: u8) -> Result<u8, AppError> {
    match b {
        b'A'..=b'Z' => Ok(b - b'A'),
        b'a'..=b'z' => Ok(b - b'a' + 26),
        b'0'..=b'9' => Ok(b - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(AppError::Validation(format!(
            "Base64 包含非法字符: '{}'",
            b as char
        ))),
    }
}

/// 纯 Rust 标准 Base64 编码器（RFC 4648）。
pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// 严格校验导入的 `.reapet` 包（含清单必填项、JSON 资源结构、路径安全及含 `pet.manifest.json` 在内的 64 文件 / 25 MiB 配额）。
pub(crate) fn validate_reapet_bundle(
    bundle: &ReapetBundleV1,
) -> Result<ValidatedReapetBundle, AppError> {
    if bundle.format != REAPET_BUNDLE_FORMAT {
        return Err(AppError::Validation(format!(
            "不支持的宠物包格式: {}（期望 {REAPET_BUNDLE_FORMAT}）",
            bundle.format
        )));
    }
    let manifest = &bundle.manifest;
    if manifest.schema_version != PET_MANIFEST_SCHEMA_VERSION {
        return Err(AppError::Validation(format!(
            "不支持的清单版本 schemaVersion={}（期望 {PET_MANIFEST_SCHEMA_VERSION}）",
            manifest.schema_version
        )));
    }
    if !is_valid_pet_id(&manifest.id) {
        return Err(AppError::Validation(format!(
            "非法角色 ID \"{}\"：须为 2-48 位小写字母/数字/连字符/下划线，且以字母或数字开头",
            manifest.id
        )));
    }
    if is_builtin_pet_id(&manifest.id) {
        return Err(AppError::Validation(format!(
            "内置角色 ID \"{}\" 受保护，不能覆盖导入；请改用自定义 ID",
            manifest.id
        )));
    }
    if manifest.name.trim().is_empty() {
        return Err(AppError::Validation("角色名称 manifest.name 不能为空".into()));
    }
    if manifest.renderer_kind != "mesh-rig" && manifest.renderer_kind != "procedural-cat" {
        return Err(AppError::Validation(format!(
            "不支持的 rendererKind=\"{}\"（仅支持 mesh-rig 或 procedural-cat）",
            manifest.renderer_kind
        )));
    }
    validate_stage_alignment(&manifest.stage_alignment)?;
    validate_manifest_interactions_and_handover(manifest)?;

    // 计算最终落盘文件总数（含自动生成的规范化 pet.manifest.json），与 read_bundle 一致按 <= 64 校验
    let non_manifest_count = bundle
        .files
        .keys()
        .filter(|k| k.as_str() != PET_MANIFEST_FILENAME)
        .count();
    let total_disk_files = non_manifest_count + 1;
    if total_disk_files > MAX_PACK_FILES {
        return Err(AppError::Validation(format!(
            "宠物包文件总数（含 {PET_MANIFEST_FILENAME}）超出上限（{total_disk_files} > {MAX_PACK_FILES}）"
        )));
    }

    let raw_manifest_bytes = serde_json::to_vec(manifest)
        .map_err(|e| AppError::Validation(format!("序列化清单失败: {e}")))?;
    let manifest_val: serde_json::Value = serde_json::from_slice(&raw_manifest_bytes)
        .map_err(|e| AppError::Validation(format!("解析规范化清单失败: {e}")))?;
    let manifest_bytes = to_js_json_bytes(&manifest_val)?;
    if manifest_bytes.len() > MAX_PACK_FILE_BYTES {
        return Err(AppError::Validation(format!(
            "清单 {PET_MANIFEST_FILENAME} 超出单文件 10 MiB 上限"
        )));
    }

    let mut decoded_files: Vec<(String, Vec<u8>)> = Vec::with_capacity(total_disk_files);
    let mut seen_paths = HashSet::with_capacity(bundle.files.len() + 1);
    let mut seen_lower_paths = HashSet::with_capacity(bundle.files.len() + 1);
    let mut non_manifest_bytes: usize = 0;
    let mut explicit_manifest_bytes: usize = 0;

    for (rel_path, entry) in &bundle.files {
        if !is_safe_relative_path(rel_path) {
            return Err(AppError::Validation(format!(
                "不安全的包内相对路径: \"{rel_path}\""
            )));
        }
        if !seen_paths.insert(rel_path.as_str()) {
            return Err(AppError::Validation(format!(
                "重复的包内文件路径: \"{rel_path}\""
            )));
        }
        let lower = rel_path.to_ascii_lowercase();
        if !seen_lower_paths.insert(lower.clone()) {
            return Err(AppError::Validation(format!(
                "包内存在大小写冲突路径: \"{rel_path}\""
            )));
        }
        if rel_path != PET_MANIFEST_FILENAME && lower == PET_MANIFEST_FILENAME {
            return Err(AppError::Validation(format!(
                "包内路径与 {PET_MANIFEST_FILENAME} 大小写冲突: \"{rel_path}\""
            )));
        }

        let bytes = match entry.encoding.as_str() {
            "utf8" => {
                if entry.content.len() > MAX_PACK_FILE_BYTES {
                    return Err(AppError::Validation(format!(
                        "文件 \"{rel_path}\" 超出单文件 10 MiB 上限"
                    )));
                }
                entry.content.as_bytes().to_vec()
            }
            "base64" => decode_base64(&entry.content).map_err(|e| {
                AppError::Validation(format!("文件 \"{rel_path}\" 解码失败: {e}"))
            })?,
            other => {
                return Err(AppError::Validation(format!(
                    "文件 \"{rel_path}\" 使用了不支持的编码 \"{other}\""
                )));
            }
        };

        if rel_path == PET_MANIFEST_FILENAME {
            explicit_manifest_bytes = bytes.len();
        } else {
            non_manifest_bytes = non_manifest_bytes.saturating_add(bytes.len());
            decoded_files.push((rel_path.clone(), bytes));
        }

        let accounted_manifest = manifest_bytes.len().max(explicit_manifest_bytes);
        if non_manifest_bytes.saturating_add(accounted_manifest) > MAX_PACK_TOTAL_BYTES {
            return Err(AppError::Validation(
                "宠物包解码总大小（含 pet.manifest.json）超出 25 MiB 上限".into(),
            ));
        }
    }

    if non_manifest_bytes.saturating_add(manifest_bytes.len()) > MAX_PACK_TOTAL_BYTES {
        return Err(AppError::Validation(
            "宠物包解码总大小（含 pet.manifest.json）超出 25 MiB 上限".into(),
        ));
    }

    let file_map: HashMap<&str, &[u8]> = decoded_files
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    validate_manifest_asset_refs_and_json(manifest, &file_map)?;

    decoded_files.push((PET_MANIFEST_FILENAME.into(), manifest_bytes));

    Ok(ValidatedReapetBundle {
        manifest: manifest.clone(),
        files: decoded_files,
    })
}

fn validate_stage_alignment(sa: &StageAlignmentSummary) -> Result<(), AppError> {
    let valid_dim = |v: f64| v.is_finite() && v > 0.0 && v <= 16384.0;
    if !valid_dim(sa.source_size.w) || !valid_dim(sa.source_size.h) {
        return Err(AppError::Validation(
            "manifest.stageAlignment.sourceSize 宽高必须为 (0, 16384] 内的有限数字".into(),
        ));
    }
    let valid_anchor = |v: f64| v.is_finite() && (-100_000.0..=100_000.0).contains(&v);
    if !valid_anchor(sa.ground_anchor.x) || !valid_anchor(sa.ground_anchor.y) {
        return Err(AppError::Validation(
            "manifest.stageAlignment.groundAnchor 坐标必须在 [-100000, 100000] 内".into(),
        ));
    }
    if let Some(wa) = &sa.world_anchor {
        if !valid_anchor(wa.x) || !valid_anchor(wa.y) {
            return Err(AppError::Validation(
                "manifest.stageAlignment.worldAnchor 坐标必须在 [-100000, 100000] 内".into(),
            ));
        }
    }
    if let Some(h) = sa.target_world_height {
        if !(h.is_finite() && h > 0.0 && h <= 10_000.0) {
            return Err(AppError::Validation(
                "manifest.stageAlignment.targetWorldHeight 必须在 (0, 10000] 内".into(),
            ));
        }
    }
    if let Some(s) = sa.asset_to_world {
        if !(s.is_finite() && s > 0.0 && s <= 100.0) {
            return Err(AppError::Validation(
                "manifest.stageAlignment.assetToWorld 必须在 (0, 100] 内".into(),
            ));
        }
    }
    if let Some(m) = sa.render_margin {
        if !(m.is_finite() && (0.0..=4096.0).contains(&m)) {
            return Err(AppError::Validation(
                "manifest.stageAlignment.renderMargin 必须在 [0, 4096] 内".into(),
            ));
        }
    }
    Ok(())
}

fn validate_manifest_interactions_and_handover(
    manifest: &PetManifestSummary,
) -> Result<(), AppError> {
    let interactions = manifest
        .interactions
        .as_object()
        .ok_or_else(|| AppError::Validation("manifest.interactions 必须为 JSON 对象".into()))?;
    if !interactions
        .get("hitZones")
        .is_some_and(|v| v.is_array())
    {
        return Err(AppError::Validation(
            "manifest.interactions.hitZones 必须为数组".into(),
        ));
    }

    let handover = manifest
        .handover
        .as_object()
        .ok_or_else(|| AppError::Validation("manifest.handover 必须为 JSON 对象".into()))?;
    let style = handover
        .get("style")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::Validation("manifest.handover.style 缺失或非字符串".into()))?;
    if !matches!(style, "cat-duel" | "push-squish" | "hop-slide") {
        return Err(AppError::Validation(format!(
            "不支持的 manifest.handover.style=\"{style}\""
        )));
    }
    Ok(())
}

fn validate_manifest_asset_refs_and_json(
    manifest: &PetManifestSummary,
    files: &HashMap<&str, &[u8]>,
) -> Result<(), AppError> {
    let assets_obj = manifest
        .assets
        .as_object()
        .ok_or_else(|| AppError::Validation("manifest.assets 必须为 JSON 对象".into()))?;

    let require_asset_bytes = |key: &str| -> Result<(&str, &[u8]), AppError> {
        let rel = assets_obj
            .get(key)
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation(format!("manifest.assets.{key} 缺失或非字符串")))?;
        if !is_safe_relative_path(rel) {
            return Err(AppError::Validation(format!(
                "manifest.assets.{key} 路径不安全: \"{rel}\""
            )));
        }
        let bytes = files.get(rel).copied().ok_or_else(|| {
            AppError::Validation(format!("缺少必需资源文件 \"{rel}\"（manifest.assets.{key}）"))
        })?;
        Ok((rel, bytes))
    };

    if manifest.renderer_kind == "mesh-rig" {
        let (rig_rel, rig_bytes) = require_asset_bytes("rig")?;
        let (atlas_rel, atlas_bytes) = require_asset_bytes("atlas")?;
        let _ = require_asset_bytes("atlasImage")?;
        let (anim_rel, anim_bytes) = require_asset_bytes("animations")?;

        let rig_json = parse_json_object(rig_rel, rig_bytes)?;
        let bones = rig_json
            .get("bones")
            .and_then(|v| v.as_array())
            .ok_or_else(|| AppError::Validation(format!("{rig_rel} 必须包含 bones 数组")))?;
        for (idx, bone) in bones.iter().enumerate() {
            let obj = bone.as_object().ok_or_else(|| {
                AppError::Validation(format!("{rig_rel}.bones[{idx}] 必须为对象"))
            })?;
            let valid_name = obj
                .get("name")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());
            let valid_x = obj
                .get("x")
                .and_then(|v| v.as_f64())
                .is_some_and(f64::is_finite);
            let valid_y = obj
                .get("y")
                .and_then(|v| v.as_f64())
                .is_some_and(f64::is_finite);
            if !valid_name || !valid_x || !valid_y {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.bones[{idx}] 缺少有效 name 或有限坐标 x/y"
                )));
            }
        }

        let slots = rig_json
            .get("slots")
            .and_then(|v| v.as_array())
            .ok_or_else(|| AppError::Validation(format!("{rig_rel} 必须包含 slots 数组")))?;
        for (idx, slot) in slots.iter().enumerate() {
            let obj = slot.as_object().ok_or_else(|| {
                AppError::Validation(format!("{rig_rel}.slots[{idx}] 必须为对象"))
            })?;
            for key in ["name", "frame", "bone"] {
                let valid = obj
                    .get(key)
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
                if !valid {
                    return Err(AppError::Validation(format!(
                        "{rig_rel}.slots[{idx}].{key} 必须为非空字符串"
                    )));
                }
            }
            let mesh = obj
                .get("mesh")
                .and_then(|v| v.as_object())
                .ok_or_else(|| {
                    AppError::Validation(format!("{rig_rel}.slots[{idx}].mesh 必须为对象"))
                })?;
            let get_finite_num_array = |arr_key: &str| -> Result<Vec<f64>, AppError> {
                let arr = mesh
                    .get(arr_key)
                    .and_then(|v| v.as_array())
                    .ok_or_else(|| {
                        AppError::Validation(format!(
                            "{rig_rel}.slots[{idx}].mesh.{arr_key} 必须为数组"
                        ))
                    })?;
                let mut nums = Vec::with_capacity(arr.len());
                for n in arr {
                    let v = n.as_f64().filter(|f| f.is_finite()).ok_or_else(|| {
                        AppError::Validation(format!(
                            "{rig_rel}.slots[{idx}].mesh.{arr_key} 元素必须为有限数字"
                        ))
                    })?;
                    nums.push(v);
                }
                Ok(nums)
            };

            let vertices = get_finite_num_array("vertices")?;
            let uvs = get_finite_num_array("uvs")?;
            let normalized = get_finite_num_array("normalized")?;
            let indices = get_finite_num_array("indices")?;

            if vertices.len() < 6 || vertices.len() % 2 != 0 {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.slots[{idx}].mesh.vertices 长度必须为 >= 6 的偶数"
                )));
            }
            if uvs.len() != vertices.len() {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.slots[{idx}].mesh.uvs 长度必须等于 vertices 长度"
                )));
            }
            if normalized.len() != vertices.len()
                || normalized.iter().any(|&v| !(0.0..=1.0).contains(&v))
            {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.slots[{idx}].mesh.normalized 长度必须等于 vertices 且值须在 [0, 1] 内"
                )));
            }
            let vertex_count = vertices.len() / 2;
            if indices.len() < 3
                || indices
                    .iter()
                    .any(|&v| v < 0.0 || v.fract() != 0.0 || (v as usize) >= vertex_count)
            {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.slots[{idx}].mesh.indices 长度须 >= 3 且为有效顶点索引"
                )));
            }
            let weights = mesh
                .get("weights")
                .and_then(|v| v.as_array())
                .ok_or_else(|| {
                    AppError::Validation(format!("{rig_rel}.slots[{idx}].mesh.weights 必须为数组"))
                })?;
            for (v_idx, vertex_weights) in weights.iter().enumerate() {
                let pairs = vertex_weights.as_array().ok_or_else(|| {
                    AppError::Validation(format!(
                        "{rig_rel}.slots[{idx}].mesh.weights[{v_idx}] 必须为权重对数组"
                    ))
                })?;
                for (p_idx, pair) in pairs.iter().enumerate() {
                    let pair_arr = pair.as_array().ok_or_else(|| {
                        AppError::Validation(format!(
                            "{rig_rel}.slots[{idx}].mesh.weights[{v_idx}][{p_idx}] 必须为 [bone, weight] 数组"
                        ))
                    })?;
                    let valid_bone = pair_arr
                        .first()
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| !s.trim().is_empty());
                    let valid_weight = pair_arr.len() == 2
                        && pair_arr
                            .get(1)
                            .and_then(|v| v.as_f64())
                            .is_some_and(f64::is_finite);
                    if !valid_bone || !valid_weight {
                        return Err(AppError::Validation(format!(
                            "{rig_rel}.slots[{idx}].mesh.weights[{v_idx}][{p_idx}] 必须为 [非空骨骼名, 有限数字]"
                        )));
                    }
                }
            }
        }
        validate_rig_extensions(rig_rel, &rig_json)?;

        let atlas_json = parse_json_object(atlas_rel, atlas_bytes)?;
        let frames = atlas_json
            .get("frames")
            .and_then(|v| v.as_object())
            .ok_or_else(|| AppError::Validation(format!("{atlas_rel} 必须包含 frames 对象")))?;
        for (frame_key, frame_val) in frames {
            if !frame_val.is_object() {
                return Err(AppError::Validation(format!(
                    "{atlas_rel}.frames[\"{frame_key}\"] 必须为对象"
                )));
            }
        }

        let anim_json = parse_json_object(anim_rel, anim_bytes)?;
        validate_animations_json(anim_rel, &anim_json)?;

        if let Some(meta_val) = assets_obj.get("walkingMeta") {
            if !meta_val.is_null() {
                let rel = meta_val.as_str().ok_or_else(|| {
                    AppError::Validation("manifest.assets.walkingMeta 必须为字符串".into())
                })?;
                if !is_safe_relative_path(rel) {
                    return Err(AppError::Validation(format!(
                        "manifest.assets.walkingMeta 路径不安全: \"{rel}\""
                    )));
                }
                let bytes = files.get(rel).copied().ok_or_else(|| {
                    AppError::Validation(format!("缺少 walkingMeta 资源文件: \"{rel}\""))
                })?;
                let walk_json = parse_json_object(rel, bytes)?;
                let walk_frames = walk_json
                    .get("frames")
                    .and_then(|v| v.as_array())
                    .ok_or_else(|| {
                        AppError::Validation(format!("{rel} 必须包含 frames 数组"))
                    })?;
                if !walk_frames.iter().all(|f| f.is_string()) {
                    return Err(AppError::Validation(format!(
                        "{rel}.frames 元素必须为字符串"
                    )));
                }
            }
        }

        if let Some(frames_val) = assets_obj.get("walkingFrames") {
            if !frames_val.is_null() {
                let arr = frames_val.as_array().ok_or_else(|| {
                    AppError::Validation("manifest.assets.walkingFrames 必须为字符串数组".into())
                })?;
                for item in arr {
                    let rel = item.as_str().ok_or_else(|| {
                        AppError::Validation("manifest.assets.walkingFrames 元素必须为字符串".into())
                    })?;
                    if !is_safe_relative_path(rel) || !files.contains_key(rel) {
                        return Err(AppError::Validation(format!(
                            "缺少或非法 walkingFrames 资源文件: \"{rel}\""
                        )));
                    }
                }
            }
        }
    } else if manifest.renderer_kind == "procedural-cat" {
        let (palette_rel, palette_bytes) = require_asset_bytes("palette")?;
        let palette_json = parse_json_object(palette_rel, palette_bytes)?;
        for color_key in ["fur", "edge", "iris", "whisker"] {
            let valid = palette_json
                .get(color_key)
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());
            if !valid {
                return Err(AppError::Validation(format!(
                    "{palette_rel} 缺少或非法颜色字段 \"{color_key}\""
                )));
            }
        }

        if let Some(voice_val) = assets_obj.get("duelVoice") {
            if let Some(rel) = voice_val.as_str() {
                if !rel.is_empty() && !rel.starts_with("/assets/") {
                    if !is_safe_relative_path(rel) || !files.contains_key(rel) {
                        return Err(AppError::Validation(format!(
                            "缺少或非法 duelVoice 资源文件: \"{rel}\""
                        )));
                    }
                }
            }
        }
    }

    if let Some(avatar) = manifest.avatar.as_deref() {
        if !avatar.is_empty() {
            if !is_safe_relative_path(avatar) {
                return Err(AppError::Validation(format!(
                    "manifest.avatar 路径不安全: \"{avatar}\""
                )));
            }
            if !files.contains_key(avatar) {
                return Err(AppError::Validation(format!(
                    "缺少 manifest.avatar 指定文件: \"{avatar}\""
                )));
            }
        }
    }

    Ok(())
}

fn validate_rig_extensions(
    rig_rel: &str,
    rig_json: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), AppError> {
    if let Some(signal_map_val) = rig_json.get("signalMap") {
        let arr = signal_map_val.as_array().ok_or_else(|| {
            AppError::Validation(format!("{rig_rel}.signalMap 必须为数组"))
        })?;
        for (idx, item) in arr.iter().enumerate() {
            let obj = item.as_object().ok_or_else(|| {
                AppError::Validation(format!("{rig_rel}.signalMap[{idx}] 必须为对象"))
            })?;
            let valid_signal = obj
                .get("signal")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());
            let valid_param = obj
                .get("param")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());
            let valid_scale = obj
                .get("scale")
                .and_then(|v| v.as_f64())
                .is_some_and(f64::is_finite);
            if !valid_signal || !valid_param || !valid_scale {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.signalMap[{idx}] 必须包含非空 signal、param 与有限数字 scale"
                )));
            }
        }
    }

    if let Some(bone_bindings_val) = rig_json.get("boneBindings") {
        let map = bone_bindings_val.as_object().ok_or_else(|| {
            AppError::Validation(format!("{rig_rel}.boneBindings 必须为对象"))
        })?;
        for (bone_key, list_val) in map {
            let arr = list_val.as_array().ok_or_else(|| {
                AppError::Validation(format!("{rig_rel}.boneBindings[\"{bone_key}\"] 必须为数组"))
            })?;
            for (idx, item) in arr.iter().enumerate() {
                let obj = item.as_object().ok_or_else(|| {
                    AppError::Validation(format!(
                        "{rig_rel}.boneBindings[\"{bone_key}\"][{idx}] 必须为对象"
                    ))
                })?;
                let valid_param = obj
                    .get("param")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
                let valid_axis = obj
                    .get("axis")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
                let valid_scale = obj
                    .get("scale")
                    .and_then(|v| v.as_f64())
                    .is_some_and(f64::is_finite);
                if !valid_param || !valid_axis || !valid_scale {
                    return Err(AppError::Validation(format!(
                        "{rig_rel}.boneBindings[\"{bone_key}\"][{idx}] 必须包含非空 param、axis 与有限数字 scale"
                    )));
                }
            }
        }
    }

    if let Some(chains_val) = rig_json.get("physicsChains") {
        let arr = chains_val.as_array().ok_or_else(|| {
            AppError::Validation(format!("{rig_rel}.physicsChains 必须为数组"))
        })?;
        for (idx, item) in arr.iter().enumerate() {
            let obj = item.as_object().ok_or_else(|| {
                AppError::Validation(format!("{rig_rel}.physicsChains[{idx}] 必须为对象"))
            })?;
            let valid_id = obj
                .get("id")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());
            let valid_param = obj
                .get("param")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.trim().is_empty());
            let valid_nums = ["omega", "zeta", "clampAmp"].iter().all(|k| {
                obj.get(*k)
                    .and_then(|v| v.as_f64())
                    .is_some_and(f64::is_finite)
            });
            let inputs = obj
                .get("inputs")
                .and_then(|v| v.as_array())
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "{rig_rel}.physicsChains[{idx}].inputs 必须为数组"
                    ))
                })?;
            if !valid_id || !valid_param || !valid_nums || !inputs.iter().all(|i| i.is_object()) {
                return Err(AppError::Validation(format!(
                    "{rig_rel}.physicsChains[{idx}] 缺少有效 id、param、omega/zeta/clampAmp 或非对象 inputs"
                )));
            }
        }
    }

    Ok(())
}

fn validate_animations_json(
    anim_rel: &str,
    anim_json: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), AppError> {
    let states = anim_json
        .get("states")
        .and_then(|v| v.as_object())
        .ok_or_else(|| AppError::Validation(format!("{anim_rel} 必须包含 states 对象")))?;
    for (state_key, state_val) in states {
        let state_obj = state_val.as_object().ok_or_else(|| {
            AppError::Validation(format!("{anim_rel}.states[\"{state_key}\"] 必须为对象"))
        })?;
        if let Some(base_val) = state_obj.get("base") {
            let base_obj = base_val.as_object().ok_or_else(|| {
                AppError::Validation(format!(
                    "{anim_rel}.states[\"{state_key}\"].base 必须为对象"
                ))
            })?;
            for (param_key, val) in base_obj {
                if !val.as_f64().is_some_and(f64::is_finite) {
                    return Err(AppError::Validation(format!(
                        "{anim_rel}.states[\"{state_key}\"].base[\"{param_key}\"] 必须为有限数字"
                    )));
                }
            }
        }
        let tracks_obj = state_obj
            .get("tracks")
            .and_then(|v| v.as_object())
            .ok_or_else(|| {
                AppError::Validation(format!(
                    "{anim_rel}.states[\"{state_key}\"].tracks 必须为对象"
                ))
            })?;
        for (track_key, track_val) in tracks_obj {
            let keyframes = track_val.as_array().ok_or_else(|| {
                AppError::Validation(format!(
                    "{anim_rel}.states[\"{state_key}\"].tracks[\"{track_key}\"] 必须为数组"
                ))
            })?;
            for (kf_idx, kf) in keyframes.iter().enumerate() {
                let kf_obj = kf.as_object().ok_or_else(|| {
                    AppError::Validation(format!(
                        "{anim_rel}.states[\"{state_key}\"].tracks[\"{track_key}\"][{kf_idx}] 必须为对象"
                    ))
                })?;
                let valid_t = kf_obj
                    .get("t")
                    .and_then(|v| v.as_f64())
                    .is_some_and(f64::is_finite);
                let valid_v = kf_obj
                    .get("v")
                    .and_then(|v| v.as_f64())
                    .is_some_and(f64::is_finite);
                if !valid_t || !valid_v {
                    return Err(AppError::Validation(format!(
                        "{anim_rel}.states[\"{state_key}\"].tracks[\"{track_key}\"][{kf_idx}] 缺少有限数字 t 或 v"
                    )));
                }
            }
        }
    }

    let parameters = anim_json
        .get("parameters")
        .and_then(|v| v.as_object())
        .ok_or_else(|| AppError::Validation(format!("{anim_rel} 必须包含 parameters 对象")))?;
    for (param_key, param_val) in parameters {
        if !param_val.is_object() {
            return Err(AppError::Validation(format!(
                "{anim_rel}.parameters[\"{param_key}\"] 必须为对象"
            )));
        }
    }

    if let Some(expressions_val) = anim_json.get("expressions") {
        if !expressions_val.is_null() {
            let expressions_obj = expressions_val.as_object().ok_or_else(|| {
                AppError::Validation(format!("{anim_rel}.expressions 必须为对象"))
            })?;
            for (expr_key, expr_val) in expressions_obj {
                let expr_obj = expr_val.as_object().ok_or_else(|| {
                    AppError::Validation(format!(
                        "{anim_rel}.expressions[\"{expr_key}\"] 必须为对象"
                    ))
                })?;
                for (param_key, val) in expr_obj {
                    let valid = if let Some(num) = val.as_f64() {
                        num.is_finite()
                    } else if let Some(obj) = val.as_object() {
                        let valid_val = obj
                            .get("value")
                            .and_then(|v| v.as_f64())
                            .is_some_and(f64::is_finite);
                        let valid_blend = obj.get("blend").is_none_or(|b| {
                            b.as_str()
                                .is_some_and(|s| matches!(s, "overwrite" | "add" | "multiply"))
                        });
                        valid_val && valid_blend
                    } else {
                        false
                    };
                    if !valid {
                        return Err(AppError::Validation(format!(
                            "{anim_rel}.expressions[\"{expr_key}\"][\"{param_key}\"] 必须为有限数字或有效的 {{ value, blend }} 对象"
                        )));
                    }
                }
            }
        }
    }

    Ok(())
}

fn parse_json_object<'a>(
    rel_path: &str,
    bytes: &[u8],
) -> Result<serde_json::Map<String, serde_json::Value>, AppError> {
    let val: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| {
        AppError::Validation(format!("解析资源 JSON \"{rel_path}\" 失败: {e}"))
    })?;
    val.as_object().cloned().ok_or_else(|| {
        AppError::Validation(format!("资源 JSON \"{rel_path}\" 顶层必须为对象"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manifest(id: &str, renderer_kind: &str) -> PetManifestSummary {
        let assets = if renderer_kind == "mesh-rig" {
            serde_json::json!({
                "rig": "rig.json",
                "atlas": "atlas.json",
                "atlasImage": "atlas.png",
                "animations": "animations.json"
            })
        } else {
            serde_json::json!({
                "palette": "palette.json"
            })
        };
        PetManifestSummary {
            schema_version: 1,
            id: id.into(),
            name: "测试桌宠".into(),
            subtitle: Some("测试副标题".into()),
            author: None,
            version: Some("1.0.0".into()),
            renderer_kind: renderer_kind.into(),
            avatar: Some("avatar.svg".into()),
            assets,
            stage_alignment: StageAlignmentSummary {
                source_size: DimensionsSummary { w: 1024.0, h: 1024.0 },
                ground_anchor: PointSummary { x: 512.0, y: 880.0 },
                target_world_height: Some(270.0),
                asset_to_world: None,
                world_anchor: Some(PointSummary { x: 230.0, y: 335.0 }),
                render_margin: Some(320.0),
                provides_own_shadow: Some(false),
                extra: BTreeMap::new(),
            },
            capabilities: CapabilitiesSummary {
                paw_ik: None,
                gaze_tracking: true,
                mouth_mode: "continuous".into(),
                lip_sync: true,
                drag_physics: true,
                click_reactions: true,
                wireframe_debug: true,
                walking_sprite: Some(false),
                states: vec!["idle".into()],
                expressions: vec![],
                motions: vec![],
                extra: BTreeMap::new(),
            },
            interactions: serde_json::json!({ "hitZones": [] }),
            handover: serde_json::json!({ "style": "push-squish" }),
            extra: BTreeMap::new(),
        }
    }

    fn utf8_entry(content: &str, mime: &str) -> ReapetFileEntry {
        ReapetFileEntry {
            encoding: "utf8".into(),
            mime: mime.into(),
            content: content.into(),
        }
    }

    fn sample_mesh_bundle(id: &str) -> ReapetBundleV1 {
        let mut files = BTreeMap::new();
        files.insert(
            "rig.json".into(),
            utf8_entry(r#"{"bones":[],"slots":[]}"#, "application/json"),
        );
        files.insert(
            "atlas.json".into(),
            utf8_entry(r#"{"frames":{}}"#, "application/json"),
        );
        files.insert(
            "atlas.png".into(),
            ReapetFileEntry {
                encoding: "base64".into(),
                mime: "image/png".into(),
                content: encode_base64(b"\x89PNG\r\n\x1a\n"),
            },
        );
        files.insert(
            "animations.json".into(),
            utf8_entry(r#"{"parameters":{},"states":{}}"#, "application/json"),
        );
        files.insert(
            "avatar.svg".into(),
            utf8_entry("<svg></svg>", "image/svg+xml"),
        );
        ReapetBundleV1 {
            format: REAPET_BUNDLE_FORMAT.into(),
            exported_at: "2026-12-01T00:00:00Z".into(),
            manifest: sample_manifest(id, "mesh-rig"),
            files,
        }
    }

    fn sample_cat_bundle(id: &str) -> ReapetBundleV1 {
        let mut files = BTreeMap::new();
        files.insert(
            "palette.json".into(),
            utf8_entry(
                r##"{"fur":"#111111","edge":"#222222","iris":"#333333","whisker":"#444444"}"##,
                "application/json",
            ),
        );
        files.insert(
            "avatar.svg".into(),
            utf8_entry("<svg></svg>", "image/svg+xml"),
        );
        ReapetBundleV1 {
            format: REAPET_BUNDLE_FORMAT.into(),
            exported_at: "2026-12-01T00:00:00Z".into(),
            manifest: sample_manifest(id, "procedural-cat"),
            files,
        }
    }

    #[test]
    fn pet_id_validation_matches_contract() {
        assert!(is_valid_pet_id("bingo"));
        assert!(is_valid_pet_id("pig"));
        assert!(is_valid_pet_id("my-pet_01"));
        assert!(is_valid_pet_id("a1"));
        assert!(is_valid_pet_id(&"a".repeat(48)));

        assert!(!is_valid_pet_id(""));
        assert!(!is_valid_pet_id("a"));
        assert!(!is_valid_pet_id(&"a".repeat(49)));
        assert!(!is_valid_pet_id("-pet"));
        assert!(!is_valid_pet_id("_pet"));
        assert!(!is_valid_pet_id("MyPet"));
        assert!(!is_valid_pet_id("pet!1"));
        assert!(!is_valid_pet_id("pet/1"));
        assert!(!is_valid_pet_id(".."));
    }

    #[test]
    fn relative_path_validation_rejects_traversal_and_unsafe_chars() {
        assert!(is_safe_relative_path("pet.manifest.json"));
        assert!(is_safe_relative_path("walking/walk_01.png"));
        assert!(is_safe_relative_path("textures/sub-dir/atlas.v2.png"));

        assert!(!is_safe_relative_path(""));
        assert!(!is_safe_relative_path("/etc/passwd"));
        assert!(!is_safe_relative_path("\\windows\\system32"));
        assert!(!is_safe_relative_path("../secret.json"));
        assert!(!is_safe_relative_path("a/../b.png"));
        assert!(!is_safe_relative_path("a..b.png"));
        assert!(!is_safe_relative_path("a\\b.png"));
        assert!(!is_safe_relative_path("C:foo.png"));
        assert!(!is_safe_relative_path("foo\0bar.png"));
        assert!(!is_safe_relative_path(".hidden"));
        assert!(!is_safe_relative_path("a/./b.png"));
        assert!(!is_safe_relative_path("a//b.png"));
        assert!(!is_safe_relative_path("dir/"));
        assert!(!is_safe_relative_path("foo bar.png"));
    }

    #[test]
    fn base64_roundtrip_and_error_cases() {
        for raw in [
            b"".as_slice(),
            b"f",
            b"fo",
            b"foo",
            b"foobar",
            b"\x00\x01\x02\xff\xfe\xfd\x89PNG\r\n\x1a\n",
        ] {
            let encoded = encode_base64(raw);
            let decoded = decode_base64(&encoded).expect("valid base64 must decode");
            assert_eq!(decoded, raw);
        }

        assert_eq!(decode_base64("Zm9v\n YmFy\r\n").unwrap(), b"foobar");

        assert!(decode_base64("abc").is_err());
        assert!(decode_base64("ab=c").is_err());
        assert!(decode_base64("a===").is_err());
        assert!(decode_base64("ab==cdef").is_err());
        assert!(decode_base64("ab$d").is_err());
        assert!(decode_base64_bounded("Zm9vYmFy", 5).is_err());
    }

    #[test]
    fn validate_bundle_accepts_valid_and_protects_builtins() {
        let valid = sample_mesh_bundle("custom-shiba_1");
        let validated = validate_reapet_bundle(&valid).expect("valid bundle must pass");
        assert_eq!(validated.files.len(), 6); // 5 asset files + pet.manifest.json

        let valid_cat = sample_cat_bundle("custom-cat_1");
        let validated_cat = validate_reapet_bundle(&valid_cat).expect("valid cat bundle must pass");
        assert_eq!(validated_cat.files.len(), 3);

        for builtin in ["bingo", "pig", "black", "siamese", "huangzongzi"] {
            let mut b = sample_mesh_bundle(builtin);
            b.manifest.id = builtin.into();
            let err = validate_reapet_bundle(&b).expect_err("builtin override must fail");
            assert!(matches!(err, AppError::Validation(_)));
            assert!(err.to_string().contains("自定义 ID"));
        }
    }

    #[test]
    fn validate_bundle_enforces_strict_asset_schemas_and_manifest_fields() {
        let mut missing_hit_zones = sample_mesh_bundle("custom-a");
        missing_hit_zones.manifest.interactions = serde_json::json!({});
        assert!(validate_reapet_bundle(&missing_hit_zones).is_err());

        let mut bad_handover = sample_mesh_bundle("custom-a");
        bad_handover.manifest.handover = serde_json::json!({ "style": "invalid-style" });
        assert!(validate_reapet_bundle(&bad_handover).is_err());

        let mut bad_rig = sample_mesh_bundle("custom-a");
        bad_rig
            .files
            .insert("rig.json".into(), utf8_entry(r#"{"bones":[]}"#, "application/json"));
        assert!(validate_reapet_bundle(&bad_rig).is_err());

        let mut bad_atlas = sample_mesh_bundle("custom-a");
        bad_atlas
            .files
            .insert("atlas.json".into(), utf8_entry(r#"{}"#, "application/json"));
        assert!(validate_reapet_bundle(&bad_atlas).is_err());

        let mut bad_anim = sample_mesh_bundle("custom-a");
        bad_anim
            .files
            .insert("animations.json".into(), utf8_entry(r#"{"states":{}}"#, "application/json"));
        assert!(validate_reapet_bundle(&bad_anim).is_err());

        let mut bad_cat = sample_cat_bundle("custom-cat-bad");
        bad_cat.files.insert(
            "palette.json".into(),
            utf8_entry(r##"{"fur":"#111","edge":"#222"}"##, "application/json"),
        );
        assert!(validate_reapet_bundle(&bad_cat).is_err());

        // 元素级校验：bones: [null] / 缺字段 slot / 非对象 atlas frame / 非对象 animation state 必须拒绝
        let mut null_bone = sample_mesh_bundle("custom-null-bone");
        null_bone.files.insert(
            "rig.json".into(),
            utf8_entry(r#"{"bones":[null],"slots":[]}"#, "application/json"),
        );
        assert!(validate_reapet_bundle(&null_bone).is_err());

        let mut bad_slot = sample_mesh_bundle("custom-bad-slot");
        bad_slot.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[{"name":"Root","x":0,"y":0}],"slots":[{"name":"S","frame":"S","bone":"Root","mesh":{"vertices":[]}}]}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&bad_slot).is_err());

        let mut bad_atlas_entry = sample_mesh_bundle("custom-bad-atlas-entry");
        bad_atlas_entry.files.insert(
            "atlas.json".into(),
            utf8_entry(r#"{"frames":{"Body":null}}"#, "application/json"),
        );
        assert!(validate_reapet_bundle(&bad_atlas_entry).is_err());

        let mut bad_anim_entry = sample_mesh_bundle("custom-bad-anim-entry");
        bad_anim_entry.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{"P":null},"states":{"idle":{}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&bad_anim_entry).is_err());

        // 拒绝 null 动画关键帧、非数字 base、以及非数字/非法 expression
        let mut null_keyframe = sample_mesh_bundle("custom-null-kf");
        null_keyframe.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{},"states":{"idle":{"base":{"BodyY":0},"tracks":{"BodyY":[null]}}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&null_keyframe).is_err());

        let mut bad_base = sample_mesh_bundle("custom-bad-base");
        bad_base.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{},"states":{"idle":{"base":{"BodyY":"bad"}}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&bad_base).is_err());

        let mut bad_expr = sample_mesh_bundle("custom-bad-expr");
        bad_expr.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{},"states":{"idle":{}},"expressions":{"happy":{"MouthOpen":null}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&bad_expr).is_err());

        // 合法的数值 expression 与 { value, blend } expression（如 Pig_Live2D）均必须通过
        let mut valid_expr = sample_mesh_bundle("custom-valid-expr");
        valid_expr.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{"P":{"min":0,"max":1,"default":0}},"states":{"idle":{"base":{"P":0},"tracks":{"P":[{"t":0,"v":0},{"t":0.5,"v":1}]}}},"expressions":{"happy":{"P":1},"normal":{"P":{"value":1,"blend":"multiply"}}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&valid_expr).is_ok());

        // 缺少或 null tracks 必须被拒绝
        let mut missing_tracks = sample_mesh_bundle("custom-missing-tracks");
        missing_tracks.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{},"states":{"idle":{"base":{}}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&missing_tracks).is_err());

        let mut null_tracks = sample_mesh_bundle("custom-null-tracks");
        null_tracks.files.insert(
            "animations.json".into(),
            utf8_entry(
                r#"{"parameters":{},"states":{"idle":{"tracks":null}}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&null_tracks).is_err());

        // slot.mesh.weights 中含 null 元素或缺少 normalized / 长度不匹配必须被拒绝，完整合法 mesh 通过
        let mut null_weights = sample_mesh_bundle("custom-null-weights");
        null_weights.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[{"name":"Root","x":0,"y":0}],"slots":[{"name":"S","frame":"S","bone":"Root","mesh":{"vertices":[0,0,10,0,0,10],"uvs":[0,0,1,0,0,1],"normalized":[0,0,1,0,0,1],"indices":[0,1,2],"weights":[null]}}]}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&null_weights).is_err());

        let mut missing_normalized = sample_mesh_bundle("custom-missing-normalized");
        missing_normalized.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[{"name":"Root","x":0,"y":0}],"slots":[{"name":"S","frame":"S","bone":"Root","mesh":{"vertices":[0,0,10,0,0,10],"uvs":[0,0,1,0,0,1],"indices":[0,1,2],"weights":[[["Root",1]],[["Root",1]],[["Root",1]]]}}]}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&missing_normalized).is_err());

        let mut valid_weights = sample_mesh_bundle("custom-valid-weights");
        valid_weights.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[{"name":"Root","x":0,"y":0}],"slots":[{"name":"S","frame":"S","bone":"Root","mesh":{"vertices":[0,0,10,0,0,10],"uvs":[0,0,1,0,0,1],"normalized":[0,0,1,0,0,1],"indices":[0,1,2],"weights":[[["Root",1]],[["Root",1]],[["Root",1]]]}}]}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&valid_weights).is_ok());

        // mesh.normalized 越界 ([0, 1] 之外或 1e308) 必须拒绝
        for bad_norm in ["1.5", "-0.1", "1e308"] {
            let mut bad_norm_bundle = sample_mesh_bundle("custom-bad-norm");
            bad_norm_bundle.files.insert(
                "rig.json".into(),
                utf8_entry(
                    &format!(
                        r#"{{"bones":[{{"name":"Root","x":0,"y":0}}],"slots":[{{"name":"S","frame":"S","bone":"Root","mesh":{{"vertices":[0,0,10,0,0,10],"uvs":[0,0,1,0,0,1],"normalized":[{bad_norm},0,1,0,0,1],"indices":[0,1,2],"weights":[[["Root",1]],[["Root",1]],[["Root",1]]]}}}}]}}"#
                    ),
                    "application/json",
                ),
            );
            assert!(validate_reapet_bundle(&bad_norm_bundle).is_err());
        }

        // stageAlignment 超出范围（如 targetWorldHeight: 1e20）必须拒绝
        let mut bad_stage = sample_mesh_bundle("custom-bad-stage");
        bad_stage.manifest.stage_alignment.target_world_height = Some(1e20);
        assert!(validate_reapet_bundle(&bad_stage).is_err());

        let mut bad_dim = sample_mesh_bundle("custom-bad-dim");
        bad_dim.manifest.stage_alignment.source_size.w = 0.0;
        assert!(validate_reapet_bundle(&bad_dim).is_err());

        // i128 1e20 格式化与 JS Number.toString() 一致（无 `.0`）
        let pt_1e20 = PointSummary { x: 1e20, y: -0.0 };
        assert_eq!(serde_json::to_string(&pt_1e20).unwrap(), r#"{"x":100000000000000000000,"y":0}"#);

        // ECMA-262 Number::toString 逐字节格式一致性测试（0.000001 / 1e-7 / 1024 / 1e20 / 1e+21）
        assert_eq!(format_ecmascript_f64(0.000001), "0.000001");
        assert_eq!(format_ecmascript_f64(0.0000001), "1e-7");
        assert_eq!(format_ecmascript_f64(1024.0), "1024");
        assert_eq!(format_ecmascript_f64(1e20), "100000000000000000000");
        assert_eq!(format_ecmascript_f64(1e21), "1e+21");
        assert_eq!(format_ecmascript_f64(-0.000001), "-0.000001");

        // groundAnchor.x = 0.000001 必须按 "0.000001" (8B) 而非 "1e-6" (4B) 计入配额，因此 10,485,764B 固件必须被拒绝
        let mut frac_manifest = sample_mesh_bundle("custom-frac-quota");
        frac_manifest.manifest.stage_alignment.ground_anchor.x = 0.000001;
        frac_manifest
            .manifest
            .extra
            .insert("extraPad".into(), serde_json::json!(""));
        let raw_empty = serde_json::to_vec(&frac_manifest.manifest).unwrap();
        let val_empty: serde_json::Value = serde_json::from_slice(&raw_empty).unwrap();
        let js_empty = to_js_json_bytes(&val_empty).unwrap();
        let js_str = std::str::from_utf8(&js_empty).unwrap();
        assert!(js_str.contains(r#""x":0.000001"#));
        assert!(!js_str.contains("1e-6"));

        let exact_pad = MAX_PACK_FILE_BYTES - js_empty.len();
        frac_manifest
            .manifest
            .extra
            .insert("extraPad".into(), serde_json::json!("a".repeat(exact_pad)));
        assert!(validate_reapet_bundle(&frac_manifest).is_ok());

        let mut over_4_bytes = frac_manifest;
        over_4_bytes
            .manifest
            .extra
            .insert("extraPad".into(), serde_json::json!("a".repeat(exact_pad + 4)));
        let raw_over = serde_json::to_vec(&over_4_bytes.manifest).unwrap();
        let val_over: serde_json::Value = serde_json::from_slice(&raw_over).unwrap();
        assert_eq!(to_js_json_bytes(&val_over).unwrap().len(), 10_485_764);
        assert!(validate_reapet_bundle(&over_4_bytes).is_err());

        // float_roundtrip: 0.9999999999999999 经 serde_json::from_str 反序列化不得四舍五入为 1.0，且 10,485,764B 固件必须拒绝
        let base_ulp = sample_mesh_bundle("custom-ulp-quota");
        let mut base_ulp_json = serde_json::to_value(&base_ulp).unwrap();
        base_ulp_json["manifest"]["stageAlignment"]["groundAnchor"]["x"] =
            serde_json::from_str("0.9999999999999999").unwrap();
        base_ulp_json["manifest"]["extraPad"] = serde_json::json!("");
        let parsed_empty: ReapetBundleV1 = serde_json::from_value(base_ulp_json.clone()).unwrap();
        let raw_ulp_empty = serde_json::to_vec(&parsed_empty.manifest).unwrap();
        let val_ulp_empty: serde_json::Value = serde_json::from_slice(&raw_ulp_empty).unwrap();
        let js_ulp_empty = to_js_json_bytes(&val_ulp_empty).unwrap();
        let js_ulp_str = std::str::from_utf8(&js_ulp_empty).unwrap();
        assert!(js_ulp_str.contains(r#""x":0.9999999999999999"#));

        let ulp_pad = MAX_PACK_FILE_BYTES - js_ulp_empty.len();
        let mut exact_ulp_json = base_ulp_json.clone();
        exact_ulp_json["manifest"]["extraPad"] = serde_json::json!("a".repeat(ulp_pad));
        let exact_ulp_bundle: ReapetBundleV1 =
            serde_json::from_str(&serde_json::to_string(&exact_ulp_json).unwrap()).unwrap();
        assert!(validate_reapet_bundle(&exact_ulp_bundle).is_ok());

        let mut over_ulp_json = base_ulp_json;
        over_ulp_json["manifest"]["extraPad"] = serde_json::json!("a".repeat(ulp_pad + 4));
        let over_ulp_raw = to_js_json_bytes(&over_ulp_json).unwrap();
        let over_ulp_bundle: ReapetBundleV1 = serde_json::from_slice(&over_ulp_raw).unwrap();
        let over_ulp_manifest_raw = serde_json::to_vec(&over_ulp_bundle.manifest).unwrap();
        let over_ulp_manifest_val: serde_json::Value =
            serde_json::from_slice(&over_ulp_manifest_raw).unwrap();
        assert_eq!(
            to_js_json_bytes(&over_ulp_manifest_val).unwrap().len(),
            10_485_764
        );
        assert!(validate_reapet_bundle(&over_ulp_bundle).is_err());
    }

    #[test]
    fn validate_bundle_rejects_bad_format_missing_files_and_unified_quotas() {
        let mut bad_fmt = sample_mesh_bundle("custom-a");
        bad_fmt.format = "other/v1".into();
        assert!(validate_reapet_bundle(&bad_fmt).is_err());

        let mut missing_rig = sample_mesh_bundle("custom-a");
        missing_rig.files.remove("rig.json");
        assert!(validate_reapet_bundle(&missing_rig).is_err());

        // 5 资产 + 58 extra = 63 非清单文件 (+ pet.manifest.json = 64 个盘上文件) 必须通过
        let mut exact_64 = sample_mesh_bundle("custom-exact64");
        for idx in 0..58 {
            exact_64
                .files
                .insert(format!("extra_{idx}.txt"), utf8_entry("ok", "text/plain"));
        }
        assert_eq!(exact_64.files.len(), 63);
        let validated_64 = validate_reapet_bundle(&exact_64).expect("63 non-manifest + manifest = 64 must pass");
        assert_eq!(validated_64.files.len(), 64);

        // 再加 1 个则总盘上文件为 65 > 64，必须拒绝
        let mut over_64 = exact_64;
        over_64
            .files
            .insert("extra_58.txt".into(), utf8_entry("ok", "text/plain"));
        assert!(validate_reapet_bundle(&over_64).is_err());

        let mut oversized_file = sample_mesh_bundle("custom-a");
        oversized_file.files.insert(
            "rig.json".into(),
            utf8_entry(&"x".repeat(MAX_PACK_FILE_BYTES + 1), "application/json"),
        );
        assert!(validate_reapet_bundle(&oversized_file).is_err());

        let mut oversized_total = sample_mesh_bundle("custom-a");
        let chunk = "y".repeat(9 * 1024 * 1024);
        oversized_total
            .files
            .insert("blob1.bin".into(), utf8_entry(&chunk, "text/plain"));
        oversized_total
            .files
            .insert("blob2.bin".into(), utf8_entry(&chunk, "text/plain"));
        oversized_total
            .files
            .insert("blob3.bin".into(), utf8_entry(&chunk, "text/plain"));
        assert!(validate_reapet_bundle(&oversized_total).is_err());

        // 显式携带过大 pet.manifest.json 条目也不得绕过 25 MiB 总配额
        let mut padded_manifest = sample_mesh_bundle("custom-padded");
        padded_manifest.files.insert(
            "pet.manifest.json".into(),
            utf8_entry(&"m".repeat(9 * 1024 * 1024), "application/json"),
        );
        padded_manifest
            .files
            .insert("blob1.bin".into(), utf8_entry(&chunk, "text/plain"));
        padded_manifest
            .files
            .insert("blob2.bin".into(), utf8_entry(&chunk, "text/plain"));
        assert!(validate_reapet_bundle(&padded_manifest).is_err());

        // 紧凑序列化 manifestBytes 与 JS JSON.stringify 整数格式完全一致（1024.0 -> 1024），恰好 <= 10 MiB 时通过，超出 10 MiB 时拒绝
        let mut near_10mib = sample_mesh_bundle("custom-compact-10mib");
        let compact_str = serde_json::to_string(&near_10mib.manifest).unwrap();
        assert!(compact_str.contains(r#""w":1024,"h":1024"#));
        assert!(!compact_str.contains("1024.0"));
        assert!(!compact_str.contains("512.0"));

        near_10mib
            .manifest
            .extra
            .insert("extraPad".into(), serde_json::json!(""));
        let empty_pad_len = serde_json::to_vec(&near_10mib.manifest).unwrap().len();
        let pad_len = MAX_PACK_FILE_BYTES - empty_pad_len;
        near_10mib
            .manifest
            .extra
            .insert("extraPad".into(), serde_json::json!("a".repeat(pad_len)));
        assert_eq!(
            serde_json::to_vec(&near_10mib.manifest).unwrap().len(),
            MAX_PACK_FILE_BYTES
        );
        assert!(validate_reapet_bundle(&near_10mib).is_ok());

        let mut over_10mib = near_10mib;
        over_10mib
            .manifest
            .extra
            .insert("extraPad".into(), serde_json::json!("a".repeat(pad_len + 1)));
        assert_eq!(
            serde_json::to_vec(&over_10mib.manifest).unwrap().len(),
            MAX_PACK_FILE_BYTES + 1
        );
        assert!(validate_reapet_bundle(&over_10mib).is_err());
    }

    #[test]
    fn validate_bundle_validates_rig_signal_map_bone_bindings_and_physics_chains() {
        let mut null_signal = sample_mesh_bundle("custom-null-signal");
        null_signal.files.insert(
            "rig.json".into(),
            utf8_entry(r#"{"bones":[],"slots":[],"signalMap":[null]}"#, "application/json"),
        );
        assert!(validate_reapet_bundle(&null_signal).is_err());

        let mut bad_binding = sample_mesh_bundle("custom-bad-binding");
        bad_binding.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[],"slots":[],"boneBindings":{"Root":[null]}}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&bad_binding).is_err());

        let mut bad_physics = sample_mesh_bundle("custom-bad-physics");
        bad_physics.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[],"slots":[],"physicsChains":[{"id":"c","param":"P","omega":10,"zeta":0.3,"clampAmp":5,"inputs":[null]}]}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&bad_physics).is_err());

        let mut valid_rig_ext = sample_mesh_bundle("custom-valid-ext");
        valid_rig_ext.files.insert(
            "rig.json".into(),
            utf8_entry(
                r#"{"bones":[],"slots":[],"signalMap":[{"signal":"gazeX","param":"EyeX","scale":1}],"boneBindings":{"Root":[{"param":"DragX","axis":"dx","scale":10}]},"physicsChains":[{"id":"c","param":"P","omega":10,"zeta":0.3,"clampAmp":5,"inputs":[{"param":"DragX","forceScale":1}]}]}"#,
                "application/json",
            ),
        );
        assert!(validate_reapet_bundle(&valid_rig_ext).is_ok());
    }
}
