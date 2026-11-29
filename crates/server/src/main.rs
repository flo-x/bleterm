use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use bleterm_server::{Config, Credentials, serve};
use clap::Parser;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

/// Serves the bleterm web UI and bridges its WebSocket to this machine's Bluetooth adapter.
///
/// Authentication is HTTP Basic, which sends the password with every request: use TLS (a
/// reverse proxy in front of this server) or keep the default bind address.
#[derive(Parser)]
#[command(version)]
struct Args {
    /// Address to listen on.
    #[arg(long, default_value = "127.0.0.1:8787")]
    bind: SocketAddr,

    /// Directory with the built web UI (`npm run build:web`).
    #[arg(long = "static", default_value = "dist-web")]
    static_dir: PathBuf,

    /// Additional origin allowed to open the WebSocket (repeatable), e.g. https://bleterm.example.com.
    /// The server's own origin is always allowed.
    #[arg(long = "allow-origin")]
    allow_origins: Vec<String>,

    /// User name for HTTP Basic authentication. Needs a password too.
    #[arg(long, env = "BLETERM_AUTH_USER")]
    auth_user: Option<String>,

    /// Password for HTTP Basic authentication. Visible to other users of this machine in the
    /// process list: prefer BLETERM_AUTH_PASSWORD or --auth-password-file.
    #[arg(long, env = "BLETERM_AUTH_PASSWORD", hide_env_values = true)]
    auth_password: Option<String>,

    /// File holding the password (a trailing newline is ignored).
    #[arg(long)]
    auth_password_file: Option<PathBuf>,

    /// Serve without authentication even though the server is reachable beyond localhost.
    #[arg(long)]
    no_auth: bool,
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();
    match run(Args::parse()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("bleterm-server: {message}");
            ExitCode::FAILURE
        }
    }
}

async fn run(args: Args) -> Result<(), String> {
    let auth = credentials(&args)?;
    if auth.is_none() {
        if !args.bind.ip().is_loopback() && !args.no_auth {
            return Err(format!(
                "refusing to listen on {} without authentication; set --auth-user and a password, \
                 or pass --no-auth if something else protects this port",
                args.bind
            ));
        }
        tracing::warn!("no authentication: anyone who can reach {} can use the Bluetooth adapter", args.bind);
    }

    if !args.static_dir.join("index.html").is_file() {
        tracing::warn!(dir = %args.static_dir.display(), "no index.html there: run `npm run build:web` or pass --static; only /ws will work");
    }

    let listener = TcpListener::bind(args.bind).await.map_err(|e| format!("cannot listen on {}: {e}", args.bind))?;
    tracing::info!(
        addr = %listener.local_addr().map_err(|e| e.to_string())?,
        auth = auth.is_some(),
        "bleterm-server listening"
    );
    let config = Config {
        auth,
        static_dir: Some(args.static_dir),
        allow_origins: args.allow_origins,
        ..Config::default()
    };
    serve(listener, config, async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("stopping");
    })
    .await
    .map_err(|e| e.to_string())
}

/// The configured credentials, or `None` when authentication is not configured at all.
fn credentials(args: &Args) -> Result<Option<Credentials>, String> {
    if args.no_auth && (args.auth_user.is_some() || args.auth_password.is_some() || args.auth_password_file.is_some())
    {
        return Err("--no-auth contradicts the authentication settings".into());
    }
    if args.auth_password.is_some() && args.auth_password_file.is_some() {
        return Err("give the password with --auth-password or --auth-password-file, not both".into());
    }
    let password = match (&args.auth_password, &args.auth_password_file) {
        (Some(password), None) => Some(password.clone()),
        (None, Some(path)) => Some(read_password(path)?),
        _ => None,
    };
    match (&args.auth_user, password) {
        (None, None) => Ok(None),
        (Some(user), Some(password)) => {
            Credentials::new(user.clone(), password).map(Some).map_err(|e| format!("authentication settings: {e}"))
        }
        (Some(_), None) => Err("--auth-user needs a password: BLETERM_AUTH_PASSWORD, --auth-password or --auth-password-file".into()),
        (None, Some(_)) => Err("a password needs --auth-user (or BLETERM_AUTH_USER)".into()),
    }
}

fn read_password(path: &Path) -> Result<String, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("cannot read the password file {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path)
            && meta.permissions().mode() & 0o077 != 0
        {
            tracing::warn!(file = %path.display(), "the password file is accessible to other users; chmod 600 it");
        }
    }
    let password = text.strip_suffix('\n').unwrap_or(&text);
    let password = password.strip_suffix('\r').unwrap_or(password);
    Ok(password.to_string())
}
