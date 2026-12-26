//! Non-root server agent. No desktop Core, command execution or website login.
use iroh::{
    endpoint::{presets, Connection, QuicTransportConfig},
    Endpoint, EndpointAddr, SecretKey,
};
use notch_modules::{
    atomic_json,
    captcha::{self, Board},
    private_dir, random_id, wire, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    sync::{Mutex, Notify, Semaphore},
    time::timeout,
};
pub const ALPN: &[u8] = b"mod/server-ops";
pub mod telemetry;
#[cfg(test)]
mod tests;
#[derive(Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub addr: EndpointAddr,
}
struct Pair {
    peer: String,
    name: String,
    code: String,
    expires: u64,
    decision: Option<bool>,
}
struct State {
    devices: BTreeMap<String, Device>,
    pairs: BTreeMap<String, Pair>,
    invitation: Option<(String, u64)>,
    failures: u8,
    locked_until: u64,
    connections: BTreeMap<String, Vec<Connection>>,
}
pub struct Agent {
    pub ep: Endpoint,
    pub root: PathBuf,
    pub name: String,
    state: Mutex<State>,
    pub board: Mutex<Board>,
    changed: Notify,
    telemetry: Mutex<(u64, Option<Value>)>,
    sites: Mutex<notch_modules::sites::SiteBoard>,
    sampling_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    stop_sampling: Notify,
    admin: String,
    producer: String,
    _lock: fs::File,
    running: AtomicBool,
}

pub fn secret_file(path: &Path, bytes: usize) -> Result<Vec<u8>> {
    if path.is_symlink() {
        return Err("agent_storage".into());
    }
    if path.exists() {
        let value = fs::read(path)?;
        if value.len() != bytes {
            return Err("agent_storage".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if fs::metadata(path)?.permissions().mode() & 0o077 != 0 {
                return Err("agent_storage_permissions".into());
            }
        }
        return Ok(value);
    }
    let value: Vec<u8> = (0..bytes).map(|_| rand::random::<u8>()).collect();
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    let mut file = options.open(path)?;
    file.write_all(&value)?;
    file.sync_all()?;
    Ok(value)
}
pub fn token(path: &Path) -> Result<String> {
    Ok(secret_file(path, 32)?
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
fn label(value: &Value, key: &str) -> Result<String> {
    captcha::text(value, key, 128)
}
fn sas(conn: &Connection) -> Result<String> {
    let mut b = [0; 32];
    conn.export_keying_material(&mut b, b"notchshare-server-ops-sas-v1", b"server-role")
        .map_err(|_| "agent_pair_failed")?;
    Ok(format!(
        "{:06}",
        u32::from_be_bytes([b[0], b[1], b[2], b[3]]) % 1_000_000
    ))
}

impl Agent {
    pub async fn start(root: PathBuf, name: String, direct: bool) -> Result<Arc<Self>> {
        if !root.is_absolute()
            || name.is_empty()
            || name.len() > 128
            || name.chars().any(char::is_control)
        {
            return Err("agent_configuration".into());
        }
        private_dir(&root)?;
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lock = options.open(root.join("agent.lock"))?;
        lock.try_lock().map_err(|_| "agent_already_running")?;
        let bytes = secret_file(&root.join("identity.key"), 32)?;
        let key: [u8; 32] = bytes.try_into().map_err(|_| "agent_storage")?;
        let admin = token(&root.join("admin-token"))?;
        let producer = token(&root.join("api-token"))?;
        let trust = root.join("devices.json");
        let devices = if trust.exists() {
            serde_json::from_slice(&fs::read(trust)?).map_err(|_| "agent_storage")?
        } else {
            BTreeMap::new()
        };
        let mut board = Board::default();
        let recovery = root.join("recovery.json");
        if recovery.exists() {
            let v: Value =
                serde_json::from_slice(&fs::read(recovery)?).map_err(|_| "agent_storage")?;
            board = Board::restore(&v, captcha::now())?;
        }
        let site_file = root.join("site-ops.json");
        let sites = if site_file.exists() {
            if site_file.is_symlink() || fs::metadata(&site_file)?.len() > 4 * 1024 * 1024 {
                return Err("agent_storage".into());
            }
            let value: notch_modules::sites::SiteBoard =
                serde_json::from_slice(&fs::read(site_file)?).map_err(|_| "agent_storage")?;
            notch_modules::sites::validate_snapshot(&value.snapshot())?;
            if value.relay.len() > 64 {
                return Err("agent_storage".into());
            }
            value
        } else {
            notch_modules::sites::SiteBoard::default()
        };
        let builder = if direct {
            Endpoint::builder(presets::Minimal)
        } else {
            Endpoint::builder(presets::N0)
        };
        let builder = builder
            .secret_key(SecretKey::from_bytes(&key))
            .alpns(vec![ALPN.to_vec()])
            .transport_config(
                QuicTransportConfig::builder()
                    .enable_segmentation_offload(false)
                    .build(),
            );
        // Unit fixtures pair two endpoints on this machine. Do not advertise a
        // real interface or depend on LAN permissions for those ephemeral ports.
        #[cfg(test)]
        let builder = builder.clear_ip_transports().bind_addr("127.0.0.1:0")?;
        let ep = builder.bind().await?;
        let a = Arc::new(Self {
            ep,
            root,
            name,
            state: Mutex::new(State {
                devices,
                pairs: BTreeMap::new(),
                invitation: None,
                failures: 0,
                locked_until: 0,
                connections: BTreeMap::new(),
            }),
            board: Mutex::new(board),
            changed: Notify::new(),
            telemetry: Mutex::new((0, None)),
            sites: Mutex::new(sites),
            sampling_task: Mutex::new(None),
            stop_sampling: Notify::new(),
            admin,
            producer,
            _lock: lock,
            running: AtomicBool::new(true),
        });
        let c = a.clone();
        tokio::spawn(async move {
            c.accept().await;
        });
        let c = a.clone();
        *a.sampling_task.lock().await = Some(tokio::spawn(async move {
            let mut sampler = telemetry::Sampler::new(&c.root);
            while c.running.load(Ordering::SeqCst) {
                let next = tokio::time::Instant::now() + telemetry::INTERVAL;
                let sampled = tokio::task::spawn_blocking(move || {
                    let value = sampler.sample();
                    (sampler, value)
                })
                .await;
                let Ok((returned, value)) = sampled else {
                    eprintln!("server_ops_telemetry_failed");
                    break;
                };
                sampler = returned;
                if !c.running.load(Ordering::SeqCst) {
                    break;
                }
                {
                    let mut t = c.telemetry.lock().await;
                    t.0 = t.0.wrapping_add(1);
                    t.1 = Some(value);
                }
                c.changed.notify_waiters();
                tokio::select! {
                    _ = tokio::time::sleep_until(next) => {},
                    _ = c.stop_sampling.notified() => break,
                }
            }
        }));
        let c = a.clone();
        tokio::spawn(async move {
            while c.running.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if c.mutate_board(|b| Ok(json!(b.expire(captcha::now()))))
                    .await
                    .is_err()
                {
                    eprintln!("server_ops_storage_failed");
                }
            }
        });
        Ok(a)
    }
    pub async fn shutdown(&self) {
        self.running.store(false, Ordering::SeqCst);
        self.stop_sampling.notify_one();
        self.changed.notify_waiters();
        if let Some(task) = self.sampling_task.lock().await.take() {
            let _ = task.await;
        }
        self.ep.close().await;
    }
    async fn mutate_board(
        &self,
        change: impl FnOnce(&mut Board) -> Result<Value>,
    ) -> Result<Value> {
        // Keep the snapshot/authorization boundary closed until durable commit succeeds.
        let mut b = self.board.lock().await;
        let previous = b.clone();
        let value = match change(&mut b) {
            Ok(value) => value,
            Err(error) => {
                *b = previous;
                return Err(error);
            }
        };
        if b.sequence != previous.sequence {
            if atomic_json(&self.root.join("recovery.json"), &b.persistent()).is_err() {
                *b = previous;
                return Err("agent_storage".into());
            }
            self.changed.notify_waiters();
        }
        Ok(value)
    }
    async fn mutate_sites<T>(
        &self,
        change: impl FnOnce(&mut notch_modules::sites::SiteBoard) -> Result<T>,
    ) -> Result<T> {
        let mut s = self.sites.lock().await;
        let previous = s.clone();
        let result = match change(&mut s) {
            Ok(v) => v,
            Err(e) => {
                *s = previous;
                return Err(e);
            }
        };
        if s.sequence != previous.sequence {
            if atomic_json(
                &self.root.join("site-ops.json"),
                &serde_json::to_value(&*s)?,
            )
            .is_err()
            {
                *s = previous;
                return Err("agent_storage".into());
            }
            self.changed.notify_waiters();
        }
        Ok(result)
    }
    async fn site_action(&self, peer: &str, action: &str, data: &Value) -> Result<Value> {
        let key = {
            let auth = self.state.lock().await;
            if !auth.devices.contains_key(peer) {
                return Err("server_ops_not_authorized".into());
            }
            self.mutate_sites(|s| s.enqueue(peer, action, data, captcha::now()))
                .await?
        };
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        loop {
            let notified = self.changed.notified();
            if !self.state.lock().await.devices.contains_key(peer) {
                return Err("server_ops_not_authorized".into());
            }
            if let Some(result) = self
                .sites
                .lock()
                .await
                .response(&key, peer, captcha::now())?
            {
                return Ok(result);
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("server_ops_offline".into());
            }
            tokio::select! {_=notified=>{},_=tokio::time::sleep(Duration::from_millis(100))=>{}}
        }
    }
    async fn accept(self: Arc<Self>) {
        let limit = Arc::new(Semaphore::new(16));
        while let Some(incoming) = self.ep.accept().await {
            let Ok(permit) = limit.clone().try_acquire_owned() else {
                incoming.refuse();
                continue;
            };
            let a = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                if let Ok(Ok(conn)) = timeout(Duration::from_secs(10), incoming).await {
                    a.connection(conn).await;
                }
            });
        }
    }
    async fn connection(self: Arc<Self>, conn: Connection) {
        let limit = Arc::new(Semaphore::new(8));
        loop {
            let Ok((send, recv)) = conn.accept_bi().await else {
                break;
            };
            let Ok(permit) = limit.clone().try_acquire_owned() else {
                drop(send);
                drop(recv);
                continue;
            };
            let a = self.clone();
            let c = conn.clone();
            tokio::spawn(async move {
                let _permit = permit;
                if a.stream(c, send, recv).await.is_err() {
                    eprintln!("server_ops_request_rejected");
                }
            });
        }
    }
    async fn stream(
        self: Arc<Self>,
        conn: Connection,
        mut send: iroh::endpoint::SendStream,
        mut recv: iroh::endpoint::RecvStream,
    ) -> Result<()> {
        let msg = timeout(Duration::from_secs(10), wire::read_limit(&mut recv, 8192)).await??;
        if msg["kind"] == "pair" {
            return self.pair(conn, send, recv, msg).await;
        }
        let peer = conn.remote_id().to_string();
        let name = {
            let mut s = self.state.lock().await;
            let name = s
                .devices
                .get(&peer)
                .ok_or("server_ops_not_authorized")?
                .name
                .clone();
            let connections = s.connections.entry(peer.clone()).or_default();
            connections.retain(|c| c.close_reason().is_none());
            if connections.len() < 8 {
                connections.push(conn.clone());
            }
            name
        };
        if msg["kind"] == "revoke_self" {
            // Persist revocation before acknowledging; close this final response
            // only after it has left the QUIC sender, so the client sees success.
            let mut s = self.state.lock().await;
            let mut devices = s.devices.clone();
            devices.remove(&peer);
            atomic_json(
                &self.root.join("devices.json"),
                &serde_json::to_value(&devices)?,
            )
            .map_err(|_| "agent_storage")?;
            s.devices = devices;
            let connections = s.connections.remove(&peer).unwrap_or_default();
            drop(s);
            wire::write(&mut send, &json!({"ok":true,"result":{"revoked":true}})).await?;
            send.finish()?;
            let _ = timeout(Duration::from_secs(2), send.stopped()).await;
            for c in connections {
                c.close(1u32.into(), b"revoked");
            }
            self.changed.notify_waiters();
            return Ok(());
        }
        if msg["kind"] == "watch" {
            let mut last = None;
            loop {
                if !self.state.lock().await.devices.contains_key(&peer) {
                    return Err("server_ops_not_authorized".into());
                }
                let waiting = self.changed.notified();
                let b = self.board.lock().await;
                let telemetry = self.telemetry.lock().await;
                let sites = self.sites.lock().await;
                if last != Some((b.sequence, telemetry.0, sites.sequence)) {
                    let mut view = b.snapshot(&peer);
                    view["server_now"] = json!(captcha::now());
                    view["telemetry"] = json!(telemetry.1);
                    view["site_ops"] = sites.snapshot();
                    last = Some((b.sequence, telemetry.0, sites.sequence));
                    drop(sites);
                    drop(telemetry);
                    drop(b);
                    timeout(
                        Duration::from_secs(10),
                        wire::write(&mut send, &json!({"kind":"snapshot","data":view})),
                    )
                    .await??;
                } else {
                    drop(sites);
                    drop(telemetry);
                    drop(b);
                }
                tokio::select! {_ = waiting=>{},_ = tokio::time::sleep(Duration::from_secs(1))=>{},_ = conn.closed()=>break}
            }
            return Ok(());
        }
        let response = if msg["kind"] == "action" {
            let action = msg["name"].as_str().ok_or("module_action")?;
            if [
                "repair_request",
                "repair_claim",
                "repair_heartbeat",
                "repair_result",
            ]
            .contains(&action)
            {
                let result = self.site_action(&peer, action, &msg["data"]).await;
                let reply = match result {
                    Ok(v) => json!({"ok":true,"result":v}),
                    Err(e) => json!({"ok":false,"error":notch_modules::error_code(&e.to_string())}),
                };
                wire::write(&mut send, &reply).await?;
                send.finish()?;
                return Ok(());
            }
            // Authorization and state transition share the authorization lock;
            // a completed revocation cannot race a later accepted answer.
            let s = self.state.lock().await;
            if !s.devices.contains_key(&peer) {
                return Err("server_ops_not_authorized".into());
            }
            let value = self
                .mutate_board(|b| b.action(&peer, action, &msg["data"], captcha::now(), &name))
                .await;
            drop(s);
            let value = match value {
                Ok(v) => v,
                Err(e) => {
                    wire::write(
                        &mut send,
                        &json!({"ok":false,"error":notch_modules::error_code(&e.to_string())}),
                    )
                    .await?;
                    send.finish()?;
                    return Ok(());
                }
            };
            self.changed.notify_waiters();
            value
        } else if msg["kind"] == "revoke_self" {
            self.revoke(&peer).await?;
            json!({"revoked":true})
        } else {
            return Err("module_action".into());
        };
        wire::write(&mut send, &json!({"ok":true,"result":response})).await?;
        send.finish()?;
        Ok(())
    }
    async fn pair(
        &self,
        conn: Connection,
        mut send: iroh::endpoint::SendStream,
        mut recv: iroh::endpoint::RecvStream,
        msg: Value,
    ) -> Result<()> {
        let peer = conn.remote_id().to_string();
        let name = label(&msg, "name")?;
        let addr: EndpointAddr =
            serde_json::from_value(msg["addr"].clone()).map_err(|_| "agent_pair_failed")?;
        if addr.id != conn.remote_id() {
            return Err("agent_pair_failed".into());
        }
        {
            let mut s = self.state.lock().await;
            if s.locked_until > captcha::now() || s.pairs.len() >= 4 {
                return Err("agent_pair_locked".into());
            }
            match &s.invitation {
                Some((nonce, expires))
                    if *expires > captcha::now()
                        && msg["nonce"].as_str() == Some(nonce.as_str()) => {}
                _ => return Err("agent_invitation".into()),
            }
            s.invitation = None;
        }
        let id = random_id();
        let code = sas(&conn)?;
        self.state.lock().await.pairs.insert(
            id.clone(),
            Pair {
                peer: peer.clone(),
                name: name.clone(),
                code,
                expires: captcha::now() + 120,
                decision: None,
            },
        );
        let result=async{
            wire::write(&mut send,&json!({"ok":true,"name":self.name,"addr":self.ep.addr()})).await?;
            let decision=timeout(Duration::from_secs(120),async{loop{let wait=self.changed.notified();if let Some(choice)=self.state.lock().await.pairs.get(&id).and_then(|p|p.decision){break choice;}tokio::select!{_=wait=>{},_=tokio::time::sleep(Duration::from_millis(100))=>{},_=conn.closed()=>break false}}}).await.unwrap_or(false);
            wire::write(&mut send,&json!({"confirmed":decision})).await?;let remote=timeout(Duration::from_secs(125),wire::read(&mut recv)).await??;
            if !decision||remote["confirmed"]!=true{return Err("agent_pair_rejected".into());}
            let mut s=self.state.lock().await;let mut devices=s.devices.clone();devices.insert(peer.clone(),Device{id:peer.clone(),name,addr});atomic_json(&self.root.join("devices.json"),&serde_json::to_value(&devices)?).map_err(|_|"agent_storage")?;s.devices=devices;s.failures=0;drop(s);wire::write(&mut send,&json!({"committed":true})).await?;send.finish()?;Ok(())
        }.await;
        let mut s = self.state.lock().await;
        s.pairs.remove(&id);
        if result.is_err() {
            s.failures = s.failures.saturating_add(1);
            if s.failures >= 3 {
                s.locked_until = captcha::now() + 600;
            }
        }
        result
    }
    async fn revoke(&self, peer: &str) -> Result<()> {
        let mut s = self.state.lock().await;
        let mut devices = s.devices.clone();
        devices.remove(peer);
        atomic_json(
            &self.root.join("devices.json"),
            &serde_json::to_value(&devices)?,
        )
        .map_err(|_| "agent_storage")?;
        s.devices = devices;
        if let Some(connections) = s.connections.remove(peer) {
            for c in connections {
                c.close(1u32.into(), b"revoked");
            }
        }
        drop(s);
        self.changed.notify_waiters();
        Ok(())
    }
    pub async fn local(self: &Arc<Self>, msg: Value) -> Result<Value> {
        let admin = msg["token"].as_str() == Some(&self.admin);
        let producer = msg["token"].as_str() == Some(&self.producer);
        if !admin && !producer {
            return Err("agent_not_authorized".into());
        }
        let action = msg["action"].as_str().ok_or("module_action")?;
        if admin {
            return match action {
                "invite" => {
                    let _ = timeout(Duration::from_secs(5), async {
                        while self.ep.addr().ip_addrs().next().is_none() {
                            tokio::time::sleep(Duration::from_millis(100)).await;
                        }
                    })
                    .await;
                    let mut s = self.state.lock().await;
                    if s.locked_until > captcha::now() {
                        return Err("agent_pair_locked".into());
                    }
                    let nonce = random_id();
                    let expires = captcha::now() + 120;
                    s.invitation = Some((nonce.clone(), expires));
                    Ok(
                        json!({"ticket":json!({"version":1,"module":"server-ops","role":"server","addr":self.ep.addr(),"name":self.name,"nonce":nonce,"expires":expires}).to_string(),"expires":expires}),
                    )
                }
                "pairs" => {
                    let s = self.state.lock().await;
                    Ok(
                        json!({"pairs":s.pairs.iter().map(|(id,p)|json!({"id":id,"peer":p.peer,"name":p.name,"code":p.code,"expires":p.expires})).collect::<Vec<_>>()}),
                    )
                }
                "confirm" => {
                    let mut s = self.state.lock().await;
                    let p = s
                        .pairs
                        .get_mut(msg["id"].as_str().ok_or("agent_pair_missing")?)
                        .ok_or("agent_pair_missing")?;
                    if p.expires <= captcha::now() {
                        return Err("agent_pair_expired".into());
                    }
                    p.decision = Some(msg["accept"] == true);
                    drop(s);
                    self.changed.notify_waiters();
                    Ok(json!({"confirmed":true}))
                }
                "devices" => Ok(
                    json!({"devices":self.state.lock().await.devices.values().cloned().collect::<Vec<_>>() }),
                ),
                "revoke" => {
                    self.revoke(msg["id"].as_str().ok_or("agent_pair_missing")?)
                        .await?;
                    Ok(json!({"revoked":true}))
                }
                "status" => {
                    let mut value = self.board.lock().await.summary();
                    value["telemetry"] = json!(self.telemetry.lock().await.1);
                    value["capabilities"] = json!([
                        "captcha.window.v1",
                        "captcha.window.60s.v1",
                        "captcha.window.120s.v1",
                        "captcha.refresh-result.v1",
                        "site.status.v1",
                        "site.repair.v1"
                    ]);
                    Ok(value)
                }
                // Local admin only: does not expose identities, tokens or captcha state.
                "telemetry" => Ok(json!({"telemetry":self.telemetry.lock().await.1})),
                _ => Err("module_action".into()),
            };
        }
        if action == "status" {
            let mut v = self.board.lock().await.summary();
            v["capabilities"] = json!([
                "captcha.window.v1",
                "captcha.window.60s.v1",
                "captcha.window.120s.v1",
                "captcha.refresh-result.v1",
                "site.status.v1",
                "site.repair.v1"
            ]);
            return Ok(v);
        }
        if [
            "site.inventory",
            "site.status",
            "incident.report",
            "repair.status",
        ]
        .contains(&action)
        {
            return self.mutate_sites(|s| s.publish(action, &msg)).await;
        }
        if action == "repair.reply" {
            return self.mutate_sites(|s| s.reply(&msg, captcha::now())).await;
        }
        if action == "repair.wait" {
            let end = tokio::time::Instant::now()
                + Duration::from_secs(msg["wait_seconds"].as_u64().unwrap_or(20).min(30));
            loop {
                let notified = self.changed.notified();
                let value = self.sites.lock().await.wait_request(captcha::now());
                if value["event"] != "waiting" || tokio::time::Instant::now() >= end {
                    return Ok(value);
                }
                tokio::select! {_=notified=>{},_=tokio::time::sleep(Duration::from_millis(250))=>{}}
            }
        }
        if action == "captcha.wait" {
            let end = tokio::time::Instant::now()
                + Duration::from_secs(msg["wait_seconds"].as_u64().unwrap_or(20).min(30));
            loop {
                let wait = self.changed.notified();
                let result = self
                    .mutate_board(|b| b.take_answer(&msg, captcha::now()))
                    .await?;
                if result["event"] != "waiting" || tokio::time::Instant::now() >= end {
                    self.changed.notify_waiters();
                    return Ok(result);
                }
                tokio::select! {_=wait=>{},_=tokio::time::sleep(Duration::from_millis(250))=>{}}
            }
        }
        let value = self
            .mutate_board(|b| match action {
                "captcha.create" => b.create(&msg, captcha::now()),
                "attachment.status" => b.job_status(&msg, captcha::now()),
                "captcha.result" => b.result(&msg, captcha::now()),
                "captcha.refresh_result" => b.refresh_result(&msg, captcha::now()),
                "captcha.cancel" => b.cancel(&msg, captcha::now()),
                _ => Err("module_action".into()),
            })
            .await?;
        self.changed.notify_waiters();
        Ok(value)
    }
    #[cfg(unix)]
    pub async fn serve_local(self: Arc<Self>) -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let path = self.root.join("agent.sock");
        if path.is_symlink() {
            return Err("agent_storage".into());
        }
        if path.exists() {
            fs::remove_file(&path)?;
        }
        let socket = tokio::net::UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        let limit = Arc::new(Semaphore::new(32));
        loop {
            let (mut stream, _) = socket.accept().await?;
            let Ok(permit) = limit.clone().try_acquire_owned() else {
                continue;
            };
            let a = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let r: Result<()> = async {
                    let msg = timeout(
                        Duration::from_secs(10),
                        wire::read_limit(&mut stream, 512 * 1024),
                    )
                    .await??;
                    let result = timeout(Duration::from_secs(40), a.local(msg)).await?;
                    let reply = match result {
                        Ok(v) => json!({"ok":true,"result":v}),
                        Err(e) => {
                            json!({"ok":false,"error":notch_modules::error_code(&e.to_string())})
                        }
                    };
                    wire::write(&mut stream, &reply).await
                }
                .await;
                if r.is_err() {
                    eprintln!("server_ops_local_request_failed");
                }
            });
        }
    }
}
