// Capabilities live in capabilities/default.json (reveal-item-in-dir is
// granted there for the per-row "Show file in folder" action).
mod browser;
mod desktop;
mod engine;
mod secrets;
mod startup;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if browser::serve_native_host() {
        return;
    }

    tauri::Builder::default()
        // Has to be the first plugin, so a second launch exits before anything else.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            browser::on_second_launch(app, &args)
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(browser::PendingJobs::default())
        .invoke_handler(tauri::generate_handler![
            engine::send_engine_command,
            browser::take_jobs,
            browser::default_download_dir,
            browser::extension_dir,
            browser::extension_status,
            browser::browsers,
            browser::open_browser,
            startup::starts_with_windows,
            startup::set_start_with_windows,
            desktop::set_desktop_options,
            desktop::power,
            desktop::recycle,
            secrets::protect,
            secrets::unprotect
        ])
        .on_window_event(desktop::on_window_event)
        .setup(|app| {
            startup::minimize_if_asked(app.handle());
            browser::take_launch_job(app.handle());
            engine::start(app.handle());
            desktop::tray(app.handle())?;
            desktop::watch_clipboard(app.handle());
            #[cfg(windows)]
            if let Err(err) = browser::register(app.handle()) {
                eprintln!("failed to register the browser extension host: {err}");
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
