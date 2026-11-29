//! `bleterm-server`: serves the web build of bleterm and bridges its WebSocket (`/ws`) to a
//! Bluetooth adapter on this machine. Protocol: `docs/PROTOCOL.md`.

mod auth;
mod hub;
mod protocol;
mod session;

use std::future::Future;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use bleterm_ble::Bridge;
use tokio::net::TcpListener;
use tower_http::services::ServeDir;

use auth::AuthState;
pub use auth::Credentials;
use hub::Hub;

pub struct Config {
    /// HTTP Basic credentials required for every request (page and WebSocket); `None` for open access.
    pub auth: Option<Credentials>,
    /// Pause before answering a request that failed authentication.
    pub auth_failure_delay: Duration,
    /// Directory with the built web UI (`npm run build:web`); `None` serves only `/ws`.
    pub static_dir: Option<PathBuf>,
    /// Origins, besides the server's own, allowed to open the WebSocket, e.g. `https://bleterm.example.com`.
    pub allow_origins: Vec<String>,
    /// How often each client is pinged.
    pub ping_interval: Duration,
    /// A client that sent nothing (not even a pong) for this long is dropped.
    pub idle_timeout: Duration,
    /// How long a client may sit on the "device in use" question before it is closed.
    pub confirm_timeout: Duration,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            auth: None,
            auth_failure_delay: Duration::from_millis(300),
            static_dir: None,
            allow_origins: Vec::new(),
            ping_interval: Duration::from_secs(10),
            idle_timeout: Duration::from_secs(30),
            confirm_timeout: Duration::from_secs(60),
        }
    }
}

#[derive(Clone)]
struct AppState {
    hub: Arc<Hub>,
    config: Arc<Config>,
}

/// Runs the server on `listener` until `shutdown` completes.
pub async fn serve(
    listener: TcpListener,
    config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let (bridge, mut events) = Bridge::new();
    let hub = Arc::new(Hub::new(bridge));

    let dispatcher = hub.clone();
    tokio::spawn(async move {
        while let Some(emitted) = events.recv().await {
            dispatcher.dispatch(emitted).await;
        }
    });

    let static_dir = config.static_dir.clone();
    let auth = config
        .auth
        .clone()
        .map(|credentials| Arc::new(AuthState { credentials, failure_delay: config.auth_failure_delay }));
    let state = AppState { hub: hub.clone(), config: Arc::new(config) };
    let mut app = Router::new().route("/ws", get(ws_handler)).with_state(state);
    if let Some(dir) = static_dir {
        app = app.fallback_service(ServeDir::new(dir));
    }
    // Added last so that it covers the WebSocket route and the static files alike.
    if let Some(auth) = auth {
        app = app.layer(axum::middleware::from_fn_with_state(auth, auth::require));
    }

    let stopping = hub.clone();
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async move {
            shutdown.await;
            // Upgraded connections do not end by themselves when the server stops.
            stopping.close_all().await;
        })
        .await
}

async fn ws_handler(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if !origin_allowed(&headers, &state.config.allow_origins) {
        tracing::warn!(?addr, "rejected WebSocket from a foreign origin");
        return StatusCode::FORBIDDEN.into_response();
    }
    let peer = peer_label(&headers, addr);
    upgrade.on_upgrade(move |socket| session::run(socket, peer, state.hub, state.config))
}

/// Browsers send `Origin` on WebSocket handshakes, and any web page can open a WebSocket to a
/// local server, so an origin that is not the server's own must be listed explicitly.
/// Requests without `Origin` (not from a browser page) are accepted.
fn origin_allowed(headers: &HeaderMap, allowed: &[String]) -> bool {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    if allowed.iter().any(|a| a.eq_ignore_ascii_case(origin)) {
        return true;
    }
    let authority = origin.split_once("://").map_or(origin, |(_, rest)| rest);
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|host| host.eq_ignore_ascii_case(authority))
}

/// For display to other clients only: the first `X-Forwarded-For` entry behind a reverse
/// proxy, else the socket address. Not used for any access decision.
fn peer_label(headers: &HeaderMap, addr: SocketAddr) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .map_or_else(|| addr.ip().to_string(), str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_static(v));
        }
        h
    }

    #[test]
    fn same_origin_and_no_origin_are_allowed() {
        assert!(origin_allowed(&headers(&[]), &[]));
        assert!(origin_allowed(&headers(&[("origin", "http://box:8787"), ("host", "box:8787")]), &[]));
        assert!(origin_allowed(&headers(&[("origin", "https://Box.local"), ("host", "box.local")]), &[]));
    }

    #[test]
    fn foreign_origin_is_rejected_unless_listed() {
        let h = headers(&[("origin", "https://evil.example"), ("host", "box:8787")]);
        assert!(!origin_allowed(&h, &[]));
        assert!(origin_allowed(&h, &["https://evil.example".to_string()]));
    }

    #[test]
    fn peer_label_prefers_forwarded_for() {
        let addr: SocketAddr = "10.0.0.5:5555".parse().unwrap();
        assert_eq!(peer_label(&headers(&[]), addr), "10.0.0.5");
        assert_eq!(peer_label(&headers(&[("x-forwarded-for", "192.168.1.9, 10.0.0.1")]), addr), "192.168.1.9");
    }
}
