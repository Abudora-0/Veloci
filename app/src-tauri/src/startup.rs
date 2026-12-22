//! "Start Veloci when Windows starts": a value under the user's Run key.

use tauri::{AppHandle, Manager};

const MINIMIZED_FLAG: &str = "--minimized";

/// Windows started us, so stay out of the way.
pub fn minimize_if_asked(app: &AppHandle) {
    if std::env::args().any(|arg| arg == MINIMIZED_FLAG) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.minimize();
        }
    }
}

#[cfg(windows)]
mod run_key {
    use winreg::{enums::*, RegKey};

    const PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const NAME: &str = "Veloci";

    pub fn exists() -> bool {
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(PATH)
            .and_then(|key| key.get_value::<String, _>(NAME))
            .is_ok()
    }

    pub fn write(on: bool) -> std::io::Result<()> {
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(PATH)?;
        if on {
            let exe = std::env::current_exe()?;
            return key.set_value(NAME, &format!("\"{}\" {}", exe.display(), super::MINIMIZED_FLAG));
        }
        match key.delete_value(NAME) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        }
    }
}

#[tauri::command]
pub fn starts_with_windows() -> bool {
    #[cfg(windows)]
    return run_key::exists();
    #[cfg(not(windows))]
    false
}

#[tauri::command]
pub fn set_start_with_windows(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    return run_key::write(on).map_err(|err| err.to_string());
    #[cfg(not(windows))]
    Err(format!("Not available on this system ({on})."))
}
