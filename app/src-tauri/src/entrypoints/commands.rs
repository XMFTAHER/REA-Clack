//! 薄 Tauri 命令入口层：仅接收参数并委托给 AppRuntime / Pipelines。

use serde::Serialize;
use tauri::State;

use crate::composition::AppRuntime;
use crate::domain::input::{HitRegion, InputFrame};
use crate::domain::pet_pack::{PetPackSummary, ReapetBundleV1};
use crate::domain::settings::{VersionedSettings, APP_VERSION};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStateView {
    pub settings: VersionedSettings,
    pub input: InputFrame,
    pub version: String,
    pub visible: bool,
}

/// get_state: 主窗启动时拉取(带单调版本的设置 + 最新输入帧快照 + 版本 + 初始可见性)
#[tauri::command]
pub(crate) fn get_state(runtime: State<'_, AppRuntime>) -> AppStateView {
    let snap = runtime.settings.get_snapshot();
    AppStateView {
        settings: snap.settings,
        input: snap.input,
        version: snap.version,
        visible: snap.visible,
    }
}

/// get_settings_state: 设置窗口启动时拉取
#[tauri::command]
pub(crate) fn get_settings_state(runtime: State<'_, AppRuntime>) -> AppStateView {
    get_state(runtime)
}

/// update_settings: 合并校验 → 持久化 → 广播 pet-settings
#[tauri::command]
pub(crate) fn update_settings(
    runtime: State<'_, AppRuntime>,
    patch: serde_json::Value,
) -> Result<VersionedSettings, String> {
    runtime
        .settings
        .update_settings(&patch)
        .map_err(String::from)
}

/// open_settings: 打开(或聚焦)设置窗口
#[tauri::command]
pub(crate) fn open_settings(runtime: State<'_, AppRuntime>) -> Result<bool, String> {
    runtime.window.open_settings().map_err(String::from)
}

/// set_tray_status: 按状态名切换 Bingo 托盘图标
#[tauri::command]
pub(crate) fn set_tray_status(
    runtime: State<'_, AppRuntime>,
    status: String,
) -> Result<(), String> {
    runtime
        .settings
        .set_tray_status(&status)
        .map_err(String::from)
}

/// request_input_permission: 异步触发输入监控权限请求并在必要时兜底打开隐私设置，不阻塞主命令线程
#[tauri::command]
pub(crate) async fn request_input_permission(
    runtime: State<'_, AppRuntime>,
) -> Result<InputFrame, String> {
    let perm = runtime.permission.clone();
    tauri::async_runtime::spawn_blocking(move || perm.request_input_monitoring())
        .await
        .map_err(|e| format!("异步执行授权请求失败: {e}"))?
        .map_err(String::from)
}

/// open_privacy_settings: 异步打开系统设置 → 隐私与安全性 → 输入监控，不阻塞主命令线程
#[tauri::command]
pub(crate) async fn open_privacy_settings(runtime: State<'_, AppRuntime>) -> Result<(), String> {
    let perm = runtime.permission.clone();
    tauri::async_runtime::spawn_blocking(move || perm.open_privacy_settings())
        .await
        .map_err(|e| format!("异步打开系统隐私设置失败: {e}"))?
        .map_err(String::from)
}

/// quit_app: 退出应用
#[tauri::command]
pub(crate) fn quit_app(runtime: State<'_, AppRuntime>) {
    runtime.lifecycle.quit();
}

/// restart_app: 权限授权或配置更新后一键重启应用
#[tauri::command]
pub(crate) fn restart_app(runtime: State<'_, AppRuntime>) -> Result<(), String> {
    runtime.lifecycle.restart().map_err(String::from)
}

/// app_version: 诊断用
#[tauri::command]
pub(crate) fn app_version() -> String {
    APP_VERSION.into()
}

/// main_window_visible: 主窗口可见性查询
#[tauri::command]
pub(crate) fn main_window_visible(runtime: State<'_, AppRuntime>) -> Result<bool, String> {
    runtime.window.is_main_visible().map_err(String::from)
}

/// set_hit_regions: 前端上报命中区域(逻辑坐标)
#[tauri::command]
pub(crate) fn set_hit_regions(runtime: State<'_, AppRuntime>, regions: Vec<HitRegion>) {
    runtime.window.set_hit_regions(regions);
}

/// begin_drag: 启动系统级窗口拖动
#[tauri::command]
pub(crate) fn begin_drag(runtime: State<'_, AppRuntime>) -> Result<(), String> {
    runtime.window.begin_drag().map_err(String::from)
}

/// reset_position: 把桌宠移回主显示器可见区域(居中)
#[tauri::command]
pub(crate) fn reset_position(runtime: State<'_, AppRuntime>) -> Result<(), String> {
    runtime.window.reset_position().map_err(String::from)
}

/// reset_window_bounds: 按物理像素重设窗口尺寸
#[tauri::command]
pub(crate) fn reset_window_bounds(
    runtime: State<'_, AppRuntime>,
    width: f64,
    height: f64,
) -> Result<String, String> {
    runtime
        .window
        .reset_window_bounds(width, height)
        .map(|()| String::new())
        .map_err(String::from)
}

/// list_pet_packs: 列出所有已安装的用户宠物包
#[tauri::command]
pub(crate) async fn list_pet_packs(
    runtime: State<'_, AppRuntime>,
) -> Result<Vec<PetPackSummary>, String> {
    let pipeline = runtime.pet_pack.clone();
    tauri::async_runtime::spawn_blocking(move || pipeline.list_pet_packs())
        .await
        .map_err(|e| format!("异步读取宠物包列表失败: {e}"))
}

/// read_pet_pack: 读取指定用户宠物包的完整 .reapet 包数据
#[tauri::command]
pub(crate) async fn read_pet_pack(
    runtime: State<'_, AppRuntime>,
    id: String,
) -> Result<ReapetBundleV1, String> {
    let pipeline = runtime.pet_pack.clone();
    tauri::async_runtime::spawn_blocking(move || pipeline.read_pet_pack(&id))
        .await
        .map_err(|e| format!("异步读取宠物包失败: {e}"))?
        .map_err(String::from)
}

/// import_pet_pack: 校验并导入 .reapet 宠物包
#[tauri::command]
pub(crate) async fn import_pet_pack(
    runtime: State<'_, AppRuntime>,
    bundle: ReapetBundleV1,
) -> Result<PetPackSummary, String> {
    let pipeline = runtime.pet_pack.clone();
    tauri::async_runtime::spawn_blocking(move || pipeline.import_pet_pack(&bundle))
        .await
        .map_err(|e| format!("异步导入宠物包失败: {e}"))?
        .map_err(String::from)
}

/// export_pet_pack: 导出指定用户宠物包为 ReapetBundleV1
#[tauri::command]
pub(crate) async fn export_pet_pack(
    runtime: State<'_, AppRuntime>,
    id: String,
) -> Result<ReapetBundleV1, String> {
    let pipeline = runtime.pet_pack.clone();
    tauri::async_runtime::spawn_blocking(move || pipeline.export_pet_pack(&id))
        .await
        .map_err(|e| format!("异步导出宠物包失败: {e}"))?
        .map_err(String::from)
}

/// delete_pet_pack: 删除指定用户宠物包（若当前正在使用则自动回落至 bingo）
#[tauri::command]
pub(crate) async fn delete_pet_pack(
    runtime: State<'_, AppRuntime>,
    id: String,
) -> Result<(), String> {
    let pipeline = runtime.pet_pack.clone();
    tauri::async_runtime::spawn_blocking(move || pipeline.delete_pet_pack(&id))
        .await
        .map_err(|e| format!("异步删除宠物包失败: {e}"))?
        .map_err(String::from)
}
