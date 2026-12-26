//! What a download manager needs from the desktop: the tray, power actions when
//! the queue finishes, the Recycle Bin and watching the clipboard.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Window, WindowEvent};

use crate::browser::is_web;
use crate::engine::emit_or_log;

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);
static WATCH_CLIPBOARD: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn set_desktop_options(close_to_tray: bool, watch_clipboard: bool) {
    CLOSE_TO_TRAY.store(close_to_tray, Ordering::Relaxed);
    WATCH_CLIPBOARD.store(watch_clipboard, Ordering::Relaxed);
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if CLOSE_TO_TRAY.load(Ordering::Relaxed) {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

pub fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Veloci", true, None::<&str>)?;
    let add = MenuItem::with_id(app, "add", "Add link", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause all", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "Exit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &add, &pause, &exit])?;

    let mut tray = TrayIconBuilder::new()
        .tooltip("Veloci")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "add" => {
                show(app);
                emit_or_log(app, "tray", "add");
            }
            "pause" => emit_or_log(app, "tray", "pause"),
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Sends a copied link to the window while the setting is on. Nothing else on
/// the clipboard leaves this thread.
pub fn watch_clipboard(app: &AppHandle) {
    #[cfg(windows)]
    {
        let app = app.clone();
        std::thread::spawn(move || {
            use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
            let mut seen = unsafe { GetClipboardSequenceNumber() };
            loop {
                std::thread::sleep(Duration::from_millis(700));
                let now = unsafe { GetClipboardSequenceNumber() };
                if now == seen {
                    continue;
                }
                seen = now;
                if !WATCH_CLIPBOARD.load(Ordering::Relaxed) {
                    continue;
                }
                if let Some(text) = clipboard_text() {
                    let link = text.trim();
                    if is_web(link) && !link.contains(' ') {
                        emit_or_log(&app, "clipboard-link", link.to_string());
                    }
                }
            }
        });
    }
}

#[cfg(windows)]
fn clipboard_text() -> Option<String> {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;
    const LONGEST: usize = 8192;

    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return None;
        }
        let data = GetClipboardData(CF_UNICODETEXT);
        let start = if data.is_null() { std::ptr::null() } else { GlobalLock(data) as *const u16 };
        let text = (!start.is_null()).then(|| {
            let room = (GlobalSize(data) / 2).min(LONGEST);
            let units = std::slice::from_raw_parts(start, room);
            let end = units.iter().position(|&unit| unit == 0).unwrap_or(room);
            let text = String::from_utf16_lossy(&units[..end]);
            GlobalUnlock(data);
            text
        });
        CloseClipboard();
        text
    }
}

/// What the user asked to happen once everything has downloaded.
#[tauri::command]
pub fn power(app: AppHandle, action: String) -> Result<(), String> {
    match action.as_str() {
        "exit" => app.exit(0),
        #[cfg(windows)]
        "shutdown" => {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
            // No /f: a program with unsaved work may still hold the shutdown.
            std::process::Command::new("shutdown")
                .args(["/s", "/t", "0"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|err| err.to_string())?;
        }
        #[cfg(windows)]
        "sleep" | "hibernate" => {
            use windows_sys::Win32::System::Power::SetSuspendState;
            if !unsafe { SetSuspendState(action == "hibernate", false, false) } {
                return Err(std::io::Error::last_os_error().to_string());
            }
        }
        other => return Err(format!("Unknown action: {other}")),
    }
    Ok(())
}

/// Moves finished downloads to the Recycle Bin.
#[tauri::command]
pub fn recycle(paths: Vec<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING,
            FO_DELETE, SHFILEOPSTRUCTW,
        };

        // Full paths only, each ended by a zero, with one more after the last.
        let mut from: Vec<u16> = Vec::new();
        for path in paths.iter().filter(|p| std::path::Path::new(p).is_absolute() && std::path::Path::new(p).exists()) {
            from.extend(path.replace('/', "\\").encode_utf16());
            from.push(0);
        }
        if from.is_empty() {
            return Ok(());
        }
        from.push(0);
        let mut operation: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
        operation.wFunc = FO_DELETE;
        operation.pFrom = from.as_ptr();
        // Where there is no Recycle Bin, Windows asks before deleting for good.
        operation.fFlags =
            (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING) as u16;
        match unsafe { SHFileOperationW(&mut operation) } {
            0 => Ok(()),
            code => Err(format!("Windows couldn't delete it (code {code}). Is the file open?")),
        }
    }
    #[cfg(not(windows))]
    Err(format!("Not available on this system ({paths:?})."))
}
