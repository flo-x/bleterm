//! Tauri commands and events over the shared BLE bridge (`bleterm-ble`).
//!
//! It only moves bytes: all DashIO protocol logic lives in the TypeScript core.

use bleterm_ble::{BleEvent, Bridge, LinkInfo, WriteReport};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT_DEVICE: &str = "ble:device";
pub const EVENT_DATA: &str = "ble:data";
pub const EVENT_DISCONNECTED: &str = "ble:disconnected";

pub struct BleState(Bridge);

#[derive(Serialize, Clone)]
struct DataEvent {
    bytes: Vec<u8>,
}

#[derive(Serialize, Clone)]
struct DisconnectedEvent {
    id: String,
}

/// Creates the bridge and forwards its events to the window.
pub fn init(app: &AppHandle) {
    let (bridge, mut events) = Bridge::new();
    app.manage(BleState(bridge));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(emitted) = events.recv().await {
            let _ = match emitted.event {
                BleEvent::Device(device) => app.emit(EVENT_DEVICE, device),
                BleEvent::Data(bytes) => app.emit(EVENT_DATA, DataEvent { bytes }),
                BleEvent::Disconnected { id } => app.emit(EVENT_DISCONNECTED, DisconnectedEvent { id }),
            };
        }
    });
}

#[tauri::command]
pub async fn ble_start_scan(state: State<'_, BleState>) -> Result<(), String> {
    state.0.start_scan().await
}

#[tauri::command]
pub async fn ble_stop_scan(state: State<'_, BleState>) -> Result<(), String> {
    state.0.stop_scan().await
}

#[tauri::command]
pub async fn ble_connect(state: State<'_, BleState>, id: String) -> Result<LinkInfo, String> {
    state.0.connect(id).await
}

#[tauri::command]
pub async fn ble_disconnect(state: State<'_, BleState>) -> Result<(), String> {
    state.0.disconnect().await
}

#[tauri::command]
pub async fn ble_write(
    state: State<'_, BleState>,
    bytes: Vec<u8>,
    chunk_size: Option<usize>,
    chunk_delay_ms: Option<u64>,
) -> Result<WriteReport, String> {
    state.0.write(&bytes, chunk_size, chunk_delay_ms).await
}
