//! Wire protocol of the web build, server side. The counterpart of
//! `src/core/transport/wire.ts`; the specification is `docs/PROTOCOL.md`.

use serde::Deserialize;
use serde_json::{Value, json};

pub const PROTOCOL_VERSION: u32 = 1;
pub const SERVER_NAME: &str = concat!("bleterm-server ", env!("CARGO_PKG_VERSION"));

/// First byte of a binary frame.
pub const FRAME_WRITE: u8 = 0x01;
pub const FRAME_DATA: u8 = 0x02;
/// `chunkDelayMs` value meaning "use the bridge default".
pub const DELAY_DEFAULT: u32 = 0xFFFF_FFFF;

/// WebSocket close codes (application range).
pub const CLOSE_REPLACED: u16 = 4001;
pub const CLOSE_IDLE: u16 = 4002;
pub const CLOSE_NOT_CONFIRMED: u16 = 4003;
/// Standard "going away", used when the server stops.
pub const CLOSE_GOING_AWAY: u16 = 1001;

/// A text frame from the client: a request with an `id`, or a control message without one.
#[derive(Deserialize, Debug)]
pub struct Incoming {
    pub id: Option<u64>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, PartialEq)]
pub struct WriteFrame {
    pub request_id: u32,
    pub chunk_size: Option<usize>,
    pub chunk_delay_ms: Option<u64>,
    pub bytes: Vec<u8>,
}

const WRITE_HEADER: usize = 1 + 4 + 4 + 4;

/// `[0x01][requestId u32][chunkSize u32][chunkDelayMs u32][bytes...]`, big-endian.
pub fn decode_write_frame(frame: &[u8]) -> Result<WriteFrame, &'static str> {
    match frame.first() {
        Some(&FRAME_WRITE) => {}
        Some(_) => return Err("unknown binary frame kind"),
        None => return Err("empty binary frame"),
    }
    if frame.len() < WRITE_HEADER {
        return Err("truncated write frame");
    }
    let u32_at = |i: usize| u32::from_be_bytes(frame[i..i + 4].try_into().expect("4 bytes"));
    let chunk_size = u32_at(5);
    let delay = u32_at(9);
    Ok(WriteFrame {
        request_id: u32_at(1),
        chunk_size: (chunk_size != 0).then_some(chunk_size as usize),
        chunk_delay_ms: (delay != DELAY_DEFAULT).then_some(u64::from(delay)),
        bytes: frame[WRITE_HEADER..].to_vec(),
    })
}

/// `[0x02][bytes...]`.
pub fn encode_data_frame(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + bytes.len());
    out.push(FRAME_DATA);
    out.extend_from_slice(bytes);
    out
}

pub fn hello() -> String {
    json!({"event": "hello", "data": {"protocol": PROTOCOL_VERSION, "server": SERVER_NAME}}).to_string()
}

/// Sent instead of `hello` when another client holds the device. `since` is Unix milliseconds.
pub fn busy(peer: &str, since: u64) -> String {
    json!({"event": "busy", "data": {"peer": peer, "since": since}}).to_string()
}

/// Sent to a client that lost the device to another one, just before the close frame.
pub fn replaced(by: &str) -> String {
    json!({"event": "replaced", "data": {"by": by}}).to_string()
}

pub fn device(device: &impl serde::Serialize) -> String {
    json!({"event": "device", "data": device}).to_string()
}

pub fn disconnected(id: &str) -> String {
    json!({"event": "disconnected", "data": {"id": id}}).to_string()
}

pub fn ok(id: u64, result: Value) -> String {
    json!({"id": id, "ok": true, "result": result}).to_string()
}

pub fn error(id: u64, message: &str) -> String {
    json!({"id": id, "ok": false, "error": message}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(request_id: u32, size: u32, delay: u32, bytes: &[u8]) -> Vec<u8> {
        let mut f = vec![FRAME_WRITE];
        f.extend(request_id.to_be_bytes());
        f.extend(size.to_be_bytes());
        f.extend(delay.to_be_bytes());
        f.extend(bytes);
        f
    }

    #[test]
    fn decodes_a_write_frame() {
        let decoded = decode_write_frame(&frame(70000, 20, 0, &[1, 2, 3])).unwrap();
        assert_eq!(
            decoded,
            WriteFrame {
                request_id: 70000,
                chunk_size: Some(20),
                chunk_delay_ms: Some(0),
                bytes: vec![1, 2, 3]
            }
        );
    }

    #[test]
    fn zero_size_and_default_delay_mean_defaults() {
        let decoded = decode_write_frame(&frame(1, 0, DELAY_DEFAULT, &[])).unwrap();
        assert_eq!((decoded.chunk_size, decoded.chunk_delay_ms), (None, None));
        assert!(decoded.bytes.is_empty());
    }

    #[test]
    fn rejects_bad_frames() {
        assert!(decode_write_frame(&[]).is_err());
        assert!(decode_write_frame(&[FRAME_WRITE, 0, 0]).is_err());
        assert!(decode_write_frame(&[0x7f, 1, 2]).is_err());
    }

    #[test]
    fn data_frame_has_kind_byte() {
        assert_eq!(encode_data_frame(&[9, 8]), vec![FRAME_DATA, 9, 8]);
    }

    #[test]
    fn parses_requests_with_and_without_id() {
        let r: Incoming = serde_json::from_str(r#"{"id":2,"method":"connect","params":{"id":"x"}}"#).unwrap();
        assert_eq!((r.id, r.method.as_str(), r.params["id"].as_str()), (Some(2), "connect", Some("x")));
        let r: Incoming = serde_json::from_str(r#"{"method":"takeover"}"#).unwrap();
        assert_eq!((r.id, r.method.as_str()), (None, "takeover"));
    }
}
