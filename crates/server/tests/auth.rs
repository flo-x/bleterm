//! HTTP Basic authentication, end to end: the page, the static files and the WebSocket.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use bleterm_server::{Config, Credentials, serve};
use futures::StreamExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::connect_async;

struct Server {
    addr: SocketAddr,
    dir: PathBuf,
    _stop: oneshot::Sender<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

async fn start(auth: Option<Credentials>) -> Server {
    let dir = std::env::temp_dir().join(format!("bleterm-auth-test-{}-{}", std::process::id(), rand_suffix()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("index.html"), "<h1>bleterm</h1>").unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel::<()>();
    let config = Config {
        auth,
        auth_failure_delay: Duration::ZERO,
        static_dir: Some(dir.clone()),
        ping_interval: Duration::from_secs(60),
        idle_timeout: Duration::from_secs(120),
        ..Config::default()
    };
    tokio::spawn(async move {
        let _ = serve(listener, config, async {
            let _ = stopped.await;
        })
        .await;
    });
    Server { addr, dir, _stop: stop }
}

fn rand_suffix() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
}

fn creds() -> Option<Credentials> {
    Some(Credentials::new("alice".into(), "s3:cret".into()).unwrap())
}

fn basic(user: &str, password: &str) -> String {
    format!("Basic {}", STANDARD.encode(format!("{user}:{password}")))
}

/// Minimal HTTP/1.1 GET; returns the status code and the raw header block.
async fn get(server: &Server, path: &str, authorization: Option<&str>) -> (u16, String) {
    let mut stream = TcpStream::connect(server.addr).await.unwrap();
    let auth = authorization.map(|a| format!("Authorization: {a}\r\n")).unwrap_or_default();
    let request = format!("GET {path} HTTP/1.1\r\nHost: {}\r\n{auth}Connection: close\r\n\r\n", server.addr);
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut response = String::new();
    timeout(Duration::from_secs(3), stream.read_to_string(&mut response)).await.unwrap().unwrap();
    let status = response.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, response)
}

async fn websocket(server: &Server, authorization: Option<&str>) -> Result<String, Error> {
    let mut request = format!("ws://{}/ws", server.addr).into_client_request().unwrap();
    if let Some(a) = authorization {
        request.headers_mut().insert("authorization", a.parse().unwrap());
    }
    let (mut ws, _) = connect_async(request).await?;
    match timeout(Duration::from_secs(3), ws.next()).await.unwrap().unwrap().unwrap() {
        Message::Text(text) => Ok(text.to_string()),
        other => panic!("expected text, got {other:?}"),
    }
}

#[tokio::test]
async fn the_page_asks_for_credentials_and_serves_with_them() {
    let server = start(creds()).await;

    let (status, headers) = get(&server, "/", None).await;
    assert_eq!(status, 401);
    assert!(headers.to_lowercase().contains("www-authenticate: basic realm=\"bleterm\""), "{headers}");
    assert!(!headers.contains("<h1>"), "the page must not leak");

    let (status, body) = get(&server, "/", Some(&basic("alice", "s3:cret"))).await;
    assert_eq!(status, 200);
    assert!(body.contains("<h1>bleterm</h1>"));
}

#[tokio::test]
async fn static_files_other_than_the_index_are_protected_too() {
    let server = start(creds()).await;
    std::fs::write(server.dir.join("app.js"), "secret()").unwrap();
    assert_eq!(get(&server, "/app.js", None).await.0, 401);
    assert_eq!(get(&server, "/app.js", Some(&basic("alice", "s3:cret"))).await.0, 200);
    assert_eq!(get(&server, "/missing", None).await.0, 401, "no information about what exists");
}

#[tokio::test]
async fn wrong_credentials_are_refused() {
    let server = start(creds()).await;
    for wrong in [basic("alice", "nope"), basic("bob", "s3:cret"), basic("alice", ""), "Basic %%%".to_string()] {
        assert_eq!(get(&server, "/", Some(&wrong)).await.0, 401, "{wrong}");
    }
}

#[tokio::test]
async fn the_websocket_needs_the_credentials() {
    let server = start(creds()).await;

    match websocket(&server, None).await {
        Err(Error::Http(response)) => assert_eq!(response.status(), 401),
        other => panic!("expected 401, got {other:?}"),
    }
    match websocket(&server, Some(&basic("alice", "wrong"))).await {
        Err(Error::Http(response)) => assert_eq!(response.status(), 401),
        other => panic!("expected 401, got {other:?}"),
    }
    let hello = websocket(&server, Some(&basic("alice", "s3:cret"))).await.unwrap();
    assert!(hello.contains("\"hello\""), "{hello}");
}

#[tokio::test]
async fn without_credentials_configured_everything_is_open() {
    let server = start(None).await;
    assert_eq!(get(&server, "/", None).await.0, 200);
    assert!(websocket(&server, None).await.unwrap().contains("\"hello\""));
}
