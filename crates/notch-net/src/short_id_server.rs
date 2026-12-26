//! Private to the standalone binary. The desktop library only includes the client.
use iroh::{Endpoint, EndpointId, SecretKey};
use notch_net::short_id::{Result, ALPN};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    future::Future,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{sync::Semaphore, time::timeout};

#[cfg(test)]
#[path = "short_id_server_tests.rs"]
mod tests;

const LIMIT: usize = 8 * 1024 * 1024;
const MAX_IDS: usize = 65536;
const TTL: Duration = Duration::from_secs(120);
const DENIED: &[u8] = &[1];
const BUSY: &[u8] = &[2];

fn check_root(root: &Path) -> Result<()> {
    let m = fs::symlink_metadata(root)?;
    if !root.is_absolute() || !m.is_dir() || m.is_symlink() {
        return Err("registry_directory".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if m.permissions().mode() & 0o077 != 0 {
            return Err("registry_directory_permissions".into());
        }
    }
    Ok(())
}

fn create(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}

fn check_file(path: &Path) -> Result<()> {
    let m = fs::symlink_metadata(path)?;
    if !m.is_file() || m.is_symlink() {
        return Err("registry_file".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if m.permissions().mode() & 0o077 != 0 {
            return Err("registry_file_permissions".into());
        }
    }
    Ok(())
}

fn read(path: &Path, max: usize) -> Result<Vec<u8>> {
    check_file(path)?;
    let mut buf = Vec::new();
    File::open(path)?
        .take(max as u64 + 1)
        .read_to_end(&mut buf)?;
    if buf.len() > max {
        return Err("registry_file_limit".into());
    }
    Ok(buf)
}

pub fn initialize(root: &Path) -> Result<EndpointId> {
    // Refuse an existing directory. A partial initialization must be inspected.
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(root)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(root)?;
    check_root(root)?;
    let key = SecretKey::generate();
    create(&root.join("identity"), &key.to_bytes())?;
    create(&root.join("publishers"), b"")?;
    create(&root.join("registry.log"), b"NS-SHORT-ID-1\n")?;
    #[cfg(unix)]
    {
        File::open(root)?.sync_all()?;
    }
    Ok(key.public())
}

pub fn identity(root: &Path) -> Result<SecretKey> {
    check_root(root)?;
    let b: [u8; 32] = read(&root.join("identity"), 32)?
        .try_into()
        .map_err(|_| "registry_bad_key")?;
    Ok(SecretKey::from_bytes(&b))
}

pub struct Store {
    file: File,
    poisoned: bool,
    size: usize,
    allowed: HashSet<EndpointId>,
    assigned: HashMap<EndpointId, String>,
    owners: HashMap<String, EndpointId>,
    revoked: HashSet<EndpointId>,
    visible: HashMap<EndpointId, Instant>,
    rates: HashMap<EndpointId, u16>,
    epoch: Instant,
    total: usize,
}

fn digits(s: &[u8]) -> bool {
    s.len() == 9 && s.iter().all(u8::is_ascii_digit)
}
fn preferred(peer: EndpointId) -> String {
    let hash = blake3::derive_key("notchshare device id v1", peer.as_bytes());
    let mut b = [0; 8];
    b.copy_from_slice(&hash[..8]);
    format!("{:09}", u64::from_be_bytes(b) % 1_000_000_000)
}

impl Store {
    pub fn open(root: &Path) -> Result<Self> {
        check_root(root)?;
        let mut allowed = HashSet::new();
        for line in std::str::from_utf8(&read(&root.join("publishers"), 512 * 1024)?)?.lines() {
            if !line.is_empty() {
                allowed.insert(line.parse::<EndpointId>()?);
            }
        }
        if allowed.len() > 4096 {
            return Err("registry_allowlist_limit".into());
        }
        let path = root.join("registry.log");
        check_file(&path)?;
        let mut file = OpenOptions::new().read(true).append(true).open(path)?;
        file.try_lock().map_err(|_| "registry_locked")?;
        let mut b = String::new();
        (&mut file).take(LIMIT as u64 + 1).read_to_string(&mut b)?;
        if b.len() > LIMIT || !b.ends_with('\n') {
            return Err("registry_corrupt".into());
        }
        let mut lines = b.lines();
        if lines.next() != Some("NS-SHORT-ID-1") {
            return Err("registry_corrupt".into());
        }
        let mut s = Self {
            file,
            poisoned: false,
            size: b.len(),
            allowed,
            assigned: HashMap::new(),
            owners: HashMap::new(),
            revoked: HashSet::new(),
            visible: HashMap::new(),
            rates: HashMap::new(),
            epoch: Instant::now(),
            total: 0,
        };
        for line in lines {
            let mut parts = line.split(' ');
            let (Some(op), Some(id), Some(key), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                return Err("registry_corrupt".into());
            };
            if !digits(id.as_bytes()) {
                return Err("registry_corrupt".into());
            }
            let key = key.parse::<EndpointId>()?;
            match op {
                "+" if s.owners.len() < MAX_IDS
                    && !s.owners.contains_key(id)
                    && !s.assigned.contains_key(&key) =>
                {
                    s.assigned.insert(key, id.into());
                    s.owners.insert(id.into(), key);
                }
                "-" if s.owners.get(id) == Some(&key) && s.revoked.insert(key) => {}
                _ => return Err("registry_corrupt".into()),
            }
        }
        Ok(s)
    }

    fn append(&mut self, op: char, id: &str, peer: EndpointId) -> Result<()> {
        let line = format!("{op} {id} {peer}\n");
        // Reserve room for every matching revocation even at full registration capacity.
        if self.poisoned
            || (op == '+'
                && self.size + line.len() * (self.owners.len() - self.revoked.len() + 2) > LIMIT)
            || self.size + line.len() > LIMIT
        {
            return Err("registry_storage".into());
        }
        self.poisoned = true;
        self.file.write_all(line.as_bytes())?;
        self.file.sync_data()?;
        self.size += line.len();
        self.poisoned = false;
        Ok(())
    }

    fn assign(&mut self, peer: EndpointId, first: &str) -> Result<String> {
        if let Some(n) = self.assigned.get(&peer) {
            return Ok(n.clone());
        }
        if self.owners.len() >= MAX_IDS {
            return Err("registry_full".into());
        }
        let mut number = first.to_owned();
        for _ in 0..32 {
            if !self.owners.contains_key(&number) {
                self.append('+', &number, peer)?;
                self.assigned.insert(peer, number.clone());
                self.owners.insert(number.clone(), peer);
                return Ok(number);
            }
            number = format!("{:09}", rand::random_range(0u32..1_000_000_000));
        }
        Err("registry_busy".into())
    }

    pub fn admin_revoke(&mut self, peer: EndpointId) -> Result<()> {
        if self.revoked.contains(&peer) {
            return Ok(());
        }
        let id = self.assigned.get(&peer).ok_or("registry_missing")?.clone();
        self.append('-', &id, peer)?;
        self.revoked.insert(peer);
        self.visible.remove(&peer);
        Ok(())
    }

    fn handle(&mut self, peer: EndpointId, q: &[u8], now: Instant) -> Result<Vec<u8>> {
        if self.poisoned {
            return Ok(DENIED.into());
        }
        if now.duration_since(self.epoch) >= Duration::from_secs(60) {
            self.rates.clear();
            self.total = 0;
            self.epoch = now;
            self.visible.retain(|_, d| *d > now);
        }
        // Bound both work and identities held in memory, including rotating callers.
        if self.total >= 1200 {
            return Ok(BUSY.into());
        }
        self.total += 1;
        let count = self.rates.entry(peer).or_default();
        if *count >= 30 {
            return Ok(BUSY.into());
        }
        *count += 1;
        let Some((&op, data)) = q.split_first() else {
            return Ok(DENIED.into());
        };
        if self.revoked.contains(&peer) {
            return Ok(DENIED.into());
        }
        if op == 4 && digits(data) {
            let Some(owner) = self.owners.get(std::str::from_utf8(data)?) else {
                return Ok(DENIED.into());
            };
            if !self.allowed.contains(owner) || !self.visible.get(owner).is_some_and(|v| *v > now) {
                return Ok(DENIED.into());
            }
            let mut response = vec![0];
            response.extend_from_slice(owner.as_bytes());
            return Ok(response);
        }
        if !self.allowed.contains(&peer) {
            return Ok(DENIED.into());
        }
        if op == 1 && digits(data) && data == preferred(peer).as_bytes() {
            let assigned = self.assign(peer, std::str::from_utf8(data)?)?;
            let mut response = vec![0];
            response.extend_from_slice(assigned.as_bytes());
            return Ok(response);
        }
        if !data.is_empty() || !self.assigned.contains_key(&peer) {
            return Ok(DENIED.into());
        }
        match op {
            2 => {
                self.visible.insert(peer, now + TTL);
            }
            3 => {
                self.visible.remove(&peer);
            }
            5 => self.admin_revoke(peer)?,
            _ => return Ok(DENIED.into()),
        };
        Ok(vec![0])
    }
}

pub async fn serve<F: Future>(ep: Endpoint, store: Store, stop: F) -> Result<()> {
    let store = Arc::new(Mutex::new(store));
    let clients = Arc::new(Semaphore::new(32));
    let writes = Arc::new(Semaphore::new(8));
    let mut tasks = tokio::task::JoinSet::new();
    tokio::pin!(stop);
    loop {
        tokio::select! {
            _=&mut stop=>break,
            Some(_)=tasks.join_next(), if !tasks.is_empty()=>{},
            incoming=ep.accept()=>{
                let Some(incoming)=incoming else{break;};
                let Ok(slot)=clients.clone().try_acquire_owned() else{incoming.refuse();continue;};
                let state=store.clone();let writes=writes.clone();
                tasks.spawn(async move{
                    let _slot=slot;
                    let _=timeout(Duration::from_secs(6),async move{
                        let conn=incoming.await?;
                        if conn.alpn()!=ALPN{return Err("registry_protocol".into());}
                        let peer=conn.remote_id();
                        let (mut tx,mut rx)=conn.accept_bi().await?;
                        let q=rx.read_to_end(10).await?;
                        let response=if let Ok(slot)=writes.try_acquire_owned(){
                            let deadline=Instant::now()+Duration::from_secs(2);
                            tokio::task::spawn_blocking(move||{
                                let _slot=slot;
                                let Ok(mut s)=state.lock() else{return DENIED.to_vec();};
                                let now=Instant::now();
                                if now>=deadline{return BUSY.to_vec();}
                                s.handle(peer,&q,now).unwrap_or_else(|_|DENIED.to_vec())
                            }).await?
                        }else{BUSY.to_vec()};
                        tx.write_all(&response).await?;tx.finish()?;
                        let _=tx.stopped().await;
                        Ok::<(),Box<dyn std::error::Error+Send+Sync>>(())
                    }).await;
                });
            }
        }
    }
    tasks.shutdown().await;
    ep.close().await;
    Ok(())
}
