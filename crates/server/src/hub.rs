//! Who may use the Bluetooth adapter. One client owns it at a time; a client arriving while
//! it is owned waits in `pending` and may confirm a takeover, which drops the owner first.

use std::collections::HashMap;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::ws::{CloseFrame, Message};
use bleterm_ble::{BleEvent, Bridge, Emitted};
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::protocol;

/// What the hub knows about one connected client.
pub struct ClientHandle {
    pub id: u64,
    /// Address shown to other clients (the `X-Forwarded-For` value behind a proxy).
    pub peer: String,
    /// Unix milliseconds.
    pub connected_at: u64,
    /// Messages to the client's socket.
    pub out: UnboundedSender<Message>,
    /// Fired by the hub to end the client's session task.
    pub cancel: CancellationToken,
    /// Resolves (or is dropped) when the session task has stopped all its work.
    done: StdMutex<Option<oneshot::Receiver<()>>>,
}

impl ClientHandle {
    pub fn new(
        id: u64,
        peer: String,
        out: UnboundedSender<Message>,
    ) -> (Arc<Self>, oneshot::Sender<()>) {
        let (done_tx, done_rx) = oneshot::channel();
        let handle = Arc::new(Self {
            id,
            peer,
            connected_at: now_ms(),
            out,
            cancel: CancellationToken::new(),
            done: StdMutex::new(Some(done_rx)),
        });
        (handle, done_tx)
    }

    pub fn send_text(&self, text: String) {
        let _ = self.out.send(Message::Text(text.into()));
    }

    pub fn send_close(&self, code: u16, reason: &'static str) {
        let _ = self.out.send(Message::Close(Some(CloseFrame { code, reason: reason.into() })));
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub enum Admission {
    Owner,
    /// Someone else owns the device: their address and when they connected.
    Busy { peer: String, since: u64 },
}

#[derive(Default)]
struct State {
    owner: Option<Arc<ClientHandle>>,
    pending: HashMap<u64, Arc<ClientHandle>>,
}

pub struct Hub {
    bridge: Bridge,
    state: Mutex<State>,
    next_id: AtomicU64,
}

impl Hub {
    pub fn new(bridge: Bridge) -> Self {
        Self { bridge, state: Mutex::new(State::default()), next_id: AtomicU64::new(1) }
    }

    pub fn bridge(&self) -> &Bridge {
        &self.bridge
    }

    pub fn next_client_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    /// Makes `client` the owner if the device is free; otherwise parks it as pending.
    pub async fn admit(&self, client: &Arc<ClientHandle>) -> Admission {
        let mut state = self.state.lock().await;
        match &state.owner {
            None => {
                state.owner = Some(client.clone());
                Admission::Owner
            }
            Some(owner) => {
                let admission = Admission::Busy { peer: owner.peer.clone(), since: owner.connected_at };
                state.pending.insert(client.id, client.clone());
                admission
            }
        }
    }

    /// Confirmed takeover by a pending client. The current owner (if there still is one) is
    /// told, closed and waited for, and the bridge is reset, before `client` becomes the owner.
    /// Returns false if `client` was not pending.
    pub async fn takeover(&self, client: &Arc<ClientHandle>) -> bool {
        let mut state = self.state.lock().await;
        if state.pending.remove(&client.id).is_none() {
            return false;
        }
        if let Some(old) = state.owner.take() {
            tracing::info!(old = %old.peer, new = %client.peer, "takeover");
            old.send_text(protocol::replaced(&client.peer));
            old.send_close(protocol::CLOSE_REPLACED, "replaced");
            old.cancel.cancel();
            let done = old.done.lock().expect("done lock").take();
            if let Some(done) = done {
                let _ = done.await; // Ok or dropped sender: either way the task has stopped
            }
            self.bridge.shutdown().await;
        }
        state.owner = Some(client.clone());
        true
    }

    /// A client's session ended (for any reason). Frees the device if it was the owner.
    pub async fn release(&self, client: &Arc<ClientHandle>) {
        let mut state = self.state.lock().await;
        state.pending.remove(&client.id);
        if state.owner.as_ref().is_some_and(|o| o.id == client.id) {
            state.owner = None;
            self.bridge.shutdown().await;
        }
    }

    /// Passes a bridge event to the owner. Events from before the last `shutdown` are
    /// dropped: the epoch is checked under the lock, which a takeover holds while it resets
    /// the bridge, so a stale event cannot reach the next owner.
    pub async fn dispatch(&self, emitted: Emitted) {
        let state = self.state.lock().await;
        if emitted.epoch != self.bridge.epoch() {
            return;
        }
        let Some(owner) = &state.owner else { return };
        match emitted.event {
            BleEvent::Device(d) => owner.send_text(protocol::device(&d)),
            BleEvent::Data(bytes) => {
                let _ = owner.out.send(Message::Binary(protocol::encode_data_frame(&bytes).into()));
            }
            BleEvent::Disconnected { id } => owner.send_text(protocol::disconnected(&id)),
        }
    }

    /// Server stopping: ask every client to go away and reset the bridge.
    pub async fn close_all(&self) {
        let mut state = self.state.lock().await;
        let owner = state.owner.take();
        let pending: Vec<_> = state.pending.drain().map(|(_, c)| c).collect();
        for client in pending.into_iter().chain(owner) {
            client.send_close(protocol::CLOSE_GOING_AWAY, "server stopping");
            client.cancel.cancel();
        }
        self.bridge.shutdown().await;
    }
}
