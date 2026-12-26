use super::*;
use iroh::endpoint::{RecvStream, SendStream};
use std::io::{Read, Write};
const MAX_FILES: usize = 64;
const MAX_BYTES: u64 = 1024 * 1024 * 1024 * 1024;
const BLOCK: usize = 1024 * 1024;
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct FileInfo {
    pub name: String,
    pub size: u64,
    pub hash: String,
}
#[derive(Clone)]
pub(super) struct Source {
    pub path: PathBuf,
    pub info: FileInfo,
    pub modified: SystemTime,
}
pub(super) struct Staged {
    pub path: PathBuf,
    pub name: String,
}
impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub fn validate_filename(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 180
        || name == "."
        || name == ".."
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return Err("invalid_name".into());
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&stem.as_str())
    {
        return Err("invalid_name".into());
    }
    Ok(())
}
pub(super) fn source(path: &Path, cancel: &std::sync::atomic::AtomicBool) -> Result<Source> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("symlink_rejected".into());
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("invalid_name")?
        .to_owned();
    validate_filename(&name)?;
    if meta.len() > MAX_BYTES {
        return Err("file_limit".into());
    }
    let mut hasher = blake3::Hasher::new();
    let mut f = fs::File::open(path)?;
    let mut buf = vec![0u8; BLOCK];
    loop {
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let after = f.metadata()?;
    if after.len() != meta.len() || after.modified()? != meta.modified()? {
        return Err("source_changed".into());
    }
    Ok(Source {
        path: path.to_owned(),
        info: FileInfo {
            name,
            size: meta.len(),
            hash: hasher.finalize().to_hex().to_string(),
        },
        modified: meta.modified()?,
    })
}
impl Core {
    pub async fn offer(self: &Arc<Self>, msg: &Value) -> Result<Value> {
        let peer = msg["peer"].as_str().ok_or("not_authorized")?.to_owned();
        if !self.model.lock().await.saved.peers.contains_key(&peer) {
            return Err("not_authorized".into());
        }
        let paths: Vec<String> = serde_json::from_value(msg["paths"].clone())?;
        if paths.is_empty() {
            return Err("empty_selection".into());
        }
        if paths.len() > MAX_FILES {
            return Err("too_many_files".into());
        }
        if self.model.lock().await.tasks.len() >= 32 {
            return Err("transfer_busy".into());
        }
        let mut names = vec![];
        let mut total = 0u64;
        for path in &paths {
            let path = Path::new(path);
            let meta = fs::symlink_metadata(path)?;
            if (!meta.is_file() && !meta.is_dir()) || meta.file_type().is_symlink() {
                return Err("symlink_rejected".into());
            }
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("invalid_name")?;
            validate_filename(name)?;
            names.push(name.to_owned());
            total = total.checked_add(meta.len()).ok_or("file_limit")?;
        }
        if total > MAX_BYTES {
            return Err("file_limit".into());
        }
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let id = random_id();
        let view = Transfer {
            destination: None,
            resumable: false,
            item_count: 0,
            resumed_bytes: 0,
            id: id.clone(),
            peer: peer.clone(),
            direction: "send".into(),
            names,
            total,
            done: 0,
            state: "preparing".into(),
            error: String::new(),
            updated: now(),
        };
        self.model.lock().await.tasks.insert(
            id.clone(),
            Task {
                cancel_notify: Arc::new(Notify::new()),
                cancel: cancel.clone(),
                view,
                decision: None,
                notify: Arc::new(Notify::new()),
                connection: None,
            },
        );
        let c = self.clone();
        let tid = id.clone();
        tokio::spawn(async move {
            let result = async {
                let _permit = c.slots.acquire().await?;
                let sources =
                    tokio::task::spawn_blocking(move || super::tree::scan(&paths, &cancel))
                        .await??;
                c.progress(&tid, 0, "offered").await;
                c.send_prepared(&tid, &peer, sources).await
            }
            .await;
            c.finish_task(&tid, result).await;
        });
        Ok(json!({"id":id}))
    }
    pub(super) async fn send_files(
        self: &Arc<Self>,
        id: &str,
        peer: &str,
        sources: Vec<Source>,
    ) -> Result<()> {
        tokio::select! { result=self.send_body(id,peer,sources)=>result,_=self.cancelled(id)=>Err("cancelled".into()) }
    }
    async fn send_body(self: &Arc<Self>, id: &str, peer: &str, sources: Vec<Source>) -> Result<()> {
        if self
            .model
            .lock()
            .await
            .tasks
            .get(id)
            .is_none_or(|t| t.view.state == "cancelled")
        {
            return Err("cancelled".into());
        }
        let conn = self.connect(peer).await?;
        if let Some(t) = self.model.lock().await.tasks.get_mut(id) {
            if t.view.state == "cancelled" {
                return Err("cancelled".into());
            }
            t.connection = Some(conn.clone());
        }
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(&mut send,&json!({"kind":"offer","version":1,"addr":self.ep.addr(),"id":id,"files":sources.iter().map(|s|&s.info).collect::<Vec<_>>()})).await?;
        let response = timeout(Duration::from_secs(125), wire::read(&mut recv)).await??;
        if response["accepted"] != true {
            return Err("peer_declined".into());
        }
        let mut done = 0u64;
        self.progress(id, done, "transferring").await;
        let mut buf = vec![0; BLOCK];
        for s in sources {
            let mut f = fs::File::open(&s.path)?;
            let before = f.metadata()?;
            if before.len() != s.info.size || before.modified()? != s.modified {
                return Err("source_changed".into());
            }
            let mut left = s.info.size;
            let mut hasher = blake3::Hasher::new();
            while left > 0 {
                let want = std::cmp::min(left, BLOCK as u64) as usize;
                let n = f.read(&mut buf[..want])?;
                if n == 0 {
                    return Err("source_changed".into());
                }
                hasher.update(&buf[..n]);
                timeout(Duration::from_secs(30), send.write_all(&buf[..n])).await??;
                done += n as u64;
                left -= n as u64;
                self.progress(id, done, "transferring").await;
            }
            if hasher.finalize().to_hex().as_str() != s.info.hash
                || f.metadata()?.modified()? != s.modified
            {
                return Err("source_changed".into());
            }
        }
        send.finish()?;
        self.progress(id, done, "verifying").await;
        let final_ack = timeout(Duration::from_secs(30), wire::read(&mut recv)).await??;
        if final_ack["verified"] != true {
            return Err("hash_mismatch".into());
        }
        // Let QUIC deliver the application acknowledgement before closing.
        Ok(())
    }
    pub async fn receive_files(
        &self,
        conn: Connection,
        mut send: SendStream,
        mut recv: RecvStream,
        msg: Value,
    ) -> Result<()> {
        let _permit = self.slots.try_acquire().map_err(|_| "transfer_busy")?;
        if msg["version"] != 1 {
            return Err("protocol_mismatch".into());
        }
        let offered_id = msg["id"].as_str().ok_or("invalid_transfer")?;
        if offered_id.len() != 32 || !offered_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("invalid_transfer".into());
        }
        let files: Vec<FileInfo> = serde_json::from_value(msg["files"].clone())?;
        if files.is_empty() || files.len() > MAX_FILES {
            return Err("too_many_files".into());
        }
        let mut total = 0u64;
        for f in &files {
            validate_filename(&f.name)?;
            if f.hash.len() != 64 || !f.hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("hash_mismatch".into());
            }
            total = total.checked_add(f.size).ok_or("file_limit")?;
        }
        if total > MAX_BYTES {
            return Err("file_limit".into());
        }
        let peer = conn.remote_id().to_string();
        let id = random_id();
        let notify = Arc::new(Notify::new());
        let view = Transfer {
            destination: None,
            resumable: false,
            item_count: 0,
            resumed_bytes: 0,
            id: id.clone(),
            peer: peer.clone(),
            direction: "receive".into(),
            names: files.iter().map(|f| f.name.clone()).collect(),
            total,
            done: 0,
            state: "offered".into(),
            error: String::new(),
            updated: now(),
        };
        self.model.lock().await.tasks.insert(
            id.clone(),
            Task {
                cancel_notify: Arc::new(Notify::new()),
                cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
                view,
                decision: None,
                notify: notify.clone(),
                connection: Some(conn.clone()),
            },
        );
        self.desktop_wake.notify_one();
        let body = async {
            let wait = async {
                loop {
                    let notified = notify.notified();
                    if let Some(decision) = self
                        .model
                        .lock()
                        .await
                        .tasks
                        .get(&id)
                        .and_then(|t| t.decision)
                    {
                        break decision;
                    }
                    notified.await;
                }
            };
            let mut premature = [0u8; 1];
            let accepted = tokio::select! {
                result=timeout(Duration::from_secs(120),wait)=>result.unwrap_or(false),
                _=recv.read(&mut premature)=>false
            };
            wire::write(&mut send, &json!({"accepted":accepted})).await?;
            if !accepted {
                send.finish()?;
                return Err("peer_declined".into());
            }
            if !self.model.lock().await.saved.peers.contains_key(&peer) {
                return Err("not_authorized".into());
            }
            let destination = {
                let mut m = self.model.lock().await;
                let t = m.tasks.get_mut(&id).ok_or("task_missing")?;
                let p = t
                    .view
                    .destination
                    .clone()
                    .unwrap_or_else(|| self.inbox.join(&peer[..16]));
                t.view.destination = Some(p.clone());
                p
            };
            receive_dir(&destination)?;
            let mut done = 0;
            let mut staged = vec![];
            let mut buf = vec![0; BLOCK];
            for f in files {
                receive_dir(&destination)?;
                let part = destination.join(format!(".{}.notchpart", random_id()));
                let guard = Staged {
                    path: part.clone(),
                    name: f.name,
                };
                let mut options = fs::OpenOptions::new();
                options.create_new(true).write(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let mut output = options.open(&part)?;
                let mut left = f.size;
                let mut hash = blake3::Hasher::new();
                while left > 0 {
                    let want = std::cmp::min(left, BLOCK as u64) as usize;
                    let n = timeout(Duration::from_secs(30), recv.read(&mut buf[..want]))
                        .await??
                        .ok_or("unexpected_file_end")?;
                    if n == 0 {
                        return Err("unexpected_file_end".into());
                    }
                    output.write_all(&buf[..n])?;
                    hash.update(&buf[..n]);
                    done += n as u64;
                    left -= n as u64;
                    self.progress(&id, done, "transferring").await;
                }
                output.sync_all()?;
                drop(output);
                if hash.finalize().to_hex().as_str() != f.hash {
                    return Err("hash_mismatch".into());
                }
                staged.push(guard);
            }
            if timeout(Duration::from_secs(30), recv.read(&mut buf[..1]))
                .await??
                .is_some()
            {
                return Err("unexpected_file_content".into());
            }
            self.progress(&id, done, "verifying").await;
            {
                let m = self.model.lock().await;
                if !m.saved.peers.contains_key(&peer) {
                    return Err("not_authorized".into());
                }
                if m.tasks.get(&id).is_none_or(|t| t.view.state == "cancelled") {
                    return Err("cancelled".into());
                }
                for item in &staged {
                    commit(&destination, item)?;
                }
            }
            wire::write(&mut send, &json!({"verified":true})).await?;
            send.finish()?;
            Ok(())
        };
        let result =
            tokio::select! {result=body=>result,_=self.cancelled(&id)=>Err("cancelled".into())};
        self.finish_task(&id, result).await;
        Ok(())
    }
}
pub(super) fn commit(destination: &Path, item: &Staged) -> Result<PathBuf> {
    receive_dir(destination)?;
    let base = Path::new(&item.name);
    let stem = base
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("invalid_name")?;
    let ext = base
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for n in 1..10000 {
        let name = if n == 1 {
            item.name.clone()
        } else {
            format!("{stem} ({n}){ext}")
        };
        let final_path = destination.join(name);
        // hard_link creates a new directory entry atomically and never replaces one.
        match fs::hard_link(&item.path, &final_path) {
            Ok(()) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&final_path, fs::Permissions::from_mode(0o644))?;
                }
                return Ok(final_path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
                let temp = Staged {
                    path: destination.join(format!(".{}.notchpart", random_id())),
                    name: item.name.clone(),
                };
                let mut options = fs::OpenOptions::new();
                options.create_new(true).write(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let mut output = options.open(&temp.path)?;
                let mut input = fs::File::open(&item.path)?;
                std::io::copy(&mut input, &mut output)?;
                output.sync_all()?;
                drop(output);
                return commit(destination, &temp);
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err("name_conflict_limit".into())
}
// Selected public folders retain their existing permissions.
pub(super) fn receive_dir(path: &Path) -> Result<()> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err("symlink_rejected".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("symlink_rejected".into());
            }
        }
    } else {
        fs::create_dir_all(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malicious_names_rejected() {
        for name in [
            "../a",
            "C:\\a",
            "CON.txt",
            "lpt1",
            "a/../../b",
            "x\n",
            "x.",
            "x ",
            "/etc/passwd",
            "",
        ] {
            assert!(validate_filename(name).is_err(), "{name:?}");
        }
        for name in ["中文_日本語_Русский_😀.txt", "normal.txt", "a b.txt"] {
            assert!(validate_filename(name).is_ok());
        }
    }
    #[test]
    fn collisions_never_replace_existing() -> Result<()> {
        let dir = std::env::temp_dir().join(random_id());
        private_dir(&dir)?;
        fs::write(dir.join("a.txt"), b"old")?;
        let part = dir.join("part");
        fs::write(&part, b"new")?;
        let staged = Staged {
            path: part,
            name: "a.txt".into(),
        };
        let dest = commit(&dir, &staged)?;
        assert_eq!(fs::read(dir.join("a.txt"))?, b"old");
        assert_eq!(fs::read(dest)?, b"new");
        drop(staged);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
