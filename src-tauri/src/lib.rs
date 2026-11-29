mod ble;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // The upload tab picks a file with the dialog and reads it again later with the fs plugin.
        // The dialog adds each picked file to the fs scope, and persisted-scope (which must come
        // after fs) keeps those files readable after a restart, without opening up the disk.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .setup(|app| {
            ble::init(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ble::ble_start_scan,
            ble::ble_stop_scan,
            ble::ble_connect,
            ble::ble_disconnect,
            ble::ble_write,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
