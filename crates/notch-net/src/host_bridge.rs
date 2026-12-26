//! Narrow authenticated local IPC; no arbitrary command, path, or secret bootstrap.
use crate::candidate::Result;
#[cfg(windows)]
use crate::candidate::{random_id, wire};
#[cfg(windows)]
use serde_json::json;
use serde_json::Value;
use std::path::PathBuf;
pub fn root() -> Option<PathBuf> {
    if cfg!(windows) && !cfg!(test) {
        std::env::var_os("ProgramData").map(|p| PathBuf::from(p).join("NotchShare Hostd"))
    } else {
        None
    }
}
pub fn installed() -> bool {
    root().is_some_and(|r| r.join("state/public.json").is_file())
}
#[cfg(windows)]
pub async fn local(action: &str, fields: Value) -> Result<Value> {
    use std::{fs, time::Duration};
    use tokio::{
        net::windows::named_pipe::ClientOptions,
        time::{sleep, timeout},
    };
    let operation = async {
        let root = root().ok_or("host_unavailable")?;
        let path = root.join("state/public.json");
        if fs::metadata(&path)?.len() > 32768 {
            return Err("host_reply_invalid".into());
        }
        let public: Value = serde_json::from_slice(&fs::read(path)?)?;
        let key: iroh::PublicKey = public["host_id"]
            .as_str()
            .ok_or("host_identity_invalid")?
            .parse()
            .map_err(|_| "host_identity_invalid")?;
        let mut pipe = loop {
            match ClientOptions::new()
                .security_qos_flags(0x10000)
                .open(r"\\.\pipe\notchshare-hostd-v1")
            {
                Ok(p) => break p,
                Err(e) if e.raw_os_error() == Some(231) => sleep(Duration::from_millis(50)).await,
                Err(_) => return Err("host_unavailable".into()),
            }
        };
        let nonce = random_id();
        let mut request = json!({"protocol":1,"nonce":nonce,"action":action});
        for field in ["owner", "controller", "binding", "code"] {
            if let Some(v) = fields[field].as_str() {
                if v.len() > 128 {
                    return Err("host_request_invalid".into());
                }
                request[field] = json!(v);
            }
        }
        wire::write(&mut pipe, &request).await?;
        let reply = wire::read_limit(&mut pipe, 65536).await?;
        crate::host::verify_reply(&reply, key, &request)
    };
    timeout(Duration::from_secs(7), operation)
        .await
        .map_err(|_| "host_unavailable")?
}
#[cfg(not(windows))]
pub async fn local(_action: &str, _fields: Value) -> Result<Value> {
    Err("host_unavailable".into())
}
