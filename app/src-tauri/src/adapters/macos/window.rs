//! macOS 窗口与托盘平台适配细节。

use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{ActivationPolicy, App, AppHandle, LogicalPosition, Monitor, WebviewWindow};

use crate::adapters::window_adapter::{compute_primary_center_logical_pos, WINDOW_H, WINDOW_W};
use crate::domain::error::AppError;
use crate::domain::settings::Settings;

pub(crate) const TRAY_PREFERS_TEMPLATED: bool = true;
pub(crate) const TRAY_MENU_ON_LEFT_CLICK: bool = true;
pub(crate) const TRAY_DEFAULT_USE_44: bool = true;

static RESTART_REQUESTED: AtomicBool = AtomicBool::new(false);

/// macOS 使用系统原生 template 着色，无需按深浅任务栏区分黑白 PNG。
pub(crate) fn tray_prefers_light_monochrome() -> bool {
    false
}

/// macOS 设为 Accessory（隐藏 Dock 图标，保留状态栏托盘）。
pub(crate) fn configure_app_policy(app: &mut App) {
    app.set_activation_policy(ActivationPolicy::Accessory);
}

/// Tao scales the macOS cursor by the primary monitor and the window by its own monitor.
pub(crate) fn cursor_scale(win: &WebviewWindow) -> Option<f64> {
    Some(win.primary_monitor().ok().flatten()?.scale_factor())
}

/// macOS 输入监听线程直接读取共享 Settings，无需主动启停底层钩子。
pub(crate) fn apply_input_settings(_app: &AppHandle, _settings: &Settings) -> Result<(), AppError> {
    Ok(())
}

/// macOS 使用全局逻辑点坐标居中到主显示器。
pub(crate) fn position_main_window_centered(
    win: &WebviewWindow,
    monitor: &Monitor,
) -> Result<(), AppError> {
    let mpos = monitor.position();
    let msize = monitor.size();
    let mscale = monitor.scale_factor();
    let win_logical = win
        .outer_size()
        .ok()
        .and_then(|sz| {
            win.scale_factor().ok().map(|ws| {
                let s = if ws > 0.0 && ws.is_finite() { ws } else { 1.0 };
                (f64::from(sz.width) / s, f64::from(sz.height) / s)
            })
        })
        .unwrap_or((WINDOW_W, WINDOW_H));
    let (x, y) = compute_primary_center_logical_pos(
        (mpos.x, mpos.y),
        (msize.width, msize.height),
        mscale,
        win_logical,
    );
    win.set_position(LogicalPosition::new(x, y))
        .map_err(|e| AppError::Window(e.to_string()))
}

/// 若当前可执行文件位于 `<App>.app/Contents/MacOS/<bin>`，解析返回 `<App>.app` 包路径；否则回退原路径。
pub(crate) fn resolve_macos_restart_target(exe_path: &Path) -> PathBuf {
    if let Some(macos_dir) = exe_path.parent() {
        if macos_dir.file_name().and_then(|s| s.to_str()) == Some("MacOS") {
            if let Some(contents_dir) = macos_dir.parent() {
                if contents_dir.file_name().and_then(|s| s.to_str()) == Some("Contents") {
                    if let Some(bundle_dir) = contents_dir.parent() {
                        if bundle_dir.extension().and_then(|s| s.to_str()) == Some("app") {
                            return bundle_dir.to_path_buf();
                        }
                    }
                }
            }
        }
    }
    exe_path.to_path_buf()
}

fn is_app_bundle(path: &Path) -> bool {
    path.extension().and_then(|s| s.to_str()) == Some("app")
}

fn ensure_executable_file(path: &Path, label: &str) -> Result<(), AppError> {
    let meta = std::fs::metadata(path)
        .map_err(|e| AppError::Window(format!("无法访问{label} {}: {e}", path.display())))?;
    if !meta.is_file() || (meta.permissions().mode() & 0o111) == 0 {
        return Err(AppError::Window(format!(
            "{label}不可执行: {}",
            path.display()
        )));
    }
    Ok(())
}

fn resolve_bundle_executable_name(info_plist: &Path) -> Result<String, AppError> {
    if !info_plist.is_file() {
        return Err(AppError::Window(format!(
            "应用包缺少 Info.plist: {}",
            info_plist.display()
        )));
    }
    let out = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleExecutable", "raw", "-o", "-"])
        .arg(info_plist)
        .output()
        .map_err(|e| AppError::Window(format!("无法调用 plutil 解析 Info.plist: {e}")))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(AppError::Window(format!(
            "Info.plist 缺少有效的 CFBundleExecutable: {}",
            stderr.trim()
        )));
    }
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if name.is_empty() || name.contains('/') || name.contains('\\') || name == "." || name == ".." {
        return Err(AppError::Window(format!(
            "Info.plist 中的 CFBundleExecutable 非法: {name}"
        )));
    }
    Ok(name)
}

fn validate_app_bundle_executable(bundle_dir: &Path) -> Result<(), AppError> {
    let macos_dir = bundle_dir.join("Contents").join("MacOS");
    if !macos_dir.is_dir() {
        return Err(AppError::Window(format!(
            "应用包缺少 Contents/MacOS 目录: {}",
            bundle_dir.display()
        )));
    }

    let info_plist = bundle_dir.join("Contents").join("Info.plist");
    let exec_name = resolve_bundle_executable_name(&info_plist)?;
    let exec_path = macos_dir.join(exec_name);
    ensure_executable_file(&exec_path, "应用包主可执行文件")
}

fn validate_restart_prerequisites(
    target: &Path,
    shell_path: &Path,
    open_path: &Path,
) -> Result<(), AppError> {
    if !target.exists() {
        return Err(AppError::Window(format!(
            "重启目标不存在: {}",
            target.display()
        )));
    }
    ensure_executable_file(shell_path, "脚本解释器")?;
    if is_app_bundle(target) {
        validate_app_bundle_executable(target)?;
        ensure_executable_file(open_path, "LaunchServices 启动器")?;
    } else {
        ensure_executable_file(target, "目标可执行文件")?;
    }
    Ok(())
}

/// macOS 脱离进程组延迟重启：先深度预检与加一次性受理锁，仅确认旧 PID 完全退出释放 single-instance 锁后再拉起新实例；超时直接 `exit 1` 放弃拉起并记录 syslog。
pub(crate) fn restart_app(app: &AppHandle) -> Result<(), AppError> {
    let exe =
        std::env::current_exe().map_err(|e| AppError::Window(format!("无法定位应用路径: {e}")))?;
    let target = resolve_macos_restart_target(&exe);
    let shell_path = Path::new("/bin/sh");
    let open_path = Path::new("/usr/bin/open");
    validate_restart_prerequisites(&target, shell_path, open_path)?;

    if RESTART_REQUESTED.swap(true, Ordering::AcqRel) {
        return Err(AppError::Window("应用已在重启中，请勿重复操作".into()));
    }

    let pid = std::process::id().to_string();
    let mode = if is_app_bundle(&target) {
        "bundle"
    } else {
        "binary"
    };

    // 确认旧 PID 退出后才短暂延时并拉起目标；等待超时直接 exit 1 不盲目撞锁，失败写 syslog
    let script = r#"pid="$1"; mode="$2"; target="$3"; i=0; while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 40 ]; do sleep 0.1; i=$((i+1)); done; if kill -0 "$pid" 2>/dev/null; then /usr/bin/logger -t rea-clack-pet "restart aborted: old pid $pid did not exit in time"; exit 1; fi; sleep 0.15; if [ "$mode" = "bundle" ]; then err=$(/usr/bin/open -n "$target" 2>&1 || /usr/bin/open "$target" 2>&1); rc=$?; else "$target" >/dev/null 2>&1 & child=$!; sleep 0.2; if kill -0 "$child" 2>/dev/null; then rc=0; else wait "$child"; rc=$?; if [ "$rc" -eq 0 ]; then rc=1; err="binary exited immediately"; else err="binary exited early ($rc)"; fi; fi; fi; if [ "$rc" -ne 0 ]; then /usr/bin/logger -t rea-clack-pet "restart launch failed ($rc): $err"; exit 1; fi"#;
    if let Err(err) = Command::new(shell_path)
        .arg("-c")
        .arg(script)
        .arg("sh")
        .arg(&pid)
        .arg(mode)
        .arg(&target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
    {
        RESTART_REQUESTED.store(false, Ordering::Release);
        return Err(AppError::Window(format!("启动重启守护脚本失败: {err}")));
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        // 留出短暂窗口让本次 IPC Ok(()) 返回前端展示提示；此后永不解锁 RESTART_REQUESTED
        std::thread::sleep(Duration::from_millis(120));
        app_handle.exit(0);
        std::thread::sleep(Duration::from_millis(800));
        std::process::exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_macos_restart_target_extracts_app_bundle_or_falls_back() {
        let bundled = Path::new("/Applications/REA Clack Pet.app/Contents/MacOS/rea-clack-pet");
        let resolved_bundle = resolve_macos_restart_target(bundled);
        assert_eq!(
            resolved_bundle,
            PathBuf::from("/Applications/REA Clack Pet.app")
        );
        assert!(is_app_bundle(&resolved_bundle));

        let dev_bin = Path::new("/Users/dev/target/debug/rea-clack-pet");
        let resolved_bin = resolve_macos_restart_target(dev_bin);
        assert_eq!(
            resolved_bin,
            PathBuf::from("/Users/dev/target/debug/rea-clack-pet")
        );
        assert!(!is_app_bundle(&resolved_bin));
    }

    #[test]
    fn validate_restart_prerequisites_checks_bundle_inner_binary_and_permissions() {
        let missing = Path::new("/nonexistent/REA Clack Pet.app");
        assert!(matches!(
            validate_restart_prerequisites(
                missing,
                Path::new("/bin/sh"),
                Path::new("/usr/bin/open")
            ),
            Err(AppError::Window(_))
        ));

        let base = std::env::temp_dir().join(format!("rea_restart_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let app_dir = base.join("TestPet.app");
        let contents = app_dir.join("Contents");
        let macos_dir = contents.join("MacOS");
        std::fs::create_dir_all(&macos_dir).unwrap();
        std::fs::write(
            contents.join("Info.plist"),
            r#"<plist><dict><key>CFBundleExecutable</key><string>rea-clack-pet</string></dict></plist>"#,
        )
        .unwrap();

        // 1. 缺少 Contents/MacOS/rea-clack-pet 时必须拒绝
        assert!(matches!(
            validate_restart_prerequisites(
                &app_dir,
                Path::new("/bin/sh"),
                Path::new("/usr/bin/open")
            ),
            Err(AppError::Window(_))
        ));

        // 2. 存在但无 +x 执行权限（0o644）时必须拒绝
        let bin_path = macos_dir.join("rea-clack-pet");
        std::fs::write(&bin_path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&bin_path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(matches!(
            validate_restart_prerequisites(
                &app_dir,
                Path::new("/bin/sh"),
                Path::new("/usr/bin/open")
            ),
            Err(AppError::Window(_))
        ));

        // 3. 赋予 +x 执行权限（0o755）后通过预检
        std::fs::set_permissions(&bin_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(validate_restart_prerequisites(
            &app_dir,
            Path::new("/bin/sh"),
            Path::new("/usr/bin/open")
        )
        .is_ok());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_app_bundle_executable_handles_binary_plist_without_decoy_fallback() {
        let base =
            std::env::temp_dir().join(format!("rea_binary_plist_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let app_dir = base.join("BinaryPlistPet.app");
        let contents = app_dir.join("Contents");
        let macos_dir = contents.join("MacOS");
        std::fs::create_dir_all(&macos_dir).unwrap();

        let plist_path = contents.join("Info.plist");
        std::fs::write(
            &plist_path,
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>rea-clack-pet</string></dict></plist>"#,
        )
        .unwrap();
        let convert = Command::new("/usr/bin/plutil")
            .args(["-convert", "binary1"])
            .arg(&plist_path)
            .output()
            .unwrap();
        assert!(convert.status.success(), "plutil binary1 转换应成功");

        // 放置同名以外的诱饵可执行文件 decoy，缺失主可执行文件 rea-clack-pet 时必须拒绝
        let decoy = macos_dir.join("decoy");
        std::fs::write(&decoy, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&decoy, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(
            validate_app_bundle_executable(&app_dir),
            Err(AppError::Window(_))
        ));

        // 补齐 binary Info.plist 指定的真实主可执行文件后通过校验
        let real_bin = macos_dir.join("rea-clack-pet");
        std::fs::write(&real_bin, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&real_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(validate_app_bundle_executable(&app_dir).is_ok());

        let _ = std::fs::remove_dir_all(&base);
    }
}
