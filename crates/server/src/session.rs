//! One WebSocket client: admission, heartbeat, and requests while it owns the device.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use bleterm_ble::Bridge;
use futures::{SinkExt, StreamExt};
use serde_json::{Value, to_value};
use tokio::sync::mpsc::unbounded_channel;
use tokio::task::JoinSet;
use tokio::time::{Instant, MissedTickBehavior, interval_at};

use crate::Config;
use crate::hub::{Admission, ClientHandle, Hub};
use crate::protocol::{self, Incoming};

pub async fn run(socket: WebSocket, peer: String, hub: Arc<Hub>, config: Arc<Config>) {
    let (mut sink, mut stream) = socket.split();
    let (out, mut out_rx) = unbounded_channel::<Message>();

    // All writes to the socket go through one task, so the heartbeat, replies and BLE data
    // from different tasks never interleave. A close frame ends it.
    let writer = tokio::spawn(async move {
        while let Some(message) = out_rx.recv().await {
            let closing = matches!(message, Message::Close(_));
            if sink.send(message).await.is_err() || closing {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let (client, done) = ClientHandle::new(hub.next_client_id(), peer, out);
    tracing::info!(peer = %client.peer, id = client.id, "client connected");

    let mut owner = match hub.admit(&client).await {
        Admission::Owner => {
            client.send_text(protocol::hello());
            true
        }
        Admission::Busy { peer: owner_peer, since } => {
            tracing::info!(peer = %client.peer, owner = %owner_peer, "device busy, client waits for confirmation");
            client.send_text(protocol::busy(&owner_peer, since));
            false
        }
    };

    let started = Instant::now();
    let mut last_seen = started;
    let mut heartbeat = interval_at(started + config.ping_interval, config.ping_interval);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut tasks: JoinSet<()> = JoinSet::new();

    loop {
        tokio::select! {
            _ = client.cancel.cancelled() => break,
            _ = heartbeat.tick() => {
                if last_seen.elapsed() > config.idle_timeout {
                    tracing::info!(peer = %client.peer, "client silent, dropping");
                    client.send_close(protocol::CLOSE_IDLE, "idle");
                    break;
                }
                if !owner && started.elapsed() > config.confirm_timeout {
                    client.send_close(protocol::CLOSE_NOT_CONFIRMED, "takeover not confirmed");
                    break;
                }
                let _ = client.out.send(Message::Ping(Bytes::new()));
            }
            Some(_) = tasks.join_next(), if !tasks.is_empty() => {}
            message = stream.next() => {
                let Some(Ok(message)) = message else { break };
                last_seen = Instant::now();
                match message {
                    Message::Text(text) => {
                        let Ok(incoming) = serde_json::from_str::<Incoming>(&text) else { continue };
                        if !owner {
                            if incoming.method == "takeover" && hub.takeover(&client).await {
                                owner = true;
                                client.send_text(protocol::hello());
                            }
                            continue;
                        }
                        let Some(id) = incoming.id else { continue };
                        let bridge = hub.bridge().clone();
                        let out = client.out.clone();
                        tasks.spawn(async move {
                            let reply = execute(&bridge, id, &incoming.method, &incoming.params).await;
                            let _ = out.send(Message::Text(reply.into()));
                        });
                    }
                    Message::Binary(frame) if owner => match protocol::decode_write_frame(&frame) {
                        Ok(write) => {
                            let bridge = hub.bridge().clone();
                            let out = client.out.clone();
                            tasks.spawn(async move {
                                let id = u64::from(write.request_id);
                                let reply = match bridge
                                    .write(&write.bytes, write.chunk_size, write.chunk_delay_ms)
                                    .await
                                {
                                    Ok(report) => protocol::ok(id, to_value(report).unwrap_or(Value::Null)),
                                    Err(e) => protocol::error(id, &e),
                                };
                                let _ = out.send(Message::Text(reply.into()));
                            });
                        }
                        Err(reason) => tracing::warn!(peer = %client.peer, reason, "bad binary frame"),
                    },
                    Message::Close(_) => break,
                    _ => {} // pings are answered by the socket layer; pongs only refresh `last_seen`
                }
            }
        }
    }

    // Stop in-flight work first, then tell the hub: a takeover waits for `done`, and the
    // hub's `release` may be waiting for the same lock the takeover holds.
    tasks.shutdown().await;
    drop(done);
    hub.release(&client).await;
    tracing::info!(peer = %client.peer, id = client.id, "client gone");
    drop(client);
    let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
}

async fn execute(bridge: &Bridge, id: u64, method: &str, params: &Value) -> String {
    let result = match method {
        "startScan" => bridge.start_scan().await.map(|()| Value::Null),
        "stopScan" => bridge.stop_scan().await.map(|()| Value::Null),
        "disconnect" => bridge.disconnect().await.map(|()| Value::Null),
        "connect" => match params.get("id").and_then(Value::as_str) {
            Some(device) => bridge
                .connect(device.to_string())
                .await
                .map(|link| to_value(link).unwrap_or(Value::Null)),
            None => Err("connect needs params.id".to_string()),
        },
        other => Err(format!("unknown method {other}")),
    };
    match result {
        Ok(value) => protocol::ok(id, value),
        Err(message) => protocol::error(id, &message),
    }
}
