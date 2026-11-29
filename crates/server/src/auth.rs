//! HTTP Basic authentication for every request, the page and the WebSocket alike.
//!
//! The browser asks for the credentials when it loads the page and then sends them again on
//! the WebSocket handshake to the same origin, so the web UI needs no login screen of its own.
//! Basic authentication sends the password with every request: use it over TLS (a reverse
//! proxy in front of the server) or on localhost.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use subtle::ConstantTimeEq;

#[derive(Clone)]
pub struct Credentials {
    user: String,
    password: String,
}

impl Credentials {
    /// The user name must not contain `:` (it ends the name in the header) and neither value
    /// may be empty.
    pub fn new(user: String, password: String) -> Result<Self, String> {
        if user.is_empty() || password.is_empty() {
            return Err("the user name and the password must not be empty".into());
        }
        if user.contains(':') {
            return Err("the user name must not contain ':'".into());
        }
        Ok(Self { user, password })
    }

    /// Whether `headers` carry exactly these credentials. Compares in constant time.
    fn accepts(&self, headers: &HeaderMap) -> bool {
        let Some((user, password)) = basic_credentials(headers) else {
            return false;
        };
        // Both comparisons always run, so a wrong user name takes as long as a wrong password.
        let user_ok = user.as_bytes().ct_eq(self.user.as_bytes());
        let password_ok = password.as_bytes().ct_eq(self.password.as_bytes());
        bool::from(user_ok & password_ok)
    }
}

/// The user name and password of an `Authorization: Basic ...` header.
fn basic_credentials(headers: &HeaderMap) -> Option<(String, String)> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, encoded) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let decoded = STANDARD.decode(encoded.trim()).ok()?;
    let decoded = String::from_utf8(decoded).ok()?;
    let (user, password) = decoded.split_once(':')?;
    Some((user.to_string(), password.to_string()))
}

#[derive(Clone)]
pub struct AuthState {
    pub credentials: Credentials,
    /// Pause before answering a failed attempt, to slow down guessing.
    pub failure_delay: Duration,
}

/// Middleware: lets the request through only with valid credentials.
pub async fn require(
    State(auth): State<Arc<AuthState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    request: Request,
    next: Next,
) -> Response {
    if auth.credentials.accepts(request.headers()) {
        return next.run(request).await;
    }
    // Browsers send no credentials on the first request: that is the normal start of the
    // exchange, not an attack, so only an attempt that carries credentials is logged.
    if request.headers().contains_key(header::AUTHORIZATION) {
        tracing::warn!(peer = %addr.ip(), "authentication failed");
    }
    tokio::time::sleep(auth.failure_delay).await;
    (
        StatusCode::UNAUTHORIZED,
        [(
            header::WWW_AUTHENTICATE,
            HeaderValue::from_static(r#"Basic realm="bleterm", charset="UTF-8""#),
        )],
        "Authentication required",
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_authorization(value: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, HeaderValue::from_str(value).unwrap());
        h
    }

    fn basic(user: &str, password: &str) -> String {
        format!("Basic {}", STANDARD.encode(format!("{user}:{password}")))
    }

    fn creds() -> Credentials {
        Credentials::new("alice".into(), "s3:cret".into()).unwrap()
    }

    #[test]
    fn accepts_the_right_credentials_including_a_colon_in_the_password() {
        assert!(creds().accepts(&with_authorization(&basic("alice", "s3:cret"))));
    }

    #[test]
    fn scheme_is_case_insensitive() {
        let value = basic("alice", "s3:cret").replace("Basic", "bAsIc");
        assert!(creds().accepts(&with_authorization(&value)));
    }

    #[test]
    fn rejects_wrong_user_wrong_password_and_prefixes() {
        assert!(!creds().accepts(&with_authorization(&basic("bob", "s3:cret"))));
        assert!(!creds().accepts(&with_authorization(&basic("alice", "wrong"))));
        assert!(!creds().accepts(&with_authorization(&basic("alice", "s3:cre"))));
        assert!(!creds().accepts(&with_authorization(&basic("alice", "s3:cretX"))));
    }

    #[test]
    fn rejects_missing_malformed_and_other_schemes() {
        assert!(!creds().accepts(&HeaderMap::new()));
        assert!(!creds().accepts(&with_authorization("Basic !!!not-base64")));
        assert!(!creds().accepts(&with_authorization("Bearer abc")));
        assert!(!creds().accepts(&with_authorization("Basic")));
        // valid base64 but no colon
        assert!(!creds().accepts(&with_authorization(&format!("Basic {}", STANDARD.encode("alice")))));
    }

    #[test]
    fn credentials_are_validated() {
        assert!(Credentials::new(String::new(), "x".into()).is_err());
        assert!(Credentials::new("a".into(), String::new()).is_err());
        assert!(Credentials::new("a:b".into(), "x".into()).is_err());
        assert!(Credentials::new("a".into(), "x:y".into()).is_ok());
    }
}
