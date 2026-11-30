//! 文件系统设置存储适配器：安全原子写盘（绝不先删旧文件）与损坏文件备份自愈。

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::domain::error::AppError;
use crate::domain::settings::Settings;
use crate::providers::SettingsStore;

pub(crate) struct FsSettingsStore {
    app: AppHandle,
}

impl FsSettingsStore {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    fn settings_path(&self) -> Option<PathBuf> {
        self.app
            .path()
            .app_config_dir()
            .ok()
            .map(|d| d.join("settings.json"))
    }
}

impl SettingsStore for FsSettingsStore {
    fn load(&self) -> Settings {
        let Some(path) = self.settings_path() else {
            return Settings::default();
        };
        load_from_path(&path)
    }

    fn save(&self, settings: &Settings) -> Result<(), AppError> {
        let Some(path) = self.settings_path() else {
            return Err(AppError::Persistence("无法解析配置目录".into()));
        };
        save_to_path(&path, settings)
    }
}

pub(crate) fn load_from_path(path: &Path) -> Settings {
    match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<Settings>(&text) {
            Ok(s) => Settings::sanitize(s),
            Err(e) => {
                log::error!("settings.json 解析失败({e}),回落默认值");
                let backup = path.with_extension("json.corrupt");
                let _ = std::fs::rename(path, backup);
                Settings::default()
            }
        },
        Err(_) => Settings::default(), // 首次运行
    }
}

pub(crate) fn save_to_path(path: &Path, settings: &Settings) -> Result<(), AppError> {
    save_to_path_with_replacer(path, settings, replace_file_atomically)
}

fn save_to_path_with_replacer<F>(
    path: &Path,
    settings: &Settings,
    replacer: F,
) -> Result<(), AppError>
where
    F: FnOnce(&Path, &Path) -> std::io::Result<()>,
{
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::Persistence(e.to_string()))?;
    }
    let json =
        serde_json::to_string_pretty(settings).map_err(|e| AppError::Persistence(e.to_string()))?;
    let tmp = path.with_extension("json.tmp");

    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Persistence(err.to_string()));
    }

    if let Err(err) = replacer(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Persistence(err.to_string()));
    }
    Ok(())
}

#[cfg(unix)]
fn replace_file_atomically(tmp: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::rename(tmp, target)
}

#[cfg(windows)]
fn replace_file_atomically(tmp: &Path, target: &Path) -> std::io::Result<()> {
    use std::iter::once;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let tmp_w: Vec<u16> = tmp.as_os_str().encode_wide().chain(once(0)).collect();
    let target_w: Vec<u16> = target.as_os_str().encode_wide().chain(once(0)).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(tmp_w.as_ptr()),
            PCWSTR(target_w.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
        .map_err(std::io::Error::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("rea_clack_pet_{}_{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn load_recovers_from_corrupt_json_with_backup() {
        let dir = temp_dir("corrupt_recover");
        let path = dir.join("settings.json");

        std::fs::write(&path, "{not valid json").unwrap();
        let loaded = load_from_path(&path);
        assert_eq!(loaded, Settings::default());
        assert!(path.with_extension("json.corrupt").exists());
        assert!(!path.exists());

        let custom = Settings {
            paused: true,
            scale: 1.25,
            ..Settings::default()
        };
        save_to_path(&path, &custom).unwrap();
        let reloaded = load_from_path(&path);
        assert!(reloaded.paused);
        assert!((reloaded.scale - 1.25).abs() < 1e-9);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_overwrites_existing_atomically_and_preserves_old_on_failure() {
        let dir = temp_dir("atomic_save");
        let path = dir.join("settings.json");

        let initial = Settings {
            breed: "black".into(),
            paused: false,
            ..Settings::default()
        };
        save_to_path(&path, &initial).unwrap();
        assert!(!path.with_extension("json.tmp").exists());

        let updated = Settings {
            breed: "siamese".into(),
            paused: true,
            ..Settings::default()
        };
        save_to_path(&path, &updated).unwrap();
        assert!(!path.with_extension("json.tmp").exists());
        assert_eq!(load_from_path(&path).breed, "siamese");

        // 模拟替换步骤失败：必须清理 .tmp，且原有 settings.json 内容完好无损
        let next = Settings {
            breed: "bingo".into(),
            paused: false,
            ..Settings::default()
        };
        let err = save_to_path_with_replacer(&path, &next, |_tmp, _target| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "simulated replace failure",
            ))
        })
        .expect_err("replace failure must return Err");
        assert!(matches!(err, AppError::Persistence(_)));
        assert!(!path.with_extension("json.tmp").exists());

        let preserved = load_from_path(&path);
        assert_eq!(preserved.breed, "siamese");
        assert!(preserved.paused);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
