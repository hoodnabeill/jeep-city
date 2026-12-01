// No console window behind the app in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri_plugin_updater::UpdaterExt;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app = app.handle().clone();
            // A failed check (no internet, GitHub down) just leaves this version running.
            tauri::async_runtime::spawn(async move { let _ = update(app).await; });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Jeep City");
}

/// On launch, before anyone starts working: if GitHub has a newer version signed with the shop's key, download it
/// and install it. The installer closes this window, shows its progress bar and opens the new version.
async fn update(app: tauri::AppHandle) -> tauri_plugin_updater::Result<()> {
    if let Some(update) = app.updater()?.check().await? {
        update.download_and_install(|_, _| {}, || {}).await?;
        app.restart();
    }
    Ok(())
}
