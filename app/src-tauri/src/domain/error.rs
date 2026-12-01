//! 领域稳定错误枚举：隔离底层 SDK / I/O 错误细节。

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AppError {
    InvalidInput(String),
    Validation(String),
    Persistence(String),
    Notification(String),
    Window(String),
    Permission(String),
    Tray(String),
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(msg)
            | Self::Validation(msg)
            | Self::Persistence(msg)
            | Self::Notification(msg)
            | Self::Window(msg)
            | Self::Permission(msg)
            | Self::Tray(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for AppError {}

impl From<AppError> for String {
    fn from(err: AppError) -> Self {
        err.to_string()
    }
}
