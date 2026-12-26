use super::files::{receive_dir, source, validate_filename, Source};
use super::*;
use iroh::endpoint::{RecvStream, SendStream};
use std::{
    io::{Read, Seek, SeekFrom, Write},
    sync::atomic::{AtomicBool, Ordering},
};
const BLOCK: usize = 1024 * 1024;
const MAX_ITEMS: usize = 10_000;
const OFFER_TTL: u64 = 600;
const MAX_PENDING_OFFERS: usize = 128;
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Entry {
    rel: String,
    dir: bool,
    size: u64,
    hash: String,
    mtime: u64,
}
#[derive(Clone)]
pub(super) struct Prepared {
    entry: Entry,
    source: Option<Source>,
}

#[derive(Clone)]
enum Choice {
    Accept(PathBuf),
    Decline,
}

pub(super) struct IncomingOffer {
    id: String,
    peer: String,
    digest: String,
    expires: u64,
    choice: Option<Choice>,
}

pub(super) fn cancel_incoming_offer(model: &mut Model, id: &str) {
    if let Some(offer) = model.tree_offers.values_mut().find(|v| v.id == id) {
        offer.choice = Some(Choice::Decline);
    }
}
fn relative(value: &str) -> Result<()> {
    if value.is_empty() || value.len() > 3000 || value.split('/').count() > 64 {
        return Err("invalid_name".into());
    }
    for part in value.split('/') {
        validate_filename(part)?;
    }
    Ok(())
}
pub(super) fn scan(paths: &[String], cancel: &AtomicBool) -> Result<Vec<Prepared>> {
    fn visit(path: &Path, rel: String, out: &mut Vec<Prepared>, cancel: &AtomicBool) -> Result<()> {
        relative(&rel)?;
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        if out.len() >= MAX_ITEMS {
            return Err("too_many_files".into());
        }
        let meta = fs::symlink_metadata(path)?;
        reject_link(&meta)?;
        if meta.is_dir() {
            out.push(Prepared {
                entry: Entry {
                    rel: rel.clone(),
                    dir: true,
                    size: 0,
                    hash: blake3::hash(b"").to_hex().to_string(),
                    mtime: 0,
                },
                source: None,
            });
            let mut children = fs::read_dir(path)?.collect::<std::io::Result<Vec<_>>>()?;
            children.sort_by_key(|e| e.file_name());
            for child in children {
                let name = child
                    .file_name()
                    .into_string()
                    .map_err(|_| "invalid_name")?;
                visit(&child.path(), format!("{rel}/{name}"), out, cancel)?;
            }
        } else if meta.is_file() {
            let s = source(path, cancel)?;
            out.push(Prepared {
                entry: Entry {
                    rel,
                    dir: false,
                    size: s.info.size,
                    hash: s.info.hash.clone(),
                    mtime: s.modified.duration_since(UNIX_EPOCH)?.as_secs(),
                },
                source: Some(s),
            });
        } else {
            return Err("symlink_rejected".into());
        }
        Ok(())
    }
    let mut result = vec![];
    for p in paths {
        let path = Path::new(p);
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("invalid_name")?;
        visit(path, name.to_owned(), &mut result, cancel)?;
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut total = 0u64;
    for p in &result {
        if !seen.insert(p.entry.rel.clone()) {
            return Err("duplicate_path".into());
        }
        total = total.checked_add(p.entry.size).ok_or("file_limit")?;
    }
    if total > 1024 * 1024 * 1024 * 1024 {
        return Err("file_limit".into());
    }
    Ok(result)
}
fn reject_link(meta: &fs::Metadata) -> Result<()> {
    if meta.file_type().is_symlink() {
        return Err("symlink_rejected".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("symlink_rejected".into());
        }
    }
    Ok(())
}
fn prefix(path: &Path, length: u64) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut left = length;
    let mut hash = blake3::Hasher::new();
    let mut buffer = vec![0; BLOCK];
    while left > 0 {
        let count = std::cmp::min(left, BLOCK as u64) as usize;
        file.read_exact(&mut buffer[..count])?;
        hash.update(&buffer[..count]);
        left -= count as u64;
    }
    Ok(hash.finalize().to_hex().to_string())
}
fn validate_manifest(entries: &[Entry]) -> Result<u64> {
    if entries.is_empty() || entries.len() > MAX_ITEMS {
        return Err("too_many_files".into());
    }
    let mut paths = BTreeMap::new();
    let mut total = 0u64;
    let mut roots = 0;
    for entry in entries {
        relative(&entry.rel)?;
        if paths.insert(entry.rel.as_str(), entry.dir).is_some()
            || entry.hash.len() != 64
            || !entry.hash.bytes().all(|b| b.is_ascii_hexdigit())
            || entry.dir && entry.size != 0
        {
            return Err("invalid_name".into());
        }
        if !entry.rel.contains('/') {
            roots += 1;
        }
        total = total.checked_add(entry.size).ok_or("file_limit")?;
    }
    if roots > 64 {
        return Err("too_many_files".into());
    }
    for entry in entries {
        if let Some((parent, _)) = entry.rel.rsplit_once('/') {
            if paths.get(parent) != Some(&true) {
                return Err("invalid_name".into());
            }
        }
    }
    if total > 1024 * 1024 * 1024 * 1024 {
        return Err("file_limit".into());
    }
    Ok(total)
}

fn write_error(error: std::io::Error) -> &'static str {
    match error.kind() {
        std::io::ErrorKind::StorageFull => "no_space",
        std::io::ErrorKind::Unsupported => "receive_filesystem_unsupported",
        _ => "file_write_failed",
    }
}

fn delivery_error(code: &str) -> bool {
    matches!(
        code,
        "receive_directory"
            | "file_write_failed"
            | "receive_filesystem_unsupported"
            | "name_conflict_limit"
            | "no_space"
            | "hash_mismatch"
            | "not_authorized"
            | "cancelled"
    )
}

// The destination only sees a private work directory until a complete root is ready.
// A separate copy avoids linking delivered files to resumable .part files.
struct Delivery {
    work: PathBuf,
    roots: Vec<(String, bool)>,
}

impl Drop for Delivery {
    fn drop(&mut self) {
        let Ok(meta) = fs::symlink_metadata(&self.work) else {
            return;
        };
        if !meta.is_dir() || reject_link(&meta).is_err() {
            return;
        }
        let parent = self.work.parent().and_then(|p| fs::canonicalize(p).ok());
        if let (Some(parent), Ok(work)) = (parent, fs::canonicalize(&self.work)) {
            if work.parent() == Some(parent.as_path()) {
                let _ = fs::remove_dir_all(work);
            }
        }
    }
}

impl Delivery {
    fn prepare(
        destination: &Path,
        staging: &Path,
        entries: &[Entry],
        cancel: &AtomicBool,
    ) -> Result<Self> {
        receive_dir(destination).map_err(|_| "receive_directory")?;
        let work = destination.join(format!(".notch-receiving-{}", random_id()));
        let builder = fs::DirBuilder::new();
        #[cfg(unix)]
        let builder = {
            use std::os::unix::fs::DirBuilderExt;
            let mut builder = builder;
            builder.mode(0o700);
            builder
        };
        builder.create(&work).map_err(write_error)?;
        let mut delivery = Self {
            work,
            roots: vec![],
        };
        for entry in entries {
            if !entry.rel.contains('/') {
                delivery.roots.push((entry.rel.clone(), entry.dir));
            }
        }
        let mut directories: Vec<_> = entries.iter().filter(|entry| entry.dir).collect();
        directories.sort_unstable_by_key(|entry| entry.rel.matches('/').count());
        for entry in directories {
            // Each manifest directory must have its own name on this volume.
            // create_dir also rejects case-folded aliases on Windows.
            fs::create_dir(delivery.work.join(&entry.rel)).map_err(write_error)?;
        }
        let mut buffer = vec![0u8; BLOCK];
        for (i, entry) in entries.iter().enumerate().filter(|(_, entry)| !entry.dir) {
            if cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            let mut input =
                fs::File::open(staging.join(format!("{i}.part"))).map_err(write_error)?;
            let mut output = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(delivery.work.join(&entry.rel))
                .map_err(write_error)?;
            let mut left = entry.size;
            let mut hash = blake3::Hasher::new();
            while left > 0 {
                if cancel.load(Ordering::Relaxed) {
                    return Err("cancelled".into());
                }
                let count = left.min(BLOCK as u64) as usize;
                input
                    .read_exact(&mut buffer[..count])
                    .map_err(write_error)?;
                output.write_all(&buffer[..count]).map_err(write_error)?;
                hash.update(&buffer[..count]);
                left -= count as u64;
            }
            if hash.finalize().to_hex().as_str() != entry.hash {
                return Err("hash_mismatch".into());
            }
            if let Some(mtime) = UNIX_EPOCH.checked_add(Duration::from_secs(entry.mtime)) {
                let _ = output.set_modified(mtime);
            }
            output.sync_all().map_err(write_error)?;
        }
        Ok(delivery)
    }

    fn publish(&self, destination: &Path) -> Result<Option<PathBuf>> {
        let mut single_folder = None;
        for (name, dir) in &self.roots {
            let source = self.work.join(name);
            #[cfg(windows)]
            let (source, resolved_destination) = (
                fs::canonicalize(source).map_err(write_error)?,
                fs::canonicalize(destination).map_err(write_error)?,
            );
            #[cfg(not(windows))]
            let resolved_destination = destination;
            let mut published = None;
            for n in 1..10_000 {
                let candidate = if n == 1 {
                    name.clone()
                } else if !dir {
                    match Path::new(name)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .zip(Path::new(name).extension().and_then(|s| s.to_str()))
                    {
                        Some((stem, ext)) => format!("{stem} ({n}).{ext}"),
                        None => format!("{name} ({n})"),
                    }
                } else {
                    format!("{name} ({n})")
                };
                let target = resolved_destination.join(&candidate);
                match renamore::rename_exclusive(&source, &target) {
                    Ok(()) => {
                        published = Some(destination.join(candidate));
                        break;
                    }
                    Err(e)
                        if e.kind() == std::io::ErrorKind::AlreadyExists
                            || fs::symlink_metadata(&target).is_ok() =>
                    {
                        continue
                    }
                    Err(e) => return Err(write_error(e).into()),
                }
            }
            let published = published.ok_or("name_conflict_limit")?;
            if *dir && self.roots.len() == 1 {
                single_folder = Some(published);
            }
        }
        Ok(single_folder)
    }
}
fn clean_staging(core: &Core, path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    let base = fs::canonicalize(core.root.join("staging"))?;
    let resolved = fs::canonicalize(path)?;
    if !resolved.starts_with(&base) || resolved == base {
        return Err("invalid_name".into());
    }
    fs::remove_dir_all(resolved)?;
    Ok(())
}
impl Core {
    pub(super) fn decide_tree(
        &self,
        model: &mut Model,
        id: &str,
        accept: bool,
        destination: Option<PathBuf>,
    ) -> Result<bool> {
        let Some(offer) = model.tree_offers.values_mut().find(|v| v.id == id) else {
            return Ok(false);
        };
        if offer.expires <= now() || !model.saved.peers.contains_key(&offer.peer) {
            return Err("request_expired".into());
        }
        // A picker can finish after its stream disconnected. Its permission is
        // still for this exact authenticated peer, transfer ID and manifest.
        let live = model.tasks.get_mut(id);
        if offer.choice.is_some()
            || match &live {
                Some(t) => t.view.state != "offered",
                None => {
                    !accept
                        || destination.is_none()
                        || !model.saved.history.iter().any(|t| {
                            t.id == id
                                && t.state == "failed"
                                && t.error == "connection_or_io_failed"
                        })
                }
            }
        {
            return Err("invalid_task_state".into());
        }
        let destination =
            accept.then(|| destination.unwrap_or_else(|| self.inbox.join(&offer.peer[..16])));
        offer.choice = Some(match &destination {
            Some(path) => Choice::Accept(path.clone()),
            None => Choice::Decline,
        });
        offer.expires = now() + OFFER_TTL;
        if let Some(task) = live {
            task.decision = Some(accept);
            task.view.destination = destination;
            // Prevent the still-open card from offering a second picker.
            if accept {
                task.view.state = "transferring".into();
            }
            task.notify.notify_one();
        }
        Ok(true)
    }

    pub(super) async fn probe_receipt(self: &Arc<Self>, msg: &Value) -> Result<Value> {
        let peer = msg["peer"].as_str().ok_or("not_authorized")?;
        let paths: Vec<String> = serde_json::from_value(msg["paths"].clone())?;
        let prepared =
            tokio::task::spawn_blocking(move || scan(&paths, &AtomicBool::new(false))).await??;
        let conn = self.connect(peer).await?;
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(&mut send,&json!({"kind":"offer","layout":"tree-v2","version":1,"id":msg["id"],"entries":prepared.iter().map(|p|&p.entry).collect::<Vec<_>>()})).await?;
        send.finish()?;
        let answer = timeout(Duration::from_secs(5), wire::read(&mut recv)).await??;
        Ok(json!({"replayed_completed":answer["completed"]==true}))
    }
    pub(super) async fn send_prepared(
        self: &Arc<Self>,
        id: &str,
        peer: &str,
        items: Vec<Prepared>,
    ) -> Result<()> {
        let total = items.iter().map(|p| p.entry.size).sum();
        if let Some(task) = self.model.lock().await.tasks.get_mut(id) {
            task.view.total = total;
            task.view.item_count = items.len() as u64;
        }
        for attempt in 0..=5u32 {
            let work = async {
                let conn = self.connect(peer).await?;
                let (mut send, mut recv) = conn.open_bi().await?;
                wire::write(
                    &mut send,
                    &json!({"kind":"ping","addr":self.ep.addr(),"version":1}),
                )
                .await?;
                send.finish()?;
                let hello = timeout(Duration::from_secs(5), wire::read(&mut recv)).await??;
                let tree = hello["capabilities"]
                    .as_array()
                    .is_some_and(|v| v.iter().any(|c| c == "tree-resume-v2"));
                if let Some(t) = self.model.lock().await.tasks.get_mut(id) {
                    t.view.resumable = tree;
                }
                if tree {
                    self.send_tree(id, conn, &items).await
                } else {
                    if items.len() > 64
                        || items
                            .iter()
                            .any(|p| p.entry.dir || p.entry.rel.contains('/'))
                    {
                        return Err("peer_version_old".into());
                    }
                    let flat = items.iter().filter_map(|p| p.source.clone()).collect();
                    self.send_files(id, peer, flat).await
                }
            };
            let result =
                tokio::select! {result=work=>result,_=self.cancelled(id)=>Err("cancelled".into())};
            match result {
                Ok(()) => return Ok(()),
                Err(e) => {
                    let code = safe_error(&e.to_string());
                    if attempt == 5
                        || matches!(
                            code.as_str(),
                            "peer_declined"
                                | "cancelled"
                                | "source_changed"
                                | "hash_mismatch"
                                | "peer_version_old"
                                | "no_space"
                                | "invalid_name"
                                | "message_limit"
                                | "not_authorized"
                                | "receive_directory"
                                | "file_write_failed"
                                | "receive_filesystem_unsupported"
                                | "name_conflict_limit"
                        )
                    {
                        return Err(e);
                    }
                    let done = self
                        .model
                        .lock()
                        .await
                        .tasks
                        .get(id)
                        .map_or(0, |t| t.view.done);
                    self.progress(id, done, "retrying").await;
                    tokio::select! {_=tokio::time::sleep(Duration::from_secs(1u64<<attempt))=>{},_=self.cancelled(id)=>return Err("cancelled".into())}
                }
            }
        }
        Err("connection_or_io_failed".into())
    }
    async fn send_tree(&self, id: &str, conn: Connection, items: &[Prepared]) -> Result<()> {
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(&mut send,&json!({"kind":"offer","layout":"tree-v2","version":1,"addr":self.ep.addr(),"id":id,"entries":items.iter().map(|p|&p.entry).collect::<Vec<_>>()})).await?;
        let response = timeout(Duration::from_secs(125), wire::read(&mut recv)).await??;
        if response["accepted"] != true {
            return Err("peer_declined".into());
        }
        if response["completed"] == true {
            let total = items.iter().map(|p| p.entry.size).sum();
            self.progress(id, total, "verifying").await;
            return Ok(());
        }
        let proposed: Vec<u64> = serde_json::from_value(response["offsets"].clone())?;
        let hashes: Vec<String> = serde_json::from_value(response["prefixes"].clone())?;
        if proposed.len() != items.len() || hashes.len() != items.len() {
            return Err("hash_mismatch".into());
        }
        let mut offsets = vec![];
        for (i, p) in items.iter().enumerate() {
            let n = proposed[i];
            if n > p.entry.size {
                return Err("hash_mismatch".into());
            }
            let offset = if n == 0 {
                0
            } else if let Some(s) = &p.source {
                if prefix(&s.path, n)? == hashes[i] {
                    n
                } else {
                    0
                }
            } else {
                0
            };
            offsets.push(offset);
        }
        wire::write(&mut send, &json!({"offsets":offsets})).await?;
        let mut done = offsets.iter().sum();
        if let Some(t) = self.model.lock().await.tasks.get_mut(id) {
            t.view.resumed_bytes = done;
        }
        self.progress(id, done, "transferring").await;
        let mut buffer = vec![0u8; BLOCK];
        for (i, p) in items.iter().enumerate() {
            let Some(source) = &p.source else { continue };
            let mut file = fs::File::open(&source.path)?;
            let meta = file.metadata()?;
            if meta.len() != p.entry.size || meta.modified()? != source.modified {
                return Err("source_changed".into());
            }
            file.seek(SeekFrom::Start(offsets[i]))?;
            let mut left = p.entry.size - offsets[i];
            while left > 0 {
                let n = file.read(&mut buffer[..std::cmp::min(left, BLOCK as u64) as usize])?;
                if n == 0 {
                    return Err("source_changed".into());
                }
                timeout(Duration::from_secs(30), send.write_all(&buffer[..n])).await??;
                left -= n as u64;
                done += n as u64;
                self.progress(id, done, "transferring").await;
            }
            if file.metadata()?.modified()? != source.modified {
                return Err("source_changed".into());
            }
        }
        send.finish()?;
        self.progress(id, done, "verifying").await;
        // The receiver may have to copy verified data onto a different disk.
        let ack = timeout(Duration::from_secs(900), wire::read(&mut recv)).await??;
        if ack["verified"] != true {
            if let Some(code) = ack["error"].as_str().filter(|code| delivery_error(code)) {
                return Err(code.to_owned().into());
            }
            return Err("hash_mismatch".into());
        }
        Ok(())
    }
    pub async fn receive_tree(
        &self,
        conn: Connection,
        mut send: SendStream,
        mut recv: RecvStream,
        msg: Value,
    ) -> Result<()> {
        if msg["version"] != 1 {
            return Err("protocol_mismatch".into());
        }
        let _slot = self.slots.try_acquire().map_err(|_| "transfer_busy")?;
        let task_id = msg["id"].as_str().ok_or("invalid_name")?;
        if task_id.len() != 32 || !task_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("invalid_name".into());
        }
        let entries: Vec<Entry> = serde_json::from_value(msg["entries"].clone())?;
        let total = validate_manifest(&entries)?;
        let peer = conn.remote_id().to_string();
        let digest = blake3::hash(&serde_json::to_vec(&entries)?)
            .to_hex()
            .to_string();
        let receipt_dir = self.root.join("receipts").join(&peer);
        private_dir(&receipt_dir)?;
        let receipt = receipt_dir.join(format!("{task_id}.json"));
        if receipt.exists() {
            let old: Value = serde_json::from_slice(&fs::read(&receipt)?)?;
            if old["manifest"] != digest {
                return Err("source_changed".into());
            }
            wire::write(&mut send, &json!({"accepted":true,"completed":true})).await?;
            send.finish()?;
            return Ok(());
        }
        let remote_key = format!("{peer}/{task_id}");
        let stage_key = format!("{peer}/{digest}");
        let stage_lock = {
            let mut m = self.model.lock().await;
            m.staging_locks
                .retain(|_, lock| Arc::strong_count(lock) > 1 || lock.available_permits() == 0);
            m.staging_locks
                .entry(stage_key)
                .or_insert_with(|| Arc::new(Semaphore::new(1)))
                .clone()
        };
        let _staging_permit = stage_lock
            .try_acquire_owned()
            .map_err(|_| "transfer_busy")?;
        let staging = self.root.join("staging").join(&peer).join(&digest);
        private_dir(&staging)?;
        let notify = Arc::new(Notify::new());
        let id = {
            let mut m = self.model.lock().await;
            let live: std::collections::BTreeSet<_> = m.tasks.keys().cloned().collect();
            m.tree_offers
                .retain(|_, offer| offer.expires > now() || live.contains(&offer.id));
            if m.tree_offers.len() >= MAX_PENDING_OFFERS && !m.tree_offers.contains_key(&remote_key)
            {
                return Err("transfer_busy".into());
            }
            let offer = m
                .tree_offers
                .entry(remote_key.clone())
                .or_insert_with(|| IncomingOffer {
                    id: random_id(),
                    peer: peer.clone(),
                    digest: digest.clone(),
                    expires: now() + OFFER_TTL,
                    choice: None,
                });
            if offer.digest != digest {
                return Err("source_changed".into());
            }
            offer.expires = now() + OFFER_TTL;
            let id = offer.id.clone();
            let (destination, decision) = match &offer.choice {
                Some(Choice::Accept(path)) => (Some(path.clone()), Some(true)),
                Some(Choice::Decline) => (None, Some(false)),
                None => (None, None),
            };
            let view = Transfer {
                destination,
                resumable: true,
                item_count: entries.len() as u64,
                resumed_bytes: 0,
                id: id.clone(),
                peer: peer.clone(),
                direction: "receive".into(),
                names: entries.iter().take(3).map(|e| e.rel.clone()).collect(),
                total,
                done: 0,
                state: if decision.is_some() {
                    "transferring"
                } else {
                    "offered"
                }
                .into(),
                error: String::new(),
                updated: now(),
            };
            m.partial_jobs
                .insert(remote_key.clone(), (id.clone(), staging.clone()));
            m.tasks.insert(
                id.clone(),
                Task {
                    cancel_notify: Arc::new(Notify::new()),
                    cancel: Arc::new(AtomicBool::new(false)),
                    view,
                    decision,
                    notify: notify.clone(),
                    connection: Some(conn),
                },
            );
            id
        };
        let mut awaiting_receipt = false;
        let body = async {
            let choice = async {
                loop {
                    let wait = notify.notified();
                    if let Some(choice) = self
                        .model
                        .lock()
                        .await
                        .tasks
                        .get(&id)
                        .and_then(|t| t.decision)
                    {
                        break choice;
                    }
                    wait.await;
                }
            };
            let mut early = [0u8; 1];
            let accepted = tokio::select! {
                answer=timeout(Duration::from_secs(120),choice)=>answer.unwrap_or(false),
                _=recv.read(&mut early)=>return Err("connection_or_io_failed".into()),
            };
            if !accepted {
                wire::write(&mut send, &json!({"accepted":false})).await?;
                send.finish()?;
                return Err("peer_declined".into());
            }
            let destination = {
                let mut m = self.model.lock().await;
                let t = m.tasks.get_mut(&id).ok_or("task_missing")?;
                t.view
                    .destination
                    .clone()
                    .unwrap_or_else(|| self.inbox.join(&peer[..16]))
            };
            let mut offsets = vec![];
            let mut prefixes = vec![];
            for (i, entry) in entries.iter().enumerate() {
                let part = staging.join(format!("{i}.part"));
                let n = if !entry.dir && part.exists() {
                    let meta = fs::symlink_metadata(&part)?;
                    reject_link(&meta)?;
                    if !meta.is_file() || meta.len() > entry.size {
                        0
                    } else {
                        meta.len()
                    }
                } else {
                    0
                };
                offsets.push(n);
                prefixes.push(if n > 0 {
                    prefix(&part, n)?
                } else {
                    blake3::hash(b"").to_hex().to_string()
                });
            }
            wire::write(
                &mut send,
                &json!({"accepted":true,"offsets":offsets,"prefixes":prefixes}),
            )
            .await?;
            let chosen = timeout(Duration::from_secs(30), wire::read(&mut recv)).await??;
            let chosen: Vec<u64> = serde_json::from_value(chosen["offsets"].clone())?;
            if chosen.len() != entries.len()
                || chosen
                    .iter()
                    .zip(&offsets)
                    .any(|(n, off)| *n != 0 && n != off)
            {
                return Err("hash_mismatch".into());
            }
            let mut done = chosen.iter().sum();
            if let Some(t) = self.model.lock().await.tasks.get_mut(&id) {
                t.view.resumed_bytes = done;
            }
            let mut buffer = vec![0u8; BLOCK];
            for (i, entry) in entries.iter().enumerate() {
                if entry.dir {
                    continue;
                }
                let part = staging.join(format!("{i}.part"));
                let mut options = fs::OpenOptions::new();
                options.read(true).write(true).create(true).truncate(false);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let mut file = options.open(&part)?;
                file.set_len(chosen[i])?;
                file.seek(SeekFrom::Start(chosen[i]))?;
                let mut left = entry.size - chosen[i];
                while left > 0 {
                    let n = std::cmp::min(left, BLOCK as u64) as usize;
                    let n = timeout(Duration::from_secs(30), recv.read(&mut buffer[..n]))
                        .await??
                        .ok_or("unexpected_file_end")?;
                    if n == 0 {
                        return Err("unexpected_file_end".into());
                    }
                    file.write_all(&buffer[..n]).map_err(|e| {
                        if e.kind() == std::io::ErrorKind::StorageFull {
                            "no_space"
                        } else {
                            "file_write_failed"
                        }
                    })?;
                    left -= n as u64;
                    done += n as u64;
                    self.progress(&id, done, "transferring").await;
                }
                file.sync_all().map_err(write_error)?;
                drop(file);
                if prefix(&part, entry.size)? != entry.hash {
                    return Err("hash_mismatch".into());
                }
            }
            if timeout(Duration::from_secs(30), recv.read(&mut buffer[..1]))
                .await??
                .is_some()
            {
                return Err("unexpected_file_content".into());
            }
            self.progress(&id, done, "verifying").await;
            awaiting_receipt = true;
            let cancel = self
                .model
                .lock()
                .await
                .tasks
                .get(&id)
                .ok_or("task_missing")?
                .cancel
                .clone();
            let prepared = {
                let destination = destination.clone();
                let staging = staging.clone();
                tokio::task::spawn_blocking(move || {
                    Delivery::prepare(&destination, &staging, &entries, &cancel)
                })
                .await??
            };
            {
                let mut m = self.model.lock().await;
                if !m.saved.peers.contains_key(&peer) {
                    return Err("not_authorized".into());
                }
                let task = m.tasks.get_mut(&id).ok_or("task_missing")?;
                if task.cancel.load(Ordering::Relaxed) {
                    return Err("cancelled".into());
                }
                let saved_folder = prepared.publish(&destination)?;
                task.view.destination = Some(saved_folder.unwrap_or(destination));
            }
            atomic_write(
                &receipt,
                &serde_json::to_vec(&json!({"manifest":digest,"completed":now()}))?,
            )
            .map_err(|_| "file_write_failed")?;
            Ok(())
        };
        let result: Result<()> =
            tokio::select! {result=body=>result,_=self.cancelled(&id)=>Err("cancelled".into())};
        // A lost reply does not invalidate files already saved and receipted.
        let ack = match &result {
            Ok(()) => Some(json!({"verified":true})),
            Err(error) if awaiting_receipt => {
                let code = safe_error(&error.to_string());
                delivery_error(&code).then(|| json!({"verified":false,"error":code}))
            }
            _ => None,
        };
        if let Some(ack) = ack {
            if timeout(Duration::from_secs(5), wire::write(&mut send, &ack))
                .await
                .is_ok_and(|r| r.is_ok())
            {
                let _ = send.finish();
            }
        }
        let cancelled = self
            .model
            .lock()
            .await
            .tasks
            .get(&id)
            .is_some_and(|t| t.view.state == "cancelled");
        if (result.is_ok() || cancelled) && clean_staging(self, &staging).is_err() {
            eprintln!("candidate_staging_cleanup_failed");
        }
        if result.is_ok() {
            let mut m = self.model.lock().await;
            m.tree_offers.remove(&remote_key);
            m.partial_jobs.remove(&remote_key);
        }
        self.finish_task(&id, result).await;
        Ok(())
    }
}

impl Core {
    pub(super) async fn send_stop(
        self: &Arc<Self>,
        peer: &str,
        id: &str,
        pause: bool,
    ) -> Result<()> {
        let conn = self.connect(peer).await?;
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(
            &mut send,
            &json!({"kind":if pause{"pause_transfer"}else{"cancel_transfer"},"id":id}),
        )
        .await?;
        send.finish()?;
        timeout(Duration::from_secs(3), wire::read(&mut recv)).await??;
        Ok(())
    }
    pub(super) async fn stop_incoming(&self, peer: &str, msg: &Value) -> Result<()> {
        let id = msg["id"].as_str().ok_or("invalid_name")?;
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("invalid_name".into());
        }
        let pause = msg["kind"] == "pause_transfer";
        let mut m = self.model.lock().await;
        let job = m.partial_jobs.get(&format!("{peer}/{id}")).cloned();
        let local = if m.tasks.get(id).is_some_and(|t| t.view.peer == peer)
            || m.saved.history.iter().any(|t| t.id == id && t.peer == peer)
        {
            Some(id.to_owned())
        } else {
            job.as_ref().map(|j| j.0.clone())
        };
        let mut active = false;
        if let Some(local) = &local {
            if !pause {
                cancel_incoming_offer(&mut m, local);
            }
            if let Some(task) = m.tasks.get_mut(local) {
                active = true;
                task.view.state = if pause { "paused" } else { "cancelled" }.into();
                task.cancel.store(true, Ordering::Relaxed);
                task.cancel_notify.notify_one();
                task.decision = Some(false);
                task.notify.notify_one();
            }
            if !active {
                if let Some(t) = m
                    .saved
                    .history
                    .iter_mut()
                    .find(|t| t.id == *local && t.peer == peer && t.state != "completed")
                {
                    t.state = if pause { "paused" } else { "cancelled" }.into();
                    t.error.clear();
                    self.persist(&m)?;
                }
            }
        }
        let may_clean = job.as_ref().is_some_and(|j| {
            !m.partial_jobs
                .values()
                .any(|other| other.1 == j.1 && other.0 != j.0 && m.tasks.contains_key(&other.0))
        });
        drop(m);
        if !pause && !active && may_clean {
            if let Some((_, path)) = job {
                clean_staging(self, &path)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tree_paths_are_bounded() {
        for bad in ["../x", "/x", "a//b", "a/CON.txt", "a/C:/b", "a/./b", "a/.."] {
            assert!(relative(bad).is_err(), "{bad}");
        }
        assert!(relative("中文/日本語/Русский/😀.txt").is_ok());
    }
    #[test]
    fn hash_prefix_detects_corrupted_resume() -> Result<()> {
        let file = std::env::temp_dir().join(random_id());
        fs::write(&file, b"original data")?;
        let before = prefix(&file, 8)?;
        fs::write(&file, b"tampered data")?;
        assert_ne!(before, prefix(&file, 8)?);
        fs::remove_file(file)?;
        Ok(())
    }

    fn entry(rel: &str, directory: bool, contents: &[u8]) -> Entry {
        Entry {
            rel: rel.into(),
            dir: directory,
            size: contents.len() as u64,
            hash: blake3::hash(contents).to_hex().to_string(),
            mtime: now(),
        }
    }

    #[test]
    fn folder_is_published_complete_and_does_not_replace_an_existing_empty_folder() -> Result<()> {
        let scratch = std::env::temp_dir().join(random_id());
        fs::create_dir(&scratch)?;
        let _cleanup = Delivery {
            work: scratch.clone(),
            roots: vec![],
        };
        let incoming = scratch.join("cache");
        let destination = scratch.join("selected");
        fs::create_dir(&incoming)?;
        fs::create_dir(&destination)?;
        let entries = [
            entry("再次上会版", true, b""),
            entry("再次上会版/附件", true, b""),
            entry("再次上会版/附件/资料.docx", false, b"document bytes"),
            entry("再次上会版/空目录", true, b""),
        ];
        let cancel = AtomicBool::new(false);
        validate_manifest(&entries)?;
        // Simulate a dropped connection / incomplete staged file.
        fs::write(incoming.join("2.part"), b"partial")?;
        assert!(Delivery::prepare(&destination, &incoming, &entries, &cancel).is_err());
        assert_eq!(fs::read_dir(&destination)?.count(), 0);
        fs::write(incoming.join("2.part"), b"document bytes")?;
        let ready = Delivery::prepare(&destination, &incoming, &entries, &cancel)?;
        assert!(!destination.join("再次上会版").exists());
        fs::create_dir(destination.join("再次上会版"))?;
        let saved = ready.publish(&destination)?.ok_or("missing_folder")?;
        drop(ready);
        assert_eq!(saved, destination.join("再次上会版 (2)"));
        assert_eq!(fs::read_dir(destination.join("再次上会版"))?.count(), 0);
        assert_eq!(fs::read(saved.join("附件/资料.docx"))?, b"document bytes");
        assert!(saved.join("空目录").is_dir());
        fs::write(incoming.join("2.part"), b"retry data")?;
        assert_eq!(fs::read(saved.join("附件/资料.docx"))?, b"document bytes");
        assert_eq!(fs::read_dir(&destination)?.count(), 2);
        Ok(())
    }

    #[test]
    fn malformed_tree_cannot_publish_undeclared_or_file_parents() {
        assert!(validate_manifest(&[entry("absent/child", false, b"x")]).is_err());
        assert!(
            validate_manifest(&[entry("file", false, b"x"), entry("file/child", false, b"y")])
                .is_err()
        );
    }
}
