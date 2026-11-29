//! Thin BLE bridge between a UI and the OS Bluetooth stack (via btleplug).
//!
//! It only moves bytes: scanning, connecting, subscribing to notifications and writing
//! chunked data. All DashIO protocol logic lives in the TypeScript core. The bridge is
//! shared by the desktop app (Tauri commands) and `bleterm-server` (WebSocket).
//!
//! Events (devices seen, notification data, link loss) are delivered on the channel returned
//! by [`Bridge::new`], each tagged with the epoch in which it was produced; see
//! [`Bridge::shutdown`].

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use btleplug::api::{
    Central, CentralEvent, CharPropFlags, Characteristic, Manager as _, Peripheral as _,
    ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::StreamExt;
use serde::Serialize;
use tokio::sync::Mutex;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::task::JoinHandle;
use uuid::{Uuid, uuid};

/// Service and characteristic UUIDs used by the DashIO Arduino library (ESP32, Nano 33 BLE, NINA).
pub const DASHIO_SERVICE_UUID: Uuid = uuid!("4fafc201-1fb5-459e-8fcc-c5c9c331914b");
pub const DASHIO_CHARACTERISTIC_UUID: Uuid = uuid!("beb5483e-36e1-4688-b7f5-ea07361b26a8");
const DASHIO_NAME_PREFIX: &str = "DashIO";

/// ATT header bytes subtracted from the MTU to get the maximum write payload.
const ATT_WRITE_HEADER: usize = 3;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const DISCOVER_TIMEOUT: Duration = Duration::from_secs(10);
/// How long one write of a chunk may take. A write with response waits for the device's
/// acknowledgement, and a device that is busy (or has stopped listening) may never give it; without
/// a limit that write would hold `write_lock` for ever and no other message could be sent.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSeen {
    pub id: String,
    pub name: String,
    pub rssi: Option<i16>,
    pub dashio_service: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LinkInfo {
    pub id: String,
    pub name: String,
    pub mtu: u16,
    pub max_write: usize,
    pub write_with_response: bool,
    pub notify_uuid: String,
    pub write_uuid: String,
    pub properties: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteReport {
    pub bytes: usize,
    pub chunks: usize,
    pub chunk_size: usize,
    pub elapsed_ms: u128,
}

#[derive(Clone, Debug)]
pub enum BleEvent {
    /// A DashIO device was seen while scanning.
    Device(DeviceSeen),
    /// One notification from the connected device.
    Data(Vec<u8>),
    /// The link dropped (not caused by [`Bridge::disconnect`] or [`Bridge::shutdown`]).
    Disconnected { id: String },
}

/// An event with the epoch it was produced in.
#[derive(Clone, Debug)]
pub struct Emitted {
    pub epoch: u64,
    pub event: BleEvent,
}

/// Link state shared with the background tasks. `Bridge` is a cheap handle around it.
struct Shared {
    inner: Mutex<Inner>,
    /// Held for the whole duration of a chunked write so chunks of two messages never interleave.
    write_lock: Mutex<()>,
    events: UnboundedSender<Emitted>,
    epoch: AtomicU64,
}

#[derive(Default)]
struct Inner {
    adapter: Option<Adapter>,
    discovered: HashMap<String, Peripheral>,
    link: Option<Link>,
}

struct Link {
    id: String,
    peripheral: Peripheral,
    write_char: Characteristic,
    write_type: WriteType,
    max_write: usize,
    notify_task: JoinHandle<()>,
}

impl Shared {
    fn emit(&self, event: BleEvent) {
        let epoch = self.epoch.load(Ordering::SeqCst);
        let _ = self.events.send(Emitted { epoch, event });
    }
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// The BLE bridge. Errors are human-readable strings, shown to the user as they are.
#[derive(Clone)]
pub struct Bridge {
    shared: Arc<Shared>,
}

impl Bridge {
    /// Creates a bridge and the channel its events arrive on. No Bluetooth access happens
    /// until the first call that needs the adapter.
    pub fn new() -> (Self, UnboundedReceiver<Emitted>) {
        let (events, receiver) = unbounded_channel();
        let shared = Arc::new(Shared {
            inner: Mutex::new(Inner::default()),
            write_lock: Mutex::new(()),
            events,
            epoch: AtomicU64::new(0),
        });
        (Self { shared }, receiver)
    }

    /// Current epoch. [`Bridge::shutdown`] increments it, so a consumer that serves one
    /// client at a time can drop events still queued from the previous client by comparing
    /// `Emitted::epoch` with this value.
    pub fn epoch(&self) -> u64 {
        self.shared.epoch.load(Ordering::SeqCst)
    }

    pub async fn start_scan(&self) -> Result<(), String> {
        let mut inner = self.shared.inner.lock().await;
        let adapter = self.ensure_adapter(&mut inner).await?;
        inner.discovered.clear();
        adapter.start_scan(ScanFilter::default()).await.map_err(err)
    }

    pub async fn stop_scan(&self) -> Result<(), String> {
        let inner = self.shared.inner.lock().await;
        match &inner.adapter {
            Some(adapter) => adapter.stop_scan().await.map_err(err),
            None => Ok(()),
        }
    }

    pub async fn connect(&self, id: String) -> Result<LinkInfo, String> {
        let (adapter, peripheral) = {
            let mut inner = self.shared.inner.lock().await;
            if inner.link.is_some() {
                return Err("Already connected".into());
            }
            let adapter = self.ensure_adapter(&mut inner).await?;
            let peripheral = inner
                .discovered
                .get(&id)
                .cloned()
                .ok_or_else(|| format!("Unknown device {id}, scan first"))?;
            (adapter, peripheral)
        };
        let _ = adapter.stop_scan().await;

        peripheral.connect_with_timeout(CONNECT_TIMEOUT).await.map_err(err)?;
        if let Err(e) = peripheral.discover_services_with_timeout(DISCOVER_TIMEOUT).await {
            let _ = peripheral.disconnect().await;
            return Err(err(e));
        }
        let (notify_char, write_char) = match pick_characteristics(&peripheral) {
            Ok(pair) => pair,
            Err(e) => {
                let _ = peripheral.disconnect().await;
                return Err(e);
            }
        };

        // Take the notification stream before subscribing so the first notifications are not missed.
        let mut notifications = peripheral.notifications().await.map_err(err)?;
        peripheral.subscribe(&notify_char).await.map_err(err)?;
        let notify_uuid = notify_char.uuid;
        let shared = self.shared.clone();
        let notify_task = tokio::spawn(async move {
            while let Some(n) = notifications.next().await {
                if n.uuid == notify_uuid {
                    shared.emit(BleEvent::Data(n.value));
                }
            }
        });

        let write_type = if write_char.properties.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE) {
            WriteType::WithoutResponse
        } else {
            WriteType::WithResponse
        };
        let mtu = peripheral.mtu();
        let max_write = (mtu as usize).saturating_sub(ATT_WRITE_HEADER).max(20);
        let name = peripheral
            .properties()
            .await
            .ok()
            .flatten()
            .and_then(|p| p.local_name.or(p.advertisement_name))
            .unwrap_or_default();

        let info = LinkInfo {
            id: id.clone(),
            name,
            mtu,
            max_write,
            write_with_response: matches!(write_type, WriteType::WithResponse),
            notify_uuid: notify_char.uuid.to_string(),
            write_uuid: write_char.uuid.to_string(),
            properties: format!(
                "notify: {:?}, write: {:?}",
                notify_char.properties, write_char.properties
            ),
        };
        self.shared.inner.lock().await.link = Some(Link {
            id,
            peripheral,
            write_char,
            write_type,
            max_write,
            notify_task,
        });
        Ok(info)
    }

    pub async fn disconnect(&self) -> Result<(), String> {
        let link = self.shared.inner.lock().await.link.take();
        if let Some(link) = link {
            link.notify_task.abort();
            link.peripheral.disconnect().await.map_err(err)?;
        }
        Ok(())
    }

    /// Writes `bytes` split into chunks of at most `chunk_size` (capped at the link's maximum
    /// write size), sleeping `chunk_delay_ms` between chunks to give the device time to drain
    /// its buffer. Defaults: the maximum write size, no delay.
    pub async fn write(
        &self,
        bytes: &[u8],
        chunk_size: Option<usize>,
        chunk_delay_ms: Option<u64>,
    ) -> Result<WriteReport, String> {
        let _guard = self.shared.write_lock.lock().await;
        let (peripheral, write_char, write_type, max_write) = {
            let inner = self.shared.inner.lock().await;
            let link = inner.link.as_ref().ok_or("Not connected")?;
            (link.peripheral.clone(), link.write_char.clone(), link.write_type, link.max_write)
        };
        let size = chunk_size.unwrap_or(max_write).clamp(1, max_write);
        let delay = Duration::from_millis(chunk_delay_ms.unwrap_or(0));
        let started = Instant::now();
        let mut chunks = 0;
        for (i, chunk) in bytes.chunks(size).enumerate() {
            if i > 0 && !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            match tokio::time::timeout(WRITE_TIMEOUT, peripheral.write(&write_char, chunk, write_type)).await {
                Ok(result) => result.map_err(err)?,
                Err(_) => {
                    return Err(format!(
                        "The device did not accept the write within {} s",
                        WRITE_TIMEOUT.as_secs()
                    ));
                }
            }
            chunks += 1;
        }
        Ok(WriteReport {
            bytes: bytes.len(),
            chunks,
            chunk_size: size,
            elapsed_ms: started.elapsed().as_millis(),
        })
    }

    /// Returns the bridge to its initial state for the next user: stops scanning, drops the
    /// link and forgets the devices seen. Starts a new epoch first, so events the previous
    /// user had not consumed yet can be told apart and discarded. Errors are ignored: the
    /// device may already be gone.
    pub async fn shutdown(&self) {
        self.shared.epoch.fetch_add(1, Ordering::SeqCst);
        let (adapter, link) = {
            let mut inner = self.shared.inner.lock().await;
            inner.discovered.clear();
            (inner.adapter.clone(), inner.link.take())
        };
        if let Some(adapter) = adapter {
            let _ = adapter.stop_scan().await;
        }
        if let Some(link) = link {
            link.notify_task.abort();
            let _ = link.peripheral.disconnect().await;
        }
    }

    async fn ensure_adapter(&self, inner: &mut Inner) -> Result<Adapter, String> {
        if let Some(adapter) = &inner.adapter {
            return Ok(adapter.clone());
        }
        let manager = Manager::new().await.map_err(err)?;
        let adapter = manager
            .adapters()
            .await
            .map_err(err)?
            .into_iter()
            .next()
            .ok_or("No Bluetooth adapter found")?;
        self.spawn_central_events(adapter.clone()).await?;
        inner.adapter = Some(adapter.clone());
        Ok(adapter)
    }

    async fn spawn_central_events(&self, adapter: Adapter) -> Result<(), String> {
        let mut events = adapter.events().await.map_err(err)?;
        let shared = self.shared.clone();
        tokio::spawn(async move {
            while let Some(event) = events.next().await {
                match event {
                    CentralEvent::DeviceDiscovered(id) | CentralEvent::DeviceUpdated(id) => {
                        let Ok(peripheral) = adapter.peripheral(&id).await else { continue };
                        let Ok(Some(props)) = peripheral.properties().await else { continue };
                        let name = props.local_name.or(props.advertisement_name).unwrap_or_default();
                        let dashio_service = props.services.contains(&DASHIO_SERVICE_UUID);
                        if !name.starts_with(DASHIO_NAME_PREFIX) && !dashio_service {
                            continue;
                        }
                        let key = id.to_string();
                        shared.inner.lock().await.discovered.insert(key.clone(), peripheral);
                        shared.emit(BleEvent::Device(DeviceSeen {
                            id: key,
                            name,
                            rssi: props.rssi,
                            dashio_service,
                        }));
                    }
                    CentralEvent::DeviceDisconnected(id) => {
                        let key = id.to_string();
                        let mut inner = shared.inner.lock().await;
                        if inner.link.as_ref().is_some_and(|l| l.id == key) {
                            if let Some(link) = inner.link.take() {
                                link.notify_task.abort();
                            }
                            shared.emit(BleEvent::Disconnected { id: key });
                        }
                    }
                    _ => {}
                }
            }
        });
        Ok(())
    }
}

fn pick_characteristics(peripheral: &Peripheral) -> Result<(Characteristic, Characteristic), String> {
    let chars: Vec<Characteristic> = peripheral
        .characteristics()
        .into_iter()
        .filter(|c| c.service_uuid == DASHIO_SERVICE_UUID)
        .collect();
    if chars.is_empty() {
        return Err(format!("DashIO service {DASHIO_SERVICE_UUID} not found on device"));
    }
    let preferred = |flags: CharPropFlags| {
        chars
            .iter()
            .find(|c| c.uuid == DASHIO_CHARACTERISTIC_UUID && c.properties.intersects(flags))
            .or_else(|| chars.iter().find(|c| c.properties.intersects(flags)))
            .cloned()
    };
    let notify = preferred(CharPropFlags::NOTIFY | CharPropFlags::INDICATE)
        .ok_or("No notify characteristic in DashIO service")?;
    let write = preferred(CharPropFlags::WRITE_WITHOUT_RESPONSE | CharPropFlags::WRITE)
        .ok_or("No write characteristic in DashIO service")?;
    Ok((notify, write))
}
