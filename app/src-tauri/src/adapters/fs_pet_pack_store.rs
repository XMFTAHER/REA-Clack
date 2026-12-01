//! 文件系统宠物包存储适配器：用户导入包存储于 `app_data_dir/pets/<id>/`，专注路径规范化防护与原子替换写盘。

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

use crate::domain::error::AppError;
use crate::domain::pet_pack::{
    encode_base64, is_builtin_pet_id, is_safe_relative_path, is_valid_pet_id,
    PetManifestSummary, PetPackSummary, ReapetBundleV1, ReapetFileEntry, ValidatedReapetBundle,
    MAX_PACK_FILES, MAX_PACK_FILE_BYTES, MAX_PACK_TOTAL_BYTES, PET_MANIFEST_FILENAME,
    PET_MANIFEST_SCHEMA_VERSION, REAPET_BUNDLE_FORMAT,
};
use crate::providers::PetPackStore;

const MAX_AVATAR_BYTES: usize = 2 * 1024 * 1024;
static STAGING_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) struct FsPetPackStore {
    app: AppHandle,
    io_lock: Mutex<()>,
}

impl FsPetPackStore {
    pub fn new(app: AppHandle) -> Self {
        let store = Self {
            app,
            io_lock: Mutex::new(()),
        };
        if let Ok(root) = store.pets_root() {
            recover_interrupted_writes_in_dir(&root);
        }
        store
    }

    fn pets_root(&self) -> Result<PathBuf, AppError> {
        self.app
            .path()
            .app_data_dir()
            .map(|dir| dir.join("pets"))
            .map_err(|e| AppError::Persistence(format!("无法解析应用数据目录: {e}")))
    }
}

impl PetPackStore for FsPetPackStore {
    fn list(&self) -> Vec<PetPackSummary> {
        let _guard = self.io_lock.lock().unwrap();
        let Ok(root) = self.pets_root() else {
            return Vec::new();
        };
        list_packs_in_dir(&root)
    }

    fn exists(&self, id: &str) -> bool {
        if !is_valid_pet_id(id) || is_builtin_pet_id(id) {
            return false;
        }
        let _guard = self.io_lock.lock().unwrap();
        let Ok(root) = self.pets_root() else {
            return false;
        };
        recover_interrupted_writes_in_dir(&root);
        resolve_existing_pack_dir(&root, id)
            .and_then(|pack_dir| read_manifest_file(&pack_dir, id))
            .is_ok()
    }

    fn read_bundle(&self, id: &str) -> Result<ReapetBundleV1, AppError> {
        let _guard = self.io_lock.lock().unwrap();
        let root = self.pets_root()?;
        read_bundle_from_dir(&root, id)
    }

    fn save_bundle(&self, bundle: &ValidatedReapetBundle) -> Result<PetPackSummary, AppError> {
        let _guard = self.io_lock.lock().unwrap();
        let root = self.pets_root()?;
        save_validated_bundle_to_dir(&root, bundle)
    }

    fn delete(&self, id: &str) -> Result<(), AppError> {
        let _guard = self.io_lock.lock().unwrap();
        let root = self.pets_root()?;
        delete_pack_in_dir(&root, id)
    }
}

/// 崩溃恢复：若进程在上次原子覆盖或删除中途退出，恢复完整 `.bak-<id>-<pid>-<seq>` 并清理残留 `.tmp-*` / `.deleting-*` 目录。
pub(crate) fn recover_interrupted_writes_in_dir(root: &Path) {
    if !root.exists() {
        return;
    }
    let Ok(root_meta) = fs::symlink_metadata(root) else {
        return;
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return;
    }
    let Ok(canonical_root) = fs::canonicalize(root) else {
        return;
    };
    let Ok(entries) = fs::read_dir(&canonical_root) else {
        return;
    };

    let mut backups: Vec<(String, PathBuf)> = Vec::new();
    let mut stale_scratch: Vec<PathBuf> = Vec::new();

    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if name.starts_with(".tmp-") || name.starts_with(".deleting-") {
            stale_scratch.push(entry.path());
        } else if let Some(id) = parse_backup_dir_id(&name) {
            backups.push((id, entry.path()));
        }
    }

    // 确定性顺序处理备份（多备份时优先尝试较新的 pid/seq 名称，或按路径倒序）
    backups.sort_by(|a, b| b.1.cmp(&a.1));
    for (id, bak_path) in backups {
        let dest_dir = canonical_root.join(&id);
        let dest_healthy = resolve_existing_pack_dir(&canonical_root, &id)
            .and_then(|d| read_manifest_file(&d, &id))
            .is_ok();
        if dest_healthy {
            let _ = fs::remove_dir_all(&bak_path);
            continue;
        }

        let bak_healthy = fs::canonicalize(&bak_path)
            .ok()
            .filter(|c| c.starts_with(&canonical_root) && c != &canonical_root)
            .and_then(|c| read_manifest_file(&c, &id).ok())
            .is_some();
        if !bak_healthy {
            let _ = fs::remove_dir_all(&bak_path);
            continue;
        }

        if let Ok(meta) = fs::symlink_metadata(&dest_dir) {
            if !meta.file_type().is_symlink() && meta.is_dir() {
                let _ = fs::remove_dir_all(&dest_dir);
            } else {
                continue;
            }
        }
        if let Err(err) = fs::rename(&bak_path, &dest_dir) {
            log::warn!("恢复中断的宠物包备份 \"{id}\" 失败: {err}");
        } else {
            log::info!("已从中断备份恢复宠物包 \"{id}\"");
        }
    }

    for scratch in stale_scratch {
        let _ = fs::remove_dir_all(&scratch);
    }
}

fn parse_backup_dir_id(name: &str) -> Option<String> {
    let rest = name.strip_prefix(".bak-")?;
    let mut parts = rest.rsplitn(3, '-');
    let seq = parts.next()?;
    let pid = parts.next()?;
    let id = parts.next()?;
    if seq.is_empty()
        || !seq.bytes().all(|b| b.is_ascii_digit())
        || pid.is_empty()
        || !pid.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    if is_valid_pet_id(id) && !is_builtin_pet_id(id) {
        Some(id.to_owned())
    } else {
        None
    }
}

pub(crate) fn list_packs_in_dir(root: &Path) -> Vec<PetPackSummary> {
    if !root.exists() {
        return Vec::new();
    }
    recover_interrupted_writes_in_dir(root);
    let Ok(root_meta) = fs::symlink_metadata(root) else {
        return Vec::new();
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Vec::new();
    }
    let Ok(canonical_root) = fs::canonicalize(root) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(&canonical_root) else {
        return Vec::new();
    };

    let mut packs = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let Some(dir_name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !is_valid_pet_id(&dir_name) || is_builtin_pet_id(&dir_name) {
            continue;
        }
        let pack_dir = entry.path();
        let Ok(canonical_pack) = fs::canonicalize(&pack_dir) else {
            continue;
        };
        if !canonical_pack.starts_with(&canonical_root) || canonical_pack == canonical_root {
            continue;
        }
        match read_summary_from_pack_dir(&canonical_pack, &dir_name) {
            Ok(summary) => packs.push(summary),
            Err(err) => {
                log::warn!("跳过损坏的宠物包目录 \"{dir_name}\": {err}");
            }
        }
    }

    packs.sort_by(|a, b| a.id.cmp(&b.id));
    packs
}

pub(crate) fn read_bundle_from_dir(root: &Path, id: &str) -> Result<ReapetBundleV1, AppError> {
    if !is_valid_pet_id(id) {
        return Err(AppError::Validation(format!("非法角色 ID: \"{id}\"")));
    }
    recover_interrupted_writes_in_dir(root);
    let pack_dir = resolve_existing_pack_dir(root, id).map_err(|_| {
        if is_builtin_pet_id(id) {
            AppError::InvalidInput(format!(
                "未在用户目录找到角色包 \"{id}\"（内置角色由静态资源提供）"
            ))
        } else {
            AppError::InvalidInput(format!("未找到角色包: \"{id}\""))
        }
    })?;

    let manifest = read_manifest_file(&pack_dir, id)?;
    let mut files = BTreeMap::new();
    let mut total_bytes: usize = 0;

    collect_pack_files_recursive(&pack_dir, &pack_dir, &mut files, &mut total_bytes)?;

    Ok(ReapetBundleV1 {
        format: REAPET_BUNDLE_FORMAT.into(),
        exported_at: current_utc_iso8601(),
        manifest,
        files,
    })
}

pub(crate) fn save_validated_bundle_to_dir(
    root: &Path,
    bundle: &ValidatedReapetBundle,
) -> Result<PetPackSummary, AppError> {
    let id = &bundle.manifest.id;
    if !is_valid_pet_id(id) || is_builtin_pet_id(id) {
        return Err(AppError::Validation(format!("不允许写入角色目录: \"{id}\"")));
    }

    fs::create_dir_all(root).map_err(|e| AppError::Persistence(e.to_string()))?;
    let root_meta =
        fs::symlink_metadata(root).map_err(|e| AppError::Persistence(e.to_string()))?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(AppError::Persistence("宠物包根目录不是有效文件夹".into()));
    }
    let canonical_root = fs::canonicalize(root).map_err(|e| AppError::Persistence(e.to_string()))?;
    recover_interrupted_writes_in_dir(&canonical_root);

    let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let staging_dir = canonical_root.join(format!(".tmp-{id}-{pid}-{seq}"));
    let backup_dir = canonical_root.join(format!(".bak-{id}-{pid}-{seq}"));
    let target_dir = canonical_root.join(id);

    let _ = fs::remove_dir_all(&staging_dir);
    let _ = fs::remove_dir_all(&backup_dir);
    fs::create_dir_all(&staging_dir).map_err(|e| AppError::Persistence(e.to_string()))?;

    let write_res = (|| -> Result<(), AppError> {
        let canonical_staging =
            fs::canonicalize(&staging_dir).map_err(|e| AppError::Persistence(e.to_string()))?;

        for (rel_path, bytes) in &bundle.files {
            write_guarded_file(&canonical_staging, rel_path, bytes)?;
        }
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }

    if let Ok(meta) = fs::symlink_metadata(&target_dir) {
        if meta.file_type().is_symlink() {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(AppError::Persistence(
                "目标角色目录为符号链接，拒绝覆盖".into(),
            ));
        }
        if let Err(e) = fs::rename(&target_dir, &backup_dir) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(AppError::Persistence(format!(
                "备份既有宠物包失败: {e}"
            )));
        }
        if let Err(e) = fs::rename(&staging_dir, &target_dir) {
            let _ = fs::rename(&backup_dir, &target_dir);
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(AppError::Persistence(format!(
                "原子替换宠物包目录失败: {e}"
            )));
        }
        let _ = fs::remove_dir_all(&backup_dir);
    } else if let Err(e) = fs::rename(&staging_dir, &target_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(AppError::Persistence(format!(
            "写入宠物包目录失败: {e}"
        )));
    }

    let canonical_target =
        fs::canonicalize(&target_dir).map_err(|e| AppError::Persistence(e.to_string()))?;
    read_summary_from_pack_dir(&canonical_target, id)
}

pub(crate) fn delete_pack_in_dir(root: &Path, id: &str) -> Result<(), AppError> {
    if !is_valid_pet_id(id) {
        return Err(AppError::Validation(format!("非法角色 ID: \"{id}\"")));
    }
    if is_builtin_pet_id(id) {
        return Err(AppError::Validation(format!(
            "内置角色 \"{id}\" 不能删除"
        )));
    }
    let canonical_root = fs::canonicalize(root)
        .map_err(|_| AppError::InvalidInput(format!("未找到角色包: \"{id}\"")))?;
    recover_interrupted_writes_in_dir(&canonical_root);
    let pack_dir = resolve_existing_pack_dir(&canonical_root, id)
        .map_err(|_| AppError::InvalidInput(format!("未找到角色包: \"{id}\"")))?;

    // 先原子重命名为 `.deleting-*` 临时目录，确保无论后续递归清理是否部分失败，目录对 list()/exists() 立即不可见且不会残留半删包
    let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let trash_dir = canonical_root.join(format!(".deleting-{id}-{pid}-{seq}"));
    let _ = fs::remove_dir_all(&trash_dir);
    fs::rename(&pack_dir, &trash_dir).map_err(|e| AppError::Persistence(e.to_string()))?;

    if let Err(err) = fs::remove_dir_all(&trash_dir) {
        log::warn!("清理已删除角色包暂存目录 \"{}\" 失败: {err}", trash_dir.display());
    }
    Ok(())
}

fn resolve_existing_pack_dir(root: &Path, id: &str) -> Result<PathBuf, AppError> {
    if !root.exists() {
        return Err(AppError::InvalidInput("宠物包根目录不存在".into()));
    }
    let canonical_root = fs::canonicalize(root).map_err(|e| AppError::Persistence(e.to_string()))?;
    let candidate = canonical_root.join(id);
    let meta = fs::symlink_metadata(&candidate)
        .map_err(|_| AppError::InvalidInput(format!("未找到角色包: \"{id}\"")))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(AppError::Validation("角色包路径必须为真实目录".into()));
    }
    let canonical_pack =
        fs::canonicalize(&candidate).map_err(|e| AppError::Persistence(e.to_string()))?;
    if !canonical_pack.starts_with(&canonical_root) || canonical_pack == canonical_root {
        return Err(AppError::Validation("角色包路径越界".into()));
    }
    Ok(canonical_pack)
}

fn write_guarded_file(
    canonical_staging: &Path,
    rel_path: &str,
    bytes: &[u8],
) -> Result<(), AppError> {
    if !is_safe_relative_path(rel_path) {
        return Err(AppError::Validation(format!(
            "不安全的包内相对路径: \"{rel_path}\""
        )));
    }
    let target = canonical_staging.join(rel_path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| AppError::Persistence(e.to_string()))?;
        let canonical_parent =
            fs::canonicalize(parent).map_err(|e| AppError::Persistence(e.to_string()))?;
        if !canonical_parent.starts_with(canonical_staging) {
            return Err(AppError::Validation("写入路径越出宠物包根目录".into()));
        }
    }
    let mut file = File::create(&target).map_err(|e| AppError::Persistence(e.to_string()))?;
    file.write_all(bytes)
        .map_err(|e| AppError::Persistence(e.to_string()))?;
    file.sync_all()
        .map_err(|e| AppError::Persistence(e.to_string()))?;
    Ok(())
}

fn read_manifest_file(
    canonical_pack: &Path,
    expected_id: &str,
) -> Result<PetManifestSummary, AppError> {
    let manifest_path = canonical_pack.join(PET_MANIFEST_FILENAME);
    let meta = fs::symlink_metadata(&manifest_path)
        .map_err(|e| AppError::Persistence(format!("读取 pet.manifest.json 失败: {e}")))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(AppError::Validation("pet.manifest.json 必须为普通文件".into()));
    }
    let canonical_manifest =
        fs::canonicalize(&manifest_path).map_err(|e| AppError::Persistence(e.to_string()))?;
    if !canonical_manifest.starts_with(canonical_pack) {
        return Err(AppError::Validation("pet.manifest.json 路径越界".into()));
    }
    let text = fs::read_to_string(&canonical_manifest)
        .map_err(|e| AppError::Persistence(format!("读取 pet.manifest.json 失败: {e}")))?;
    let manifest: PetManifestSummary = serde_json::from_str(&text)
        .map_err(|e| AppError::Validation(format!("解析 pet.manifest.json 失败: {e}")))?;
    if manifest.schema_version != PET_MANIFEST_SCHEMA_VERSION {
        return Err(AppError::Validation(format!(
            "不支持的清单版本: {}",
            manifest.schema_version
        )));
    }
    if manifest.id != expected_id || !is_valid_pet_id(&manifest.id) {
        return Err(AppError::Validation(format!(
            "清单 ID \"{}\" 与目录 \"{expected_id}\" 不匹配",
            manifest.id
        )));
    }
    if manifest.renderer_kind != "mesh-rig" && manifest.renderer_kind != "procedural-cat" {
        return Err(AppError::Validation(format!(
            "不支持的 rendererKind: {}",
            manifest.renderer_kind
        )));
    }
    Ok(manifest)
}

fn read_summary_from_pack_dir(
    canonical_pack: &Path,
    expected_id: &str,
) -> Result<PetPackSummary, AppError> {
    let manifest = read_manifest_file(canonical_pack, expected_id)?;
    let avatar_data_url = manifest
        .avatar
        .as_deref()
        .and_then(|rel| load_avatar_data_url(canonical_pack, rel));

    Ok(PetPackSummary {
        id: manifest.id.clone(),
        name: manifest.name.clone(),
        subtitle: manifest.subtitle.clone(),
        renderer_kind: manifest.renderer_kind.clone(),
        builtin: false,
        avatar_data_url,
        manifest,
    })
}

fn load_avatar_data_url(canonical_pack: &Path, rel: &str) -> Option<String> {
    if rel.is_empty() || !is_safe_relative_path(rel) {
        return None;
    }
    let path = canonical_pack.join(rel);
    let meta = fs::symlink_metadata(&path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() as usize > MAX_AVATAR_BYTES {
        return None;
    }
    let canonical = fs::canonicalize(&path).ok()?;
    if !canonical.starts_with(canonical_pack) {
        return None;
    }
    let bytes = fs::read(&canonical).ok()?;
    if bytes.len() > MAX_AVATAR_BYTES {
        return None;
    }
    let mime = guess_mime(rel);
    Some(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

fn collect_pack_files_recursive(
    canonical_pack: &Path,
    current_dir: &Path,
    out: &mut BTreeMap<String, ReapetFileEntry>,
    total_bytes: &mut usize,
) -> Result<(), AppError> {
    let entries = fs::read_dir(current_dir).map_err(|e| AppError::Persistence(e.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|e| AppError::Persistence(e.to_string()))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| AppError::Persistence(e.to_string()))?;
        if meta.file_type().is_symlink() {
            return Err(AppError::Validation("宠物包内禁止包含符号链接".into()));
        }
        let canonical =
            fs::canonicalize(&path).map_err(|e| AppError::Persistence(e.to_string()))?;
        if !canonical.starts_with(canonical_pack) {
            return Err(AppError::Validation("宠物包内文件越界".into()));
        }
        if meta.is_dir() {
            collect_pack_files_recursive(canonical_pack, &canonical, out, total_bytes)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }

        let rel_path = canonical
            .strip_prefix(canonical_pack)
            .map_err(|e| AppError::Persistence(e.to_string()))?
            .to_string_lossy()
            .replace('\\', "/");
        if !is_safe_relative_path(&rel_path) {
            return Err(AppError::Validation(format!(
                "宠物包内存在非法文件名: \"{rel_path}\""
            )));
        }

        if out.len() >= MAX_PACK_FILES {
            return Err(AppError::Validation(format!(
                "宠物包文件数超出 {MAX_PACK_FILES} 上限"
            )));
        }
        if meta.len() as usize > MAX_PACK_FILE_BYTES {
            return Err(AppError::Validation(format!(
                "文件 \"{rel_path}\" 超出单文件 10 MiB 上限"
            )));
        }

        let bytes = fs::read(&canonical).map_err(|e| AppError::Persistence(e.to_string()))?;
        if bytes.len() > MAX_PACK_FILE_BYTES {
            return Err(AppError::Validation(format!(
                "文件 \"{rel_path}\" 超出单文件 10 MiB 上限"
            )));
        }
        *total_bytes = total_bytes.saturating_add(bytes.len());
        if *total_bytes > MAX_PACK_TOTAL_BYTES {
            return Err(AppError::Validation(
                "宠物包总大小超出 25 MiB 上限".into(),
            ));
        }

        let mime = guess_mime(&rel_path).to_string();
        let entry = encode_file_entry(&rel_path, &mime, &bytes);
        out.insert(rel_path, entry);
    }
    Ok(())
}

fn encode_file_entry(rel_path: &str, mime: &str, bytes: &[u8]) -> ReapetFileEntry {
    let lower = rel_path.to_ascii_lowercase();
    let is_text_ext =
        lower.ends_with(".json") || lower.ends_with(".svg") || lower.ends_with(".txt");
    if is_text_ext {
        if let Ok(text) = std::str::from_utf8(bytes) {
            return ReapetFileEntry {
                encoding: "utf8".into(),
                mime: mime.into(),
                content: text.to_owned(),
            };
        }
    }
    ReapetFileEntry {
        encoding: "base64".into(),
        mime: mime.into(),
        content: encode_base64(bytes),
    }
}

fn guess_mime(rel_path: &str) -> &'static str {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".ogg") {
        "audio/ogg"
    } else if lower.ends_with(".txt") {
        "text/plain"
    } else {
        "application/octet-stream"
    }
}

fn current_utc_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = sod / 3_600;
    let minute = (sod % 3_600) / 60;
    let second = sod % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Howard Hinnant's civil-from-days conversion (days since 1970-01-01).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pet_pack::{
        validate_reapet_bundle, CapabilitiesSummary, DimensionsSummary, PointSummary,
        StageAlignmentSummary,
    };

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rea_clack_pet_pack_{}_{}_{}",
            name,
            std::process::id(),
            STAGING_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_bundle(id: &str, name: &str) -> ReapetBundleV1 {
        let mut files = BTreeMap::new();
        files.insert(
            "rig.json".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "application/json".into(),
                content: r#"{"bones":[],"slots":[]}"#.into(),
            },
        );
        files.insert(
            "atlas.json".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "application/json".into(),
                content: r#"{"frames":{}}"#.into(),
            },
        );
        files.insert(
            "atlas.png".into(),
            ReapetFileEntry {
                encoding: "base64".into(),
                mime: "image/png".into(),
                content: encode_base64(b"\x89PNG\r\n\x1a\n\x00\x00"),
            },
        );
        files.insert(
            "animations.json".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "application/json".into(),
                content: r#"{"parameters":{},"states":{}}"#.into(),
            },
        );
        files.insert(
            "walking/walk_01.png".into(),
            ReapetFileEntry {
                encoding: "base64".into(),
                mime: "image/png".into(),
                content: encode_base64(b"\x89PNG\r\n\x1a\nwalk"),
            },
        );
        files.insert(
            "avatar.svg".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "image/svg+xml".into(),
                content: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".into(),
            },
        );

        ReapetBundleV1 {
            format: REAPET_BUNDLE_FORMAT.into(),
            exported_at: "2026-12-01T00:00:00Z".into(),
            manifest: PetManifestSummary {
                schema_version: 1,
                id: id.into(),
                name: name.into(),
                subtitle: Some("自定义角色".into()),
                author: Some("tester".into()),
                version: Some("1.0.0".into()),
                renderer_kind: "mesh-rig".into(),
                avatar: Some("avatar.svg".into()),
                assets: serde_json::json!({
                    "rig": "rig.json",
                    "atlas": "atlas.json",
                    "atlasImage": "atlas.png",
                    "animations": "animations.json",
                    "walkingFrames": ["walking/walk_01.png"]
                }),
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
                    paw_ik: Some(serde_json::json!({ "enabled": true })),
                    gaze_tracking: true,
                    mouth_mode: "continuous".into(),
                    lip_sync: true,
                    drag_physics: true,
                    click_reactions: true,
                    wireframe_debug: true,
                    walking_sprite: Some(true),
                    states: vec!["idle".into(), "happy".into()],
                    expressions: vec![],
                    motions: vec![],
                    extra: BTreeMap::new(),
                },
                interactions: serde_json::json!({ "hitZones": [] }),
                handover: serde_json::json!({ "style": "push-squish" }),
                extra: BTreeMap::new(),
            },
            files,
        }
    }

    #[test]
    fn save_list_read_overwrite_and_delete_roundtrip() {
        let root = temp_root("roundtrip");

        assert!(list_packs_in_dir(&root).is_empty());

        let bundle = make_bundle("shiba-inu", "柴犬");
        let validated = validate_reapet_bundle(&bundle).unwrap();
        let saved = save_validated_bundle_to_dir(&root, &validated).expect("save must succeed");
        assert_eq!(saved.id, "shiba-inu");
        assert_eq!(saved.name, "柴犬");
        assert!(!saved.builtin);
        assert!(saved
            .avatar_data_url
            .as_deref()
            .unwrap()
            .starts_with("data:image/svg+xml;base64,"));

        let list = list_packs_in_dir(&root);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "shiba-inu");

        let read_back = read_bundle_from_dir(&root, "shiba-inu").expect("read_bundle must succeed");
        assert_eq!(read_back.format, REAPET_BUNDLE_FORMAT);
        assert_eq!(read_back.manifest.id, "shiba-inu");
        assert_eq!(
            read_back.files["walking/walk_01.png"].encoding,
            "base64"
        );
        assert!(read_back.files.contains_key(PET_MANIFEST_FILENAME));

        // 覆盖更新已有包
        let updated_bundle = make_bundle("shiba-inu", "柴犬二代");
        let validated_updated = validate_reapet_bundle(&updated_bundle).unwrap();
        let updated =
            save_validated_bundle_to_dir(&root, &validated_updated).expect("overwrite must succeed");
        assert_eq!(updated.name, "柴犬二代");
        assert_eq!(list_packs_in_dir(&root).len(), 1);

        // 内置 ID 拒绝删除
        assert!(delete_pack_in_dir(&root, "bingo").is_err());

        // 删除用户包
        delete_pack_in_dir(&root, "shiba-inu").expect("delete must succeed");
        assert!(list_packs_in_dir(&root).is_empty());
        assert!(read_bundle_from_dir(&root, "shiba-inu").is_err());

        // 即使存在残留 `.deleting-*` 清理暂存目录，list() 也绝不能暴露它
        let stray_trash = root.join(".deleting-ghost-1-1");
        fs::create_dir_all(&stray_trash).unwrap();
        fs::write(stray_trash.join("pet.manifest.json"), "{}").unwrap();
        assert!(list_packs_in_dir(&root).is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn exact_64_file_pack_roundtrips_between_import_and_read() {
        let root = temp_root("exact_64");
        let mut bundle = make_bundle("pack-64", "满配额包");
        // make_bundle 已有 6 个文件，再添 57 个 -> 共 63 非清单文件 + pet.manifest.json = 64
        for idx in 0..57 {
            bundle.files.insert(
                format!("extra/f_{idx}.txt"),
                ReapetFileEntry {
                    encoding: "utf8".into(),
                    mime: "text/plain".into(),
                    content: "ok".into(),
                },
            );
        }
        assert_eq!(bundle.files.len(), 63);
        let validated = validate_reapet_bundle(&bundle).expect("64 total files must validate");
        assert_eq!(validated.files.len(), 64);

        save_validated_bundle_to_dir(&root, &validated).expect("save 64-file pack must succeed");
        let read_back = read_bundle_from_dir(&root, "pack-64")
            .expect("read_bundle on 64-file pack must succeed without quota mismatch");
        assert_eq!(read_back.files.len(), 64);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn save_rejects_traversal_and_protects_builtins() {
        let root = temp_root("guards");

        let mut traversal = make_bundle("safe-id", "越界包");
        traversal.files.insert(
            "../evil.txt".into(),
            ReapetFileEntry {
                encoding: "utf8".into(),
                mime: "text/plain".into(),
                content: "boom".into(),
            },
        );
        assert!(validate_reapet_bundle(&traversal).is_err());

        let builtin = make_bundle("pig", "冒充小猪");
        assert!(validate_reapet_bundle(&builtin).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn interrupted_overwrite_recovers_from_backup_and_cleans_stale_scratch_dirs() {
        let root = temp_root("crash_recover");
        let bundle = make_bundle("shiba-inu", "柴犬初版");
        let validated = validate_reapet_bundle(&bundle).unwrap();
        save_validated_bundle_to_dir(&root, &validated).unwrap();

        // 模拟在 rename(target -> .bak) 之后、rename(.tmp -> target) 之前发生崩溃
        let dest = root.join("shiba-inu");
        let bak = root.join(".bak-shiba-inu-999-1");
        let tmp = root.join(".tmp-shiba-inu-999-1");
        let deleting = root.join(".deleting-old-pack-999-2");
        fs::rename(&dest, &bak).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("partial.bin"), b"half").unwrap();
        fs::create_dir_all(&deleting).unwrap();
        fs::write(deleting.join("trash.bin"), b"old").unwrap();

        // list_packs_in_dir 必须自动从 .bak 恢复完整旧包并清理 .tmp / .deleting
        let recovered = list_packs_in_dir(&root);
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].id, "shiba-inu");
        assert_eq!(recovered[0].name, "柴犬初版");
        assert!(dest.join(PET_MANIFEST_FILENAME).exists());
        assert!(!bak.exists());
        assert!(!tmp.exists());
        assert!(!deleting.exists());

        // 若 dest 已完整存在且有残留 .bak，恢复应清理过期 .bak 且保留新版 dest
        let v2 = validate_reapet_bundle(&make_bundle("shiba-inu", "柴犬新版")).unwrap();
        save_validated_bundle_to_dir(&root, &v2).unwrap();
        let stale_bak = root.join(".bak-shiba-inu-888-3");
        fs::create_dir_all(&stale_bak).unwrap();
        fs::write(
            stale_bak.join(PET_MANIFEST_FILENAME),
            fs::read(dest.join(PET_MANIFEST_FILENAME)).unwrap(),
        )
        .unwrap();

        let listed_v2 = list_packs_in_dir(&root);
        assert_eq!(listed_v2.len(), 1);
        assert_eq!(listed_v2[0].name, "柴犬新版");
        assert!(!stale_bak.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
