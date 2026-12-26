use super::*;
use iroh::endpoint::SendStream;
use std::io::{Read, Write};
const MAX_PACKAGE: u64 = 512 * 1024 * 1024;
fn update_target() -> &'static str {
    if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "darwin-x64"
    } else {
        "default"
    }
}

fn digest(s: &str) -> Result<()> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid_update".into());
    }
    Ok(())
}
impl Core {
    pub async fn serve_update(&self, mut send: SendStream, msg: Value) -> Result<()> {
        let published = self.root.join("published");
        // The selector is a fixed literal. A remote request never supplies a path.
        let mac = published.join("darwin-x64");
        let published = if msg["target"] == "darwin-x64" && mac.join("manifest.json").is_file() {
            mac
        } else {
            published
        };
        if msg["kind"] == "update_manifest" {
            let file = published.join("manifest.json");
            if !file.exists() {
                wire::write(&mut send, &json!({"available":false})).await?;
                send.finish()?;
                return Ok(());
            }
            if fs::metadata(&file)?.len() > wire::MAX_JSON as u64 {
                return Err("invalid_update".into());
            }
            let envelope: Value = serde_json::from_slice(&fs::read(file)?)?;
            wire::write(&mut send, &json!({"available":true,"envelope":envelope})).await?;
            send.finish()?;
            return Ok(());
        }
        let hash = msg["hash"].as_str().ok_or("invalid_update")?;
        digest(hash)?;
        let file = published.join(format!("{hash}.tar.gz"));
        let mut source = fs::File::open(&file)?;
        let meta = source.metadata()?;
        if !meta.is_file()
            || meta.len() > MAX_PACKAGE
            || fs::symlink_metadata(&file)?.file_type().is_symlink()
        {
            return Err("invalid_update".into());
        }
        wire::write(&mut send, &json!({"size":meta.len()})).await?;
        let mut buf = vec![0; 1024 * 1024];
        loop {
            let n = source.read(&mut buf)?;
            if n == 0 {
                break;
            }
            timeout(Duration::from_secs(30), send.write_all(&buf[..n])).await??;
        }
        send.finish()?;
        Ok(())
    }
    pub async fn get_update(self: &Arc<Self>, msg: &Value) -> Result<Value> {
        let peer = msg["peer"].as_str().ok_or("not_authorized")?;
        let conn = self
            .connect(peer)
            .await
            .map_err(|_| "update_connect_failed")?;
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(
            &mut send,
            &json!({"kind":"update_manifest","version":1,"addr":self.ep.addr(),"target":update_target()}),
        )
        .await?;
        send.finish()?;
        let response = timeout(Duration::from_secs(8), wire::read(&mut recv))
            .await
            .map_err(|_| "update_manifest_timeout")?
            .map_err(|_| "update_manifest_read_failed")?;
        Ok(response)
    }
    pub async fn download_update(self: &Arc<Self>, msg: &Value) -> Result<Value> {
        let peer = msg["peer"].as_str().ok_or("not_authorized")?;
        let hash = msg["hash"].as_str().ok_or("invalid_update")?;
        digest(hash)?;
        let size = msg["size"].as_u64().ok_or("invalid_update")?;
        if size > MAX_PACKAGE {
            return Err("invalid_update".into());
        }
        let directory = self.root.join("updates");
        private_dir(&directory)?;
        let path = directory.join(format!("{hash}.tar.gz"));
        let part = directory.join(format!("{}.part", random_id()));
        let result = async {
            let conn = self
                .connect(peer)
                .await
                .map_err(|_| "update_connect_failed")?;
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(
                &mut send,
                &json!({"kind":"update_asset","hash":hash,"addr":self.ep.addr(),"target":update_target()}),
            )
            .await?;
            send.finish()?;
            let response = timeout(Duration::from_secs(8), wire::read(&mut recv))
                .await
                .map_err(|_| "update_manifest_timeout")?
                .map_err(|_| "update_manifest_read_failed")?;
            if response["size"].as_u64() != Some(size) {
                return Err("update_size_mismatch".into());
            }
            let mut opts = fs::OpenOptions::new();
            opts.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut out = opts.open(&part)?;
            let mut left = size;
            let mut buffer = vec![0; 1024 * 1024];
            while left > 0 {
                let n = std::cmp::min(left, buffer.len() as u64) as usize;
                let n = timeout(Duration::from_secs(30), recv.read(&mut buffer[..n]))
                    .await
                    .map_err(|_| "update_read_timeout")?
                    .map_err(|_| "update_stream_reset")?
                    .ok_or("update_stream_reset")?;
                out.write_all(&buffer[..n])?;
                left -= n as u64;
            }
            if timeout(Duration::from_secs(8), recv.read(&mut buffer[..1]))
                .await??
                .is_some()
            {
                return Err("invalid_update".into());
            }
            out.sync_all()?;
            drop(out);
            fs::rename(&part, &path)?;
            Ok(json!({"path":path}))
        }
        .await;
        if part.exists() {
            let _ = fs::remove_file(part);
        }
        result
    }
}
