use super::*;
use tokio::io::{AsyncRead, AsyncWrite};
async fn session<S: AsyncRead + AsyncWrite + Unpin>(core: Arc<Core>, mut socket: S) {
    let result = async {
        let msg = timeout(Duration::from_secs(15), wire::read(&mut socket)).await??;
        if msg["action"] == "desktop_accept" {
            return core.desktop_accept(socket, &msg).await;
        }
        let seconds = if msg["action"] == "update_download" {
            1200
        } else if msg["action"] == "pair_code_connect" {
            140
        } else if msg["action"] == "clip_commit" {
            60
        } else {
            15
        };
        let response = match timeout(Duration::from_secs(seconds), core.rpc(msg)).await? {
            Ok(value) => json!({"ok":true,"result":value}),
            Err(e) => json!({"ok":false,"error":safe_error(&e.to_string())}),
        };
        wire::write(&mut socket, &response).await
    }
    .await;
    if result.is_err() {
        eprintln!("candidate_ipc_timeout");
    }
}
#[cfg(unix)]
pub async fn serve(core: Arc<Core>, path: String) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    use tokio::net::UnixListener;
    let file = PathBuf::from(&path);
    if file.parent() != Some(core.root.as_path()) {
        return Err("ipc_path_outside_private_root".into());
    }
    let listener = UnixListener::bind(&file)?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600))?;
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    let _cleanup = Cleanup(file);
    let limit = Arc::new(Semaphore::new(32));
    loop {
        let (socket, _) = listener.accept().await?;
        if let Ok(permit) = limit.clone().try_acquire_owned() {
            let c = core.clone();
            tokio::spawn(async move {
                let _permit = permit;
                session(c, socket).await;
            });
        }
    }
}
#[cfg(windows)]
pub async fn serve(core: Arc<Core>, path: String) -> Result<()> {
    use tokio::net::windows::named_pipe::ServerOptions;
    if !path.starts_with(r"\\.\pipe\notchshare-candidate-") {
        return Err("invalid_ipc_path".into());
    }
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&path)?;
    let limit = Arc::new(Semaphore::new(32));
    loop {
        server.connect().await?;
        let socket = server;
        server = ServerOptions::new()
            .reject_remote_clients(true)
            .create(&path)?;
        if let Ok(permit) = limit.clone().try_acquire_owned() {
            let c = core.clone();
            tokio::spawn(async move {
                let _permit = permit;
                session(c, socket).await;
            });
        }
    }
}
