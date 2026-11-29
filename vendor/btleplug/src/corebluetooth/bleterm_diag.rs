// BLEterm local patch (not part of upstream btleplug 0.13.5).
//
// Diagnostics for write-without-response writes that wait for CoreBluetooth's "ready to send".
// Every line starts with `BLETERM-DIAG` and is written to stderr and appended to
// `~/Library/Logs/BLEterm/ble-diag.log`.

use std::io::Write;
use std::time::Duration;

/// How often a non-empty write queue is polled for readiness, in case the delegate callback is lost.
pub(super) const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// A queued write older than this is reported (at most once per `REPORT_EVERY` per peripheral).
pub(super) const STUCK_AFTER: Duration = Duration::from_secs(1);
pub(super) const REPORT_EVERY: Duration = Duration::from_secs(1);
/// A queued write that waited at least this long before being released is reported when it ends.
pub(super) const SLOW_RELEASE: Duration = Duration::from_millis(250);
/// A write that waits this long for "ready to send" is sent although the flag is still false (the
/// fallback; on unless `BLETERM_BLIND_WRITE_FALLBACK=0`). In the field the flag stayed false for
/// seconds while the link worked, and it never cleared by itself within 2 s.
pub(super) const BLIND_AFTER: Duration = Duration::from_millis(500);

pub(super) fn blind_fallback_enabled() -> bool {
    !std::env::var("BLETERM_BLIND_WRITE_FALLBACK").is_ok_and(|v| v == "0")
}

/// Local time as `HH:MM:SS.mmm`.
fn clock() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&secs, &mut tm) };
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec,
        now.subsec_millis()
    )
}

pub(super) fn diag(message: &str) {
    let line = format!("BLETERM-DIAG {} {}", clock(), message);
    eprintln!("{line}");
    if let Some(home) = std::env::var_os("HOME") {
        let dir = std::path::Path::new(&home).join("Library/Logs/BLEterm");
        if std::fs::create_dir_all(&dir).is_ok() {
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("ble-diag.log"))
            {
                let _ = writeln!(file, "{line}");
            }
        }
    }
}
