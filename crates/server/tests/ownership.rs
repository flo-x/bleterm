//! Runs the server in-process and talks to it with real WebSocket clients. No Bluetooth is
//! involved: requests that would need the adapter are avoided, `stopScan` without an adapter
//! is a no-op that succeeds.

use std::net::SocketAddr;
use std::time::Duration;

use bleterm_server::{Config, serve};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

const WAIT: Duration = Duration::from_secs(3);

struct Server {
    addr: SocketAddr,
    _stop: oneshot::Sender<()>,
}

async fn start(config: Config) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = serve(listener, config, async {
            let _ = stopped.await;
        })
        .await;
    });
    Server { addr, _stop: stop }
}

/// Long ping interval, so that no ping disturbs a test that counts messages.
fn quiet_config() -> Config {
    Config { ping_interval: Duration::from_secs(60), idle_timeout: Duration::from_secs(120), ..Config::default() }
}

async fn connect(server: &Server) -> Ws {
    let (ws, _) = connect_async(format!("ws://{}/ws", server.addr)).await.unwrap();
    ws
}

async fn next_message(ws: &mut Ws) -> Message {
    loop {
        match timeout(WAIT, ws.next()).await.expect("timed out waiting for a message") {
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            Some(Ok(message)) => return message,
            Some(Err(e)) => panic!("socket error: {e}"),
            None => panic!("socket closed without a close frame"),
        }
    }
}

async fn next_json(ws: &mut Ws) -> Value {
    match next_message(ws).await {
        Message::Text(text) => serde_json::from_str(text.as_str()).unwrap(),
        other => panic!("expected text, got {other:?}"),
    }
}

async fn expect_event(ws: &mut Ws, event: &str) -> Value {
    let message = next_json(ws).await;
    assert_eq!(message["event"], event, "unexpected message {message}");
    message["data"].clone()
}

async fn expect_close(ws: &mut Ws, code: u16) {
    match next_message(ws).await {
        Message::Close(Some(frame)) => assert_eq!(u16::from(frame.code), code),
        other => panic!("expected close {code}, got {other:?}"),
    }
}

async fn send(ws: &mut Ws, value: Value) {
    ws.send(Message::Text(value.to_string().into())).await.unwrap();
}

/// The server notices a closed socket a moment later; retry until the device is free.
async fn connect_as_owner(server: &Server) -> Ws {
    for _ in 0..40 {
        let mut ws = connect(server).await;
        match next_json(&mut ws).await["event"].as_str() {
            Some("hello") => return ws,
            _ => {
                let _ = ws.close(None).await;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }
    panic!("the device never became free");
}

#[tokio::test]
async fn first_client_gets_hello_and_can_make_requests() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    let hello = expect_event(&mut a, "hello").await;
    assert_eq!(hello["protocol"], 1);

    send(&mut a, json!({"id": 1, "method": "stopScan"})).await;
    assert_eq!(next_json(&mut a).await, json!({"id": 1, "ok": true, "result": null}));

    send(&mut a, json!({"id": 2, "method": "bogus"})).await;
    let reply = next_json(&mut a).await;
    assert_eq!((reply["id"].clone(), reply["ok"].clone()), (json!(2), json!(false)));
    assert_eq!(reply["error"], "unknown method bogus");

    send(&mut a, json!({"id": 3, "method": "connect"})).await;
    assert_eq!(next_json(&mut a).await["error"], "connect needs params.id");
}

#[tokio::test]
async fn second_client_is_told_the_device_is_busy_and_cannot_use_it() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;

    let mut b = connect(&server).await;
    let busy = expect_event(&mut b, "busy").await;
    assert_eq!(busy["peer"], "127.0.0.1");
    assert!(busy["since"].as_u64().unwrap() > 1_700_000_000_000);

    // B's request is ignored; A is unaffected.
    send(&mut b, json!({"id": 1, "method": "stopScan"})).await;
    send(&mut a, json!({"id": 1, "method": "stopScan"})).await;
    assert_eq!(next_json(&mut a).await["ok"], true);
    assert!(timeout(Duration::from_millis(300), next_message(&mut b)).await.is_err(), "B must get no reply");
}

#[tokio::test]
async fn confirmed_takeover_drops_the_old_client_first() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;
    let mut b = connect(&server).await;
    expect_event(&mut b, "busy").await;

    send(&mut b, json!({"method": "takeover"})).await;

    let replaced = expect_event(&mut a, "replaced").await;
    assert_eq!(replaced["by"], "127.0.0.1");
    expect_close(&mut a, 4001).await;

    expect_event(&mut b, "hello").await;
    send(&mut b, json!({"id": 1, "method": "stopScan"})).await;
    assert_eq!(next_json(&mut b).await["ok"], true);
}

#[tokio::test]
async fn declining_leaves_the_owner_in_place() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;
    let mut b = connect(&server).await;
    expect_event(&mut b, "busy").await;
    b.close(None).await.unwrap();

    send(&mut a, json!({"id": 1, "method": "stopScan"})).await;
    assert_eq!(next_json(&mut a).await["ok"], true);
}

#[tokio::test]
async fn a_new_client_gets_the_device_when_the_owner_leaves() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;
    a.close(None).await.unwrap();
    let mut b = connect_as_owner(&server).await;
    send(&mut b, json!({"id": 1, "method": "stopScan"})).await;
    assert_eq!(next_json(&mut b).await["ok"], true);
}

#[tokio::test]
async fn takeover_without_waiting_is_ignored_for_the_owner() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;
    send(&mut a, json!({"method": "takeover"})).await;
    send(&mut a, json!({"id": 1, "method": "stopScan"})).await;
    assert_eq!(next_json(&mut a).await["ok"], true);
}

/// Event names a client receives until it is closed or goes quiet.
async fn collect_events(ws: &mut Ws) -> Vec<String> {
    let mut seen = Vec::new();
    while let Ok(Some(Ok(message))) = timeout(Duration::from_millis(700), ws.next()).await {
        match message {
            Message::Text(text) => {
                let v: Value = serde_json::from_str(text.as_str()).unwrap();
                seen.push(v["event"].as_str().unwrap_or("response").to_string());
            }
            Message::Close(_) => {
                seen.push("close".to_string());
                break;
            }
            _ => {}
        }
    }
    seen
}

#[tokio::test]
async fn two_clients_confirming_at_once_end_with_exactly_one_owner() {
    let server = start(quiet_config()).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;
    let mut b = connect(&server).await;
    expect_event(&mut b, "busy").await;
    let mut c = connect(&server).await;
    expect_event(&mut c, "busy").await;

    send(&mut b, json!({"method": "takeover"})).await;
    send(&mut c, json!({"method": "takeover"})).await;

    expect_event(&mut a, "replaced").await;
    expect_close(&mut a, 4001).await;

    // The client that confirmed second took the device from the one that confirmed first.
    let mut results = [collect_events(&mut b).await, collect_events(&mut c).await];
    results.sort_by_key(Vec::len);
    assert_eq!(results[0], ["hello"]);
    assert_eq!(results[1], ["hello", "replaced", "close"]);
}

#[tokio::test]
async fn silent_clients_are_dropped_so_they_cannot_block_the_device() {
    let config = Config {
        ping_interval: Duration::from_millis(50),
        idle_timeout: Duration::from_millis(300),
        ..Config::default()
    };
    let server = start(config).await;
    let mut a = connect(&server).await;
    // `a` is never read again, so its client library never answers the pings.
    let _ = timeout(WAIT, a.next()).await; // hello
    let started = std::time::Instant::now();
    let _b = connect_as_owner(&server).await;
    assert!(started.elapsed() < Duration::from_secs(2));
    drop(a);
}

#[tokio::test]
async fn unconfirmed_clients_are_closed() {
    let config = Config {
        ping_interval: Duration::from_millis(50),
        idle_timeout: Duration::from_secs(60),
        confirm_timeout: Duration::from_millis(200),
        ..Config::default()
    };
    let server = start(config).await;
    let mut a = connect(&server).await;
    expect_event(&mut a, "hello").await;
    let mut b = connect(&server).await;
    expect_event(&mut b, "busy").await;
    expect_close(&mut b, 4003).await;
}

#[tokio::test]
async fn foreign_origin_is_refused_and_same_origin_accepted() {
    let server = start(quiet_config()).await;

    let mut request = format!("ws://{}/ws", server.addr).into_client_request().unwrap();
    request.headers_mut().insert("origin", "http://evil.example".parse().unwrap());
    match connect_async(request).await {
        Err(Error::Http(response)) => assert_eq!(response.status(), 403),
        other => panic!("expected a 403, got {other:?}"),
    }

    let mut request = format!("ws://{}/ws", server.addr).into_client_request().unwrap();
    request.headers_mut().insert("origin", format!("http://{}", server.addr).parse().unwrap());
    let (mut ws, _) = connect_async(request).await.unwrap();
    expect_event(&mut ws, "hello").await;
}
