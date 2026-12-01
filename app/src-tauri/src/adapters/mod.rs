pub(crate) mod fs_pet_pack_store;
pub(crate) mod fs_settings_store;
#[cfg(target_os = "macos")]
pub(crate) mod macos;
pub(crate) mod settings_window_adapter;
pub(crate) mod tauri_runtime;
pub(crate) mod tray_adapter;
pub(crate) mod window_adapter;
#[cfg(windows)]
pub(crate) mod windows;

#[cfg(target_os = "macos")]
pub(crate) use macos as platform;
#[cfg(windows)]
pub(crate) use windows as platform;
