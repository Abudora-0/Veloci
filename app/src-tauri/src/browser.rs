//! Downloads from the browser extension (see /extension). The browser starts
//! veloci.exe as a one-shot native messaging host, which saves what it was sent
//! to an inbox file and launches the app again so a running window takes it.
//! The file keeps cookies off the command line.
//!
//! The extension also says hello through the host, so the app knows it is in
//! place, and so a newer copy installed with the app gets loaded.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::engine::emit_or_log;

const HOST_NAME: &str = "com.veloci.app";
// Derived from the "key" in extension/manifest.json.
const EXTENSION_ID: &str = "lkppgihiegfgeopklempoajfenlmihdk";
const ORIGIN_PREFIX: &str = "chrome-extension://";
const JOB_FLAG: &str = "--job";
const MAX_URL_LEN: usize = 8192;
const MAX_ITEMS: usize = 2000;
const MAX_MESSAGE_LEN: usize = 16 * 1024 * 1024;

/// Jobs waiting for the frontend to pick them up.
#[derive(Default)]
pub struct PendingJobs(Mutex<Vec<Value>>);

impl PendingJobs {
    fn push(&self, job: Value) {
        if let Ok(mut jobs) = self.0.lock() {
            jobs.push(job);
        }
    }
}

/// The job this process was started with. Only call this once single-instance
/// has let us through: reading a job removes it, and a second launch has to
/// leave it for the running app.
pub fn take_launch_job(app: &AppHandle) {
    let args: Vec<String> = std::env::args().collect();
    if let Some(job) = job_in(&args) {
        app.state::<PendingJobs>().push(job);
    }
}

// Same folder as Tauri's app_local_data_dir, which isn't available to the host.
fn data_dir() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("com.veloci.app"))
}

fn inbox() -> Option<PathBuf> {
    Some(data_dir()?.join("inbox"))
}

// The extension folder sits beside the installed app.
fn shipped_extension() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../extension");
    #[cfg(not(debug_assertions))]
    let dir = std::env::current_exe().ok()?.parent()?.join("extension");
    Some(dir)
}

fn read_json(path: Option<PathBuf>) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path?).ok()?).ok()
}

pub(crate) fn is_web(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && url.len() <= MAX_URL_LEN
        && !url.contains(char::is_control)
}

fn check_job(job: &Value) -> Result<(), String> {
    let items = job["items"].as_array().ok_or("Nothing to download.")?;
    if items.is_empty() || items.len() > MAX_ITEMS {
        return Err(format!("Send between 1 and {MAX_ITEMS} links at a time."));
    }
    if !items.iter().all(|item| item["url"].as_str().is_some_and(is_web)) {
        return Err("Veloci can only download http and https links.".into());
    }
    Ok(())
}

/// Reads and removes the job named on the command line. Only files in the inbox
/// are accepted.
fn job_in(args: &[String]) -> Option<Value> {
    let flag = args.iter().position(|arg| arg == JOB_FLAG)?;
    let name = Path::new(args.get(flag + 1)?).file_name()?;
    let path = inbox()?.join(name);
    let bytes = std::fs::read(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let job: Value = serde_json::from_slice(&bytes).ok()?;
    check_job(&job).ok().map(|()| job)
}

#[tauri::command]
pub fn take_jobs(pending: State<PendingJobs>) -> Vec<Value> {
    pending.0.lock().map(|mut jobs| std::mem::take(&mut *jobs)).unwrap_or_default()
}

#[tauri::command]
pub fn default_download_dir(app: AppHandle) -> Result<PathBuf, String> {
    app.path().download_dir().map_err(|err| err.to_string())
}

/// The extension that was installed with the app, for "Load unpacked".
#[tauri::command]
pub fn extension_dir() -> Result<PathBuf, String> {
    let dir = shipped_extension().ok_or("The app's folder couldn't be found.")?;
    dir.canonicalize()
        // Explorer doesn't take the \\?\ form that canonicalize returns.
        .map(|path| PathBuf::from(path.to_string_lossy().trim_start_matches(r"\\?\")))
        .map_err(|err| format!("{}: {err}", dir.display()))
}

/// Which browsers have said hello: {"edge": {"version": "0.4.1", "seen": 1700000000}}
#[tauri::command]
pub fn extension_status() -> Value {
    read_json(data_dir().map(|dir| dir.join("extension.json"))).unwrap_or_else(|| json!({}))
}

// (id, name, program, where it keeps its extensions)
const BROWSERS: [(&str, &str, &str, &str); 3] = [
    ("chrome", "Chrome", "chrome.exe", "chrome://extensions"),
    ("edge", "Edge", "msedge.exe", "edge://extensions"),
    ("brave", "Brave", "brave.exe", "brave://extensions"),
];

#[cfg(windows)]
fn program_path(program: &str) -> Option<PathBuf> {
    use winreg::{enums::*, RegKey};

    let key = format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{program}");
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().find_map(|hive| {
        let path: String = RegKey::predef(hive).open_subkey(&key).ok()?.get_value("").ok()?;
        let path = PathBuf::from(path.trim_matches('"'));
        path.is_file().then_some(path)
    })
}

#[cfg(not(windows))]
fn program_path(_program: &str) -> Option<PathBuf> {
    None
}

/// The browsers on this PC that can take the extension.
#[tauri::command]
pub fn browsers() -> Vec<Value> {
    BROWSERS
        .iter()
        .filter(|(_, _, program, _)| program_path(program).is_some())
        .map(|(id, name, _, page)| json!({ "id": id, "name": name, "page": page }))
        .collect()
}

/// Brings up a browser window. Browsers don't let another program open their
/// extensions page, so the user pastes that address.
#[tauri::command]
pub fn open_browser(id: String) -> Result<(), String> {
    let path = BROWSERS
        .iter()
        .find(|browser| browser.0 == id)
        .and_then(|browser| program_path(browser.2))
        .ok_or("That browser isn't installed.")?;
    Command::new(path).spawn().map(drop).map_err(|err| err.to_string())
}

/// Notes that a browser has the extension, and says which version the app ships.
fn greet(version: &str, browser: &str) -> Value {
    let browser = BROWSERS.iter().find(|known| known.0 == browser).map_or("chrome", |known| known.0);
    if let Some(dir) = data_dir() {
        let mut status = extension_status();
        let seen = SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_secs()).unwrap_or_default();
        status[browser] = json!({ "version": version.chars().take(20).collect::<String>(), "seen": seen });
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("extension.json"), status.to_string());
    }
    let shipped = read_json(shipped_extension().map(|dir| dir.join("manifest.json")));
    json!({ "ok": true, "extension": shipped.as_ref().and_then(|manifest| manifest["version"].as_str()) })
}

pub fn on_second_launch(app: &AppHandle, args: &[String]) {
    let job = job_in(args);
    // Only a link that needs a decision may pull the user out of the browser.
    if !job.as_ref().is_some_and(|job| job["start"] == true || job["later"] == true) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    let Some(job) = job else { return };
    app.state::<PendingJobs>().push(job);
    emit_or_log(app, "browser-job", ());
}

/// Returns true if the browser started this process as its native messaging
/// host, in which case the app itself must not start.
pub fn serve_native_host() -> bool {
    // Browsers pass the calling extension's origin as the first argument.
    let from_browser = std::env::args()
        .nth(1)
        .is_some_and(|arg| arg.starts_with(ORIGIN_PREFIX));
    if !from_browser {
        return false;
    }
    let reply = read_message(io::stdin().lock())
        .and_then(|message| answer(&message))
        .unwrap_or_else(|error| json!({ "ok": false, "error": error }));
    let _ = write_message(io::stdout().lock(), &reply);
    true
}

fn answer(message: &Value) -> Result<Value, String> {
    if let Some(version) = message["hello"].as_str() {
        return Ok(greet(version, message["browser"].as_str().unwrap_or_default()));
    }
    check_job(message)?;
    launch(message).map_err(|err| format!("Couldn't start Veloci: {err}"))?;
    Ok(json!({ "ok": true }))
}

// Native messaging frames are a native-endian u32 length followed by JSON.
fn read_message(mut input: impl Read) -> Result<Value, String> {
    let mut length = [0; 4];
    input.read_exact(&mut length).map_err(|err| err.to_string())?;
    let length = u32::from_ne_bytes(length) as usize;
    if length > MAX_MESSAGE_LEN {
        return Err("Too much to send at once.".into());
    }
    let mut body = vec![0; length];
    input.read_exact(&mut body).map_err(|err| err.to_string())?;
    serde_json::from_slice(&body).map_err(|err| err.to_string())
}

fn write_message(mut output: impl Write, message: &Value) -> io::Result<()> {
    let body = serde_json::to_vec(message)?;
    output.write_all(&(body.len() as u32).to_ne_bytes())?;
    output.write_all(&body)?;
    output.flush()
}

fn save(job: &Value) -> io::Result<PathBuf> {
    let dir = inbox().ok_or_else(|| io::Error::other("LOCALAPPDATA is not set"))?;
    std::fs::create_dir_all(&dir)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_nanos())
        .unwrap_or_default();
    let path = dir.join(format!("{stamp}-{}.json", std::process::id()));
    std::fs::write(&path, serde_json::to_vec(job)?)?;
    Ok(path)
}

fn launch(job: &Value) -> io::Result<()> {
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg(JOB_FLAG)
        .arg(save(job)?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
        use windows_sys::Win32::System::Console::{
            GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
        };
        use windows_sys::Win32::System::Threading::CREATE_BREAKAWAY_FROM_JOB;

        // Otherwise the app holds the browser's pipes open for as long as it runs.
        for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            unsafe { SetHandleInformation(GetStdHandle(id), HANDLE_FLAG_INHERIT, 0) };
        }

        // The app has to outlive the browser's job object for this host.
        command.creation_flags(CREATE_BREAKAWAY_FROM_JOB);
        if command.spawn().is_ok() {
            return Ok(());
        }
        // That job forbids breaking away.
        command.creation_flags(0);
    }

    command.spawn().map(drop)
}

/// Tells Chrome and Edge where the host is. Rewritten on every start, so it
/// follows the app when it is moved or updated.
#[cfg(windows)]
pub fn register(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    let dir = app.path().app_local_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let manifest = dir.join("native-messaging.json");
    let contents = json!({
        "name": HOST_NAME,
        "description": "Veloci",
        "path": std::env::current_exe()?,
        "type": "stdio",
        "allowed_origins": [format!("{ORIGIN_PREFIX}{EXTENSION_ID}/")],
    });
    std::fs::write(&manifest, serde_json::to_vec_pretty(&contents)?)?;

    let user = RegKey::predef(HKEY_CURRENT_USER);
    for browser in [r"Software\Google\Chrome", r"Software\Microsoft\Edge"] {
        let (key, _) = user.create_subkey(format!(r"{browser}\NativeMessagingHosts\{HOST_NAME}"))?;
        key.set_value("", &manifest.as_os_str())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_job(input: &[u8]) -> Result<Value, String> {
        let message = read_message(input)?;
        check_job(&message).map(|()| message)
    }

    fn frame(json: &str) -> Vec<u8> {
        let mut bytes = (json.len() as u32).to_ne_bytes().to_vec();
        bytes.extend_from_slice(json.as_bytes());
        bytes
    }

    #[test]
    fn reads_web_links() {
        let message = frame(r#"{"items":[{"url":"https://example.com/a?b=1|2"}],"start":true}"#);
        let job = read_job(&message[..]).unwrap();
        assert_eq!(job["items"][0]["url"], "https://example.com/a?b=1|2");
    }

    #[test]
    fn rejects_everything_else() {
        for json in [
            r#"{"items":[{"url":"file:///C:/secret"}]}"#,
            r#"{"items":[{"url":"--job"}]}"#,
            r#"{"items":[{"url":"https://a\nb"}]}"#,
            r#"{"items":[{"url":"https://ok.example"},{}]}"#,
            r#"{"items":[]}"#,
            r#"{}"#,
            "not json",
        ] {
            assert!(read_job(&frame(json)[..]).is_err(), "{json}");
        }
        assert!(read_job(&u32::MAX.to_ne_bytes()[..]).is_err());
    }
}
