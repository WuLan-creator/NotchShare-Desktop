//! Server-only trust is separate from desktop pairing and cannot grant KVM/RDP.
use async_trait::async_trait;
use iroh::{endpoint::Connection, Endpoint, EndpointAddr};
use notch_modules::{
    atomic_json, captcha, private_dir, random_id, wire, Manifest, Module, ModuleContext, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{Mutex, Notify},
    time::timeout,
};
const ALPN: &[u8] = b"mod/server-ops";
// The client view has eight card slots. An offline or refreshing request must
// not occupy the last slot before an online, editable challenge.
fn card_priority(r: &Value, connected: bool) -> (bool, bool, u64) {
    let state = r["state"].as_str().unwrap_or("");
    let editable = matches!(state, "pending" | "shown" | "rejected");
    let ready = editable
        && connected
        && r["failures"].as_u64().unwrap_or(0) < 3
        && r["image_base64"].is_string();
    (
        !ready,
        !(editable || state == "refreshed"),
        r["expires"].as_u64().unwrap_or(0),
    )
}
#[test]
fn online_manual_card_precedes_eight_unavailable_cards() {
    let row = |state, expires| json!({"state":state,"expires":expires,"image_base64":"fixture"});
    let mut cards = vec![(row("shown", 20), false); 7];
    cards.push((row("refreshed", 21), true));
    cards.push((row("pending", 120), true));
    cards.sort_by_key(|(r, connected)| card_priority(r, *connected));
    assert_eq!(cards[0].0["state"], "pending");
}
#[derive(Clone, Serialize, Deserialize)]
struct Server {
    id: String,
    name: String,
    addr: EndpointAddr,
    allowed: bool,
}
// The encrypted profile backup may outlive a revoke (including an offline
// revoke). Keep the last intended set of pins locally, outside that backup.
fn recovery_pins(servers: &BTreeMap<String, Server>) -> Value {
    json!(servers
        .values()
        .filter(|p| p.allowed)
        .map(|p| &p.id)
        .collect::<Vec<_>>())
}
fn persist_servers(root: &std::path::Path, servers: &BTreeMap<String, Server>) -> Result<()> {
    let data = serde_json::to_value(servers)?;
    atomic_json(&root.join("recovery-pins.json"), &recovery_pins(servers))?;
    atomic_json(&root.join("servers.json"), &data)
}
#[test]
fn recovery_pins_precede_registry_even_if_its_write_fails() -> Result<()> {
    let root = std::env::temp_dir().join(format!("notch-server-recovery-{}", random_id()));
    fs::create_dir(&root)?;
    let result = (|| -> Result<()> {
        let addr = EndpointAddr::new(iroh::SecretKey::from_bytes(&[57; 32]).public());
        let id = addr.id.to_string();
        let servers = BTreeMap::from([(
            id.clone(),
            Server {
                id: id.clone(),
                name: "fixture".into(),
                addr,
                allowed: true,
            },
        )]);
        persist_servers(&root, &servers)?;
        let pins = || -> Result<Value> {
            Ok(serde_json::from_slice(&fs::read(
                root.join("recovery-pins.json"),
            )?)?)
        };
        assert_eq!(pins()?, json!([id]));
        let file = root.join("servers.json");
        fs::remove_file(&file)?;
        fs::create_dir(&file)?;
        assert!(persist_servers(&root, &BTreeMap::new()).is_err());
        assert_eq!(pins()?, json!([]));
        Ok(())
    })();
    fs::remove_dir_all(root)?;
    result
}
struct Pair {
    name: String,
    code: String,
    expires: u64,
    decision: Option<bool>,
}
#[derive(Default)]
struct State {
    root: PathBuf,
    servers: BTreeMap<String, Server>,
    pairs: BTreeMap<String, Pair>,
    watching: BTreeSet<String>,
    connections: BTreeMap<String, (u64, Connection)>,
    requests: BTreeMap<String, Vec<Value>>,
    jobs: BTreeMap<String, Vec<Value>>,
    sites: BTreeMap<String, Value>,
    repair_clocks: BTreeMap<String, (u64, Instant)>,
    online: BTreeSet<String>,
    telemetry: BTreeMap<String, TelemetrySlot>,
    error: String,
}
#[derive(Clone)]
pub struct ServerOps {
    manifest: Manifest,
    ep: Endpoint,
    name: String,
    state: Arc<Mutex<State>>,
    running: Arc<AtomicBool>,
    generation: Arc<AtomicU64>,
    changed: Arc<Notify>,
}
impl ServerOps {
    pub fn new(ep: Endpoint, name: String) -> Result<Self> {
        Ok(Self {
            manifest: Manifest::parse(include_str!("../module.toml"))?,
            ep,
            name,
            state: Arc::new(Mutex::new(State::default())),
            running: Arc::new(AtomicBool::new(false)),
            generation: Arc::new(AtomicU64::new(0)),
            changed: Arc::new(Notify::new()),
        })
    }
    async fn maintain(self, generation: u64) {
        while self.running.load(Ordering::SeqCst)
            && self.generation.load(Ordering::SeqCst) == generation
        {
            let candidates = {
                let mut s = self.state.lock().await;
                let list: Vec<_> = s
                    .servers
                    .values()
                    .filter(|server| server.allowed && !s.watching.contains(&server.id))
                    .cloned()
                    .collect();
                for server in &list {
                    s.watching.insert(server.id.clone());
                }
                list
            };
            for server in candidates {
                let c = self.clone();
                tokio::spawn(async move {
                    c.watch(server, generation).await;
                });
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    async fn connect(&self, server: &Server) -> Result<Connection> {
        let conn = timeout(
            Duration::from_secs(10),
            self.ep.connect(server.addr.clone(), ALPN),
        )
        .await??;
        if conn.remote_id().to_string() != server.id {
            return Err("server_ops_identity".into());
        }
        Ok(conn)
    }
    async fn watch(&self, server: Server, generation: u64) {
        let result: Result<()> = async {
            let conn = self.connect(&server).await?;
            {
                let mut s = self.state.lock().await;
                if !self.running.load(Ordering::SeqCst)
                    || self.generation.load(Ordering::SeqCst) != generation
                    || !s.servers.get(&server.id).is_some_and(|p| p.allowed)
                {
                    conn.close(0u32.into(), b"module_disabled");
                    return Err("module_disabled".into());
                }
                s.connections
                    .insert(server.id.clone(), (generation, conn.clone()));
            }
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(&mut send, &json!({"kind":"watch","protocol":1})).await?;
            send.finish()?;
            loop {
                let message = wire::read(&mut recv).await?;
                if message["kind"] != "snapshot" {
                    return Err("server_ops_protocol".into());
                }
                let mut requests = validate_requests(&server.id, &message["data"]["requests"])?;
                let clock_sample = message["data"]["server_now"]
                    .as_u64()
                    .map(|server_now| (server_now, Instant::now()));
                if let Some((server_now, _)) = clock_sample {
                    align_verification_clock(&mut requests, server_now, captcha::now());
                }
                let jobs = message["data"]["jobs"].as_array().map(|items| items.iter().take(32).filter_map(|job| {
                    let id = job["job_id"].as_str()?;
                    let name = job["job_name"].as_str()?;
                    let state = job["state"].as_str()?;
                    if id.len()>96 || name.len()>256 || !["queued","running","waiting_verification","expired","completed","failed"].contains(&state) { return None; }
                    Some(json!({"server":server.id,"job_id":id,"job_name":name,"state":state,"updated_at":job["updated_at"].as_u64().unwrap_or(0)}))
                }).collect::<Vec<_>>()).unwrap_or_default();
                let telemetry =
                    TelemetrySlot::receive(message["data"].get("telemetry"), captcha::now());
                let sites=notch_modules::sites::validate_snapshot(&message["data"]["site_ops"])?;
                let mut s = self.state.lock().await;
                if !self.running.load(Ordering::SeqCst)
                    || self.generation.load(Ordering::SeqCst) != generation
                    || !s.servers.contains_key(&server.id)
                {
                    return Err("module_disabled".into());
                }
                s.jobs.insert(server.id.clone(), jobs);
                s.sites.insert(server.id.clone(),sites);
                if let Some(sample) = clock_sample {
                    s.repair_clocks.insert(server.id.clone(), sample);
                }
                s.requests.insert(server.id.clone(), requests);
                if let Some(previous) = s.telemetry.get_mut(&server.id) {
                    // Captcha-only snapshots repeat the last sample and must not
                    // extend its freshness while a sampler is stuck.
                    previous.update(telemetry);
                } else {
                    s.telemetry.insert(server.id.clone(), telemetry);
                }
                s.online.insert(server.id.clone());
            }
        }
        .await;
        let mut s = self.state.lock().await;
        if s.connections
            .get(&server.id)
            .is_none_or(|(g, _)| *g == generation)
        {
            s.connections.remove(&server.id);
            s.watching.remove(&server.id);
            s.online.remove(&server.id);
            s.repair_clocks.remove(&server.id);
        }
        if result.is_err() && self.running.load(Ordering::SeqCst) { /* Offline is shown per-server; no payload is logged. */
        }
    }
    async fn exchange(&self, server: &Server, message: Value) -> Result<Value> {
        let conn = self.connect(server).await?;
        let result = async {
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(&mut send, &message).await?;
            send.finish()?;
            let reply = timeout(Duration::from_secs(10), wire::read(&mut recv)).await??;
            if reply["ok"] != true {
                return Err(
                    notch_modules::error_code(reply["error"].as_str().unwrap_or("")).into(),
                );
            }
            Ok(reply["result"].clone())
        }
        .await;
        conn.close(0u32.into(), b"action_complete");
        result
    }
    async fn join(&self, ticket: &str) -> Result<Value> {
        if ticket.len() > 8192 {
            return Err("server_ops_invitation".into());
        }
        let v: Value = serde_json::from_str(ticket).map_err(|_| "server_ops_invitation")?;
        if v["module"] != "server-ops"
            || v["version"] != 1
            || v["expires"].as_u64().unwrap_or(0) <= captcha::now()
        {
            return Err("server_ops_invitation".into());
        }
        let addr: EndpointAddr =
            serde_json::from_value(v["addr"].clone()).map_err(|_| "server_ops_invitation")?;
        if addr.id == self.ep.id() {
            return Err("server_ops_invitation".into());
        }
        let name = captcha::text(&v, "name", 128)?;
        let nonce = captcha::text(&v, "nonce", 128)?;
        let id = random_id();
        {
            let s = self.state.lock().await;
            if s.pairs.len() >= 4 {
                return Err("server_ops_pair_limit".into());
            }
        }
        let c = self.clone();
        let pairid = id.clone();
        let generation = self.generation.load(Ordering::SeqCst);
        tokio::spawn(async move {
            let result = c.pair(pairid.clone(), name, addr, nonce, generation).await;
            let mut s = c.state.lock().await;
            s.pairs.remove(&pairid);
            if result.is_err() {
                s.error = "server_ops_pair_failed".into();
            }
        });
        Ok(json!({"id":id}))
    }
    async fn pair(
        &self,
        id: String,
        name: String,
        addr: EndpointAddr,
        nonce: String,
        generation: u64,
    ) -> Result<()> {
        let server = Server {
            id: addr.id.to_string(),
            name: name.clone(),
            addr,
            allowed: true,
        };
        {
            let s = self.state.lock().await;
            if !s.servers.contains_key(&server.id) && s.servers.len() >= 16 {
                return Err("server_ops_queue_limit".into());
            }
        }
        let conn = self.connect(&server).await?;
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(&mut send,&json!({"kind":"pair","protocol":1,"name":self.name,"addr":self.ep.addr(),"nonce":nonce})).await?;
        let ack = timeout(Duration::from_secs(10), wire::read(&mut recv)).await??;
        if ack["ok"] != true {
            return Err("server_ops_pair_failed".into());
        }
        let mut material = [0; 32];
        conn.export_keying_material(
            &mut material,
            b"notchshare-server-ops-sas-v1",
            b"server-role",
        )
        .map_err(|_| "server_ops_pair_failed")?;
        let code = format!(
            "{:06}",
            u32::from_be_bytes([material[0], material[1], material[2], material[3]]) % 1_000_000
        );
        self.state.lock().await.pairs.insert(
            id.clone(),
            Pair {
                name,
                code,
                expires: captcha::now() + 120,
                decision: None,
            },
        );
        let decision = timeout(Duration::from_secs(120), async {
            loop {
                let wait = self.changed.notified();
                if !self.running.load(Ordering::SeqCst) || self.generation.load(Ordering::SeqCst) != generation { break false; }
                if let Some(accept) = self.state.lock().await.pairs.get(&id).and_then(|p| p.decision) { break accept; }
                tokio::select! { _ = wait => {}, _ = tokio::time::sleep(Duration::from_millis(100)) => {}, _ = conn.closed() => break false }
            }
        }).await.unwrap_or(false);
        wire::write(&mut send, &json!({"confirmed":decision})).await?;
        send.finish()?;
        let peer = timeout(Duration::from_secs(125), wire::read(&mut recv)).await??;
        if !decision || peer["confirmed"] != true {
            return Err("server_ops_pair_rejected".into());
        }
        let committed = timeout(Duration::from_secs(10), wire::read(&mut recv)).await??;
        if committed["committed"] != true {
            return Err("server_ops_pair_failed".into());
        }
        let mut s = self.state.lock().await;
        if !self.running.load(Ordering::SeqCst)
            || self.generation.load(Ordering::SeqCst) != generation
        {
            return Err("module_disabled".into());
        }
        let mut servers = s.servers.clone();
        servers.insert(server.id.clone(), server);
        persist_servers(&s.root, &servers).map_err(|_| "module_storage")?;
        s.servers = servers;
        s.error.clear();
        conn.close(0u32.into(), b"pair_complete");
        Ok(())
    }
}
#[async_trait]
impl Module for ServerOps {
    fn manifest(&self) -> &Manifest {
        &self.manifest
    }
    async fn start(&self, ctx: ModuleContext) -> Result<()> {
        ctx.require("net.peer")?;
        if self.running.load(Ordering::SeqCst) {
            return Ok(());
        }
        private_dir(&ctx.root)?;
        let file = ctx.root.join("servers.json");
        let servers: BTreeMap<String, Server> = if file.try_exists()? {
            serde_json::from_slice(&fs::read(file)?).map_err(|_| "module_storage")?
        } else {
            BTreeMap::new()
        };
        for (key, p) in &servers {
            if key != &p.id || p.id != p.addr.id.to_string() || p.name.len() > 128 {
                return Err("module_storage".into());
            }
        }
        // Seed the witness for an intact pre-upgrade registry only.
        let pins = ctx.root.join("recovery-pins.json");
        if !servers.is_empty() && !pins.try_exists()? {
            atomic_json(&pins, &recovery_pins(&servers)).map_err(|_| "module_storage")?;
        }
        {
            let mut s = self.state.lock().await;
            s.root = ctx.root;
            s.servers = servers;
            s.error.clear();
        }
        self.running.store(true, Ordering::SeqCst);
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let c = self.clone();
        tokio::spawn(async move {
            c.maintain(generation).await;
        });
        Ok(())
    }
    async fn stop(&self) -> Result<()> {
        self.running.store(false, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        let mut s = self.state.lock().await;
        for (_, (_, c)) in std::mem::take(&mut s.connections) {
            c.close(0u32.into(), b"module_disabled");
        }
        s.watching.clear();
        s.online.clear();
        s.requests.clear();
        s.jobs.clear();
        s.sites.clear();
        s.repair_clocks.clear();
        for p in s.pairs.values_mut() {
            p.decision = Some(false);
        }
        self.changed.notify_waiters();
        Ok(())
    }
    async fn view(&self) -> Result<Value> {
        let s = self.state.lock().await;
        let now = captcha::now();
        let mut requests = vec![];
        for rs in s.requests.values() {
            for r in rs {
                let mut r = r.clone();
                if r["expires"].as_u64().unwrap_or(0) <= now
                    && !["accepted", "cancelled"].contains(&r["state"].as_str().unwrap_or(""))
                {
                    r["state"] = json!("expired");
                    if let Some(o) = r.as_object_mut() {
                        o.remove("image_mime");
                        o.remove("image_base64");
                    }
                }
                requests.push(r);
            }
        }
        requests.sort_by_key(|r| {
            let server = r["server"].as_str().unwrap_or("");
            card_priority(
                r,
                s.online.contains(server) && s.servers.get(server).is_some_and(|p| p.allowed),
            )
        });
        let total_pending = requests
            .iter()
            .filter(|r| {
                ["pending", "shown", "rejected", "refreshed"]
                    .contains(&r["state"].as_str().unwrap_or(""))
            })
            .count();
        requests.truncate(8);
        Ok(
            json!({"id":"server-ops","enabled":self.running.load(Ordering::SeqCst),"state":"running","error":s.error,"total_pending":total_pending,"deferred_count":total_pending.saturating_sub(8),"servers":s.servers.values().map(|p|json!({"id":p.id,"name":p.name,"online":s.online.contains(&p.id),"allowed":p.allowed,"site_ops":s.sites.get(&p.id),"telemetry":s.telemetry.get(&p.id).map(|t|t.view(s.online.contains(&p.id))).unwrap_or_else(||json!({"status":"unavailable","received_at":null,"sample":null}))})).collect::<Vec<_>>(),"pairs":s.pairs.iter().map(|(id,p)|json!({"id":id,"name":p.name,"code":p.code,"expires":p.expires})).collect::<Vec<_>>(),"requests":requests,"jobs":s.jobs.values().flatten().take(64).collect::<Vec<_>>()}),
        )
    }
    async fn handle_action(&self, _ctx: ModuleContext, name: &str, data: Value) -> Result<Value> {
        if name == "pair_join" {
            return self
                .join(data["ticket"].as_str().ok_or("server_ops_invitation")?)
                .await;
        }
        if name == "pair_confirm" {
            let mut s = self.state.lock().await;
            let p = s
                .pairs
                .get_mut(data["id"].as_str().ok_or("server_ops_pair_missing")?)
                .ok_or("server_ops_pair_missing")?;
            if p.expires <= captcha::now() {
                return Err("server_ops_pair_expired".into());
            }
            p.decision = Some(data["accept"] == true);
            drop(s);
            self.changed.notify_waiters();
            return Ok(json!({"confirmed":true}));
        }
        if name == "later" {
            return Ok(json!({"deferred":true}));
        }
        let peer = data["server"].as_str().ok_or("server_ops_missing")?;
        let server = self
            .state
            .lock()
            .await
            .servers
            .get(peer)
            .cloned()
            .filter(|p| p.allowed)
            .ok_or("server_ops_not_authorized")?;
        if name == "revoke" {
            let remote = self
                .exchange(&server, json!({"kind":"revoke_self"}))
                .await
                .is_ok();
            let mut s = self.state.lock().await;
            let mut servers = s.servers.clone();
            servers.remove(peer);
            persist_servers(&s.root, &servers).map_err(|_| "module_storage")?;
            s.servers = servers;
            s.requests.remove(peer);
            s.jobs.remove(peer);
            s.sites.remove(peer);
            s.repair_clocks.remove(peer);
            s.telemetry.remove(peer);
            s.online.remove(peer);
            if let Some((_, c)) = s.connections.remove(peer) {
                c.close(0u32.into(), b"revoked");
            }
            return Ok(json!({"revoked":true,"remote_confirmed":remote}));
        }
        if ![
            "shown",
            "submit",
            "refresh",
            "auto_refresh",
            "auto_claim",
            "auto_release",
            "repair_request",
            "repair_claim",
            "repair_heartbeat",
            "repair_result",
        ]
        .contains(&name)
        {
            return Err("module_action".into());
        }
        let mut result = self
            .exchange(&server, json!({"kind":"action","name":name,"data":data}))
            .await?;
        if matches!(name, "repair_claim" | "repair_heartbeat") {
            if let Some(expires) = result["lease_expires"].as_u64() {
                let state = self.state.lock().await;
                result["lease_remaining_ms"] =
                    json!(state
                        .repair_clocks
                        .get(peer)
                        .map_or(0, |&(server_now, received)| repair_lease_remaining_ms(
                            expires,
                            server_now,
                            received.elapsed(),
                        )));
            }
        }
        Ok(result)
    }
}

fn repair_lease_remaining_ms(expires: u64, server_now: u64, elapsed: Duration) -> u64 {
    // Server samples have second resolution. Reserve time for the snapshot in
    // transit and never infer a fresh lease from a missing server clock sample.
    expires
        .saturating_sub(server_now)
        .saturating_mul(1000)
        .saturating_sub(elapsed.as_millis().min(u64::MAX as u128) as u64)
        .saturating_sub(2000)
        .min(90_000)
}

#[cfg(test)]
#[test]
fn repair_lease_counts_down_from_server_sample() {
    assert_eq!(
        repair_lease_remaining_ms(1090, 1000, Duration::from_millis(3500)),
        84_500
    );
    assert_eq!(
        repair_lease_remaining_ms(1090, 1000, Duration::from_secs(90)),
        0
    );
    assert_eq!(repair_lease_remaining_ms(1000, 1090, Duration::ZERO), 0);
    assert_eq!(
        repair_lease_remaining_ms(1200, 1000, Duration::ZERO),
        90_000
    );
}

// Decode into an explicit allowlist before sending any untrusted agent value to
// the renderer. Unknown fields are compatible but never copied verbatim.
const SAFE_TELEMETRY_INTEGER: u64 = 9_007_199_254_740_991;
#[derive(Deserialize, Serialize)]
struct TelemetryMemory {
    total_bytes: u64,
    available_bytes: u64,
    used_bytes: u64,
    used_percent: f64,
}
#[derive(Deserialize, Serialize)]
struct TelemetrySwap {
    total_bytes: u64,
    free_bytes: u64,
    used_bytes: u64,
    used_percent: Option<f64>,
}
#[derive(Deserialize, Serialize)]
struct TelemetryDisk {
    mount: String,
    total_bytes: u64,
    used_bytes: u64,
    available_bytes: u64,
    used_percent: f64,
}
#[derive(Deserialize, Serialize)]
struct TelemetryNetwork {
    interface: String,
    rx_bytes: u64,
    tx_bytes: u64,
    rx_bytes_per_second: Option<f64>,
    tx_bytes_per_second: Option<f64>,
}
#[derive(Deserialize, Serialize)]
struct TelemetryProject {
    id: String,
    name: String,
    source: String,
    state: String,
    checked_at: u64,
    restart_count: Option<u64>,
    http_status: Option<u16>,
    latency_ms: Option<u64>,
}
#[derive(Deserialize, Serialize)]
struct TelemetrySample {
    version: u64,
    sampled_at: u64,
    interval_seconds: u64,
    cpu_percent: Option<f64>,
    load_average: Option<[f64; 3]>,
    memory: Option<TelemetryMemory>,
    swap: Option<TelemetrySwap>,
    disks: Vec<TelemetryDisk>,
    network: Vec<TelemetryNetwork>,
    uptime_seconds: Option<u64>,
    projects_configured: bool,
    projects: Vec<TelemetryProject>,
    errors: Vec<String>,
}
fn telemetry_text(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control)
}
fn telemetry_integer(v: u64) -> bool {
    v <= SAFE_TELEMETRY_INTEGER
}
fn telemetry_percent(v: f64) -> bool {
    v.is_finite() && (0.0..=100.0).contains(&v)
}
fn telemetry_rate(v: f64) -> bool {
    v.is_finite() && (0.0..=SAFE_TELEMETRY_INTEGER as f64).contains(&v)
}
impl TelemetrySample {
    fn valid(&self) -> bool {
        if self.version != 1
            || self.sampled_at == 0
            || !telemetry_integer(self.sampled_at)
            || self.interval_seconds != 10
            || self.cpu_percent.is_some_and(|v| !telemetry_percent(v))
            || self.uptime_seconds.is_some_and(|v| !telemetry_integer(v))
            || self.load_average.is_some_and(|a| {
                a.iter()
                    .any(|v| !v.is_finite() || !(0.0..=1_000_000.0).contains(v))
            })
            || self.disks.len() > 32
            || self.network.len() > 32
            || self.projects.len() > 16
            || self.errors.len() > 16
            || (!self.projects_configured && !self.projects.is_empty())
        {
            return false;
        }
        if let Some(m) = &self.memory {
            if m.total_bytes == 0
                || !telemetry_integer(m.total_bytes)
                || !telemetry_percent(m.used_percent)
                || m.available_bytes.checked_add(m.used_bytes) != Some(m.total_bytes)
            {
                return false;
            }
        }
        if let Some(s) = &self.swap {
            if !telemetry_integer(s.total_bytes)
                || s.free_bytes.checked_add(s.used_bytes) != Some(s.total_bytes)
                || s.used_percent.is_some_and(|v| !telemetry_percent(v))
                || (s.total_bytes == 0 && s.used_percent.is_some())
                || (s.total_bytes > 0 && s.used_percent.is_none())
            {
                return false;
            }
        }
        let mut mounts = BTreeSet::new();
        for d in &self.disks {
            if !telemetry_text(&d.mount, 256)
                || !d.mount.starts_with('/')
                || !mounts.insert(&d.mount)
                || d.total_bytes == 0
                || !telemetry_integer(d.total_bytes)
                || !telemetry_percent(d.used_percent)
                || d.used_bytes
                    .checked_add(d.available_bytes)
                    .is_none_or(|v| v > d.total_bytes)
            {
                return false;
            }
        }
        let mut interfaces = BTreeSet::new();
        for n in &self.network {
            if !telemetry_text(&n.interface, 64)
                || !interfaces.insert(&n.interface)
                || !telemetry_integer(n.rx_bytes)
                || !telemetry_integer(n.tx_bytes)
                || n.rx_bytes_per_second.is_some_and(|v| !telemetry_rate(v))
                || n.tx_bytes_per_second.is_some_and(|v| !telemetry_rate(v))
            {
                return false;
            }
        }
        let mut ids = BTreeSet::new();
        for p in &self.projects {
            if !telemetry_text(&p.id, 64)
                || !p
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                || !ids.insert(&p.id)
                || !telemetry_text(&p.name, 128)
                || !["systemd", "http"].contains(&p.source.as_str())
                || !(if p.source == "systemd" {
                    &["running", "stopped", "failed", "unknown"][..]
                } else {
                    &["healthy", "unhealthy", "unknown"][..]
                })
                .contains(&p.state.as_str())
                || !telemetry_integer(p.checked_at)
                || p.restart_count.is_some_and(|v| !telemetry_integer(v))
                || p.http_status.is_some_and(|v| !(100..=599).contains(&v))
                || p.latency_ms.is_some_and(|v| v > 10_000)
            {
                return false;
            }
        }
        self.errors.iter().all(|e| {
            [
                "config_invalid",
                "cpu_warming_up",
                "cpu_unavailable",
                "memory_unavailable",
                "load_unavailable",
                "uptime_unavailable",
                "network_unavailable",
                "disks_unavailable",
                "project_check_unavailable",
                "platform_unsupported",
            ]
            .contains(&e.as_str())
        })
    }
}
struct TelemetrySlot {
    status: &'static str,
    received_at: u64,
    received: Instant,
    sample: Option<Value>,
}
impl TelemetrySlot {
    fn update(&mut self, incoming: Self) {
        if self.sample != incoming.sample || self.status != incoming.status {
            *self = incoming;
        }
    }
    fn receive(value: Option<&Value>, received_at: u64) -> Self {
        let mut result = Self {
            status: "unavailable",
            received_at,
            received: Instant::now(),
            sample: None,
        };
        let Some(value) = value else {
            result.status = "unsupported";
            return result;
        };
        if value.is_null() {
            return result;
        }
        if value
            .get("version")
            .and_then(Value::as_u64)
            .is_some_and(|v| v != 1)
        {
            result.status = "unsupported";
            return result;
        }
        if let Ok(sample) = serde_json::from_value::<TelemetrySample>(value.clone()) {
            if sample.valid() {
                let any = sample.memory.is_some()
                    || sample.cpu_percent.is_some()
                    || sample.uptime_seconds.is_some()
                    || !sample.disks.is_empty()
                    || !sample.network.is_empty()
                    || !sample.projects.is_empty();
                result.status = if !any {
                    "unavailable"
                } else if sample.errors.is_empty() {
                    "ok"
                } else {
                    "partial"
                };
                result.sample = serde_json::to_value(sample).ok();
            }
        }
        result
    }
    fn view(&self, online: bool) -> Value {
        let stale =
            self.sample.is_some() && (!online || self.received.elapsed() > Duration::from_secs(30));
        json!({"status":if stale {"stale"}else{self.status},"received_at":self.received_at,"sample":self.sample})
    }
}

#[cfg(test)]
mod telemetry_tests {
    use super::*;
    fn sample() -> Value {
        json!({"version":1,"sampled_at":1234567890,"interval_seconds":10,"cpu_percent":25,
            "load_average":[0.5,0.25,0.1],"memory":{"total_bytes":8192,"available_bytes":2048,"used_bytes":6144,"used_percent":75},
            "swap":{"total_bytes":0,"free_bytes":0,"used_bytes":0,"used_percent":null},
            "disks":[{"mount":"/","total_bytes":1000,"used_bytes":400,"available_bytes":500,"used_percent":44.444}],
            "network":[{"interface":"eth0","rx_bytes":100,"tx_bytes":200,"rx_bytes_per_second":null,"tx_bytes_per_second":null}],
            "uptime_seconds":100,"projects_configured":true,
            "projects":[{"id":"web","name":"网站","source":"systemd","state":"unknown","checked_at":1234567890,"restart_count":null,"http_status":null,"latency_ms":null}],"errors":[]})
    }
    #[test]
    fn telemetry_old_agent_and_unknown_version_never_become_fake_zero_samples() {
        let old = TelemetrySlot::receive(None, 100).view(true);
        assert_eq!(old["status"], "unsupported");
        assert!(old["sample"].is_null());
        assert_eq!(
            TelemetrySlot::receive(Some(&Value::Null), 100).view(true)["status"],
            "unavailable"
        );
        let mut v = sample();
        v["version"] = json!(2);
        let next = TelemetrySlot::receive(Some(&v), 100).view(true);
        assert_eq!(next["status"], "unsupported");
        assert!(next["sample"].is_null());
        assert_eq!(
            TelemetrySlot::receive(Some(&json!({})), 100).view(true)["status"],
            "unavailable"
        );
    }
    #[test]
    fn telemetry_sanitizes_nested_unknown_fields_and_has_no_captcha_or_keys() {
        let mut v = sample();
        v["token"] = json!("CANARY-TOKEN");
        v["identity"] = json!("CANARY-IDENTITY");
        v["projects"][0]["health_url"] = json!("http://127.0.0.1:80/CANARY-PATH");
        v["projects"][0]["response_body"] = json!("CANARY-BODY");
        v["disks"][0]["command"] = json!("CANARY-COMMAND");
        v["memory"]["password"] = json!("CANARY-PASSWORD");
        let slot = TelemetrySlot::receive(Some(&v), 100);
        let clean = slot.view(true);
        assert_eq!(clean["status"], "ok");
        assert_eq!(clean["sample"]["projects"][0]["state"], "unknown");
        let text = clean.to_string();
        for secret in [
            "CANARY",
            "captcha",
            "image_base64",
            "response_body",
            "health_url",
            "password",
            "command",
        ] {
            assert!(!text.contains(secret));
        }
    }
    #[test]
    fn telemetry_rejects_overflow_invalid_percent_and_unbounded_lists() {
        for field in [
            "cpu_percent",
            "sampled_at",
            "memory",
            "disks",
            "network",
            "projects",
            "errors",
        ] {
            let mut v = sample();
            match field {
                "cpu_percent" => v[field] = json!(100.1),
                "sampled_at" => v[field] = json!(u64::MAX),
                "memory" => v[field]["used_bytes"] = json!(u64::MAX),
                "disks" | "network" => v[field] = json!(vec![v[field][0].clone(); 33]),
                "projects" => v[field] = json!(vec![v[field][0].clone(); 17]),
                "errors" => v[field] = json!(["CANARY-error-secret"]),
                _ => {}
            }
            let view = TelemetrySlot::receive(Some(&v), 100).view(true);
            assert_eq!(view["status"], "unavailable", "{field}");
            assert!(view["sample"].is_null());
        }
        let mut v = sample();
        v["projects_configured"] = json!(false);
        assert_eq!(
            TelemetrySlot::receive(Some(&v), 100).view(true)["status"],
            "unavailable"
        );
    }
    #[test]
    fn telemetry_expiry_uses_local_monotonic_time_and_repeats_do_not_refresh_it() {
        let v = sample();
        let mut slot = TelemetrySlot::receive(Some(&v), 100);
        assert_eq!(slot.view(true)["status"], "ok");
        assert_eq!(slot.view(false)["status"], "stale");
        slot.received = Instant::now() - Duration::from_secs(31);
        slot.update(TelemetrySlot::receive(Some(&v), 999));
        assert_eq!(slot.view(true)["status"], "stale");
        assert_eq!(slot.view(true)["received_at"], 100);
        assert_eq!(slot.view(true)["sample"]["memory"]["used_bytes"], 6144);
        let mut next = v;
        next["sampled_at"] = json!(1234567900);
        slot.update(TelemetrySlot::receive(Some(&next), 1000));
        assert_eq!(slot.view(true)["status"], "ok");
        assert_eq!(slot.view(true)["received_at"], 1000);
    }
    #[test]
    fn telemetry_unconfigured_projects_and_partial_sources_are_explicit() {
        let mut v = sample();
        v["projects_configured"] = json!(false);
        v["projects"] = json!([]);
        v["memory"] = Value::Null;
        v["errors"] = json!(["memory_unavailable"]);
        let view = TelemetrySlot::receive(Some(&v), 100).view(true);
        assert_eq!(view["status"], "partial");
        assert_eq!(view["sample"]["projects_configured"], false);
        assert!(view["sample"]["memory"].is_null());
    }
}
/// Keep the server's remaining lease when the desktop clock is ahead or behind.
fn align_verification_clock(requests: &mut [Value], server_now: u64, local_now: u64) {
    let difference = server_now.abs_diff(local_now);
    if !(2..=86_400).contains(&difference) {
        return;
    }
    for request in requests {
        for key in ["expires", "opened_at", "window_expires"] {
            if let Some(value) = request[key].as_u64() {
                request[key] = json!(if local_now > server_now {
                    value.saturating_add(difference)
                } else {
                    value.saturating_sub(difference)
                });
            }
        }
    }
}

#[test]
fn verification_clock_skew_preserves_remaining_window() {
    let original = json!({"expires":220,"opened_at":100,"window_expires":220});
    for local_now in [85, 115] {
        let mut requests = [original.clone()];
        align_verification_clock(&mut requests, 100, local_now);
        assert_eq!(requests[0]["expires"], local_now + 120);
        assert_eq!(requests[0]["opened_at"], local_now);
        assert_eq!(requests[0]["window_expires"], local_now + 120);
    }
}

fn validate_requests(server: &str, value: &Value) -> Result<Vec<Value>> {
    let items = value
        .as_array()
        .filter(|v| v.len() <= 64)
        .ok_or("server_ops_protocol")?;
    let mut result = vec![];
    for v in items {
        let id = captcha::text(v, "id", 96)?;
        let job_id = captcha::text(v, "job_id", 96)?;
        let job_name = captcha::text(v, "job_name", 256)?;
        let state = captcha::text(v, "state", 32)?;
        if ![
            "pending",
            "recognizing",
            "shown",
            "submitted",
            "verifying",
            "accepted",
            "rejected",
            "refreshed",
            "expired",
            "cancelled",
            "handled_elsewhere",
        ]
        .contains(&state.as_str())
            || !notch_modules::identifier(&id)
            || v["revision"].as_u64().is_none()
            || v["expires"].as_u64().is_none()
        {
            return Err("server_ops_protocol".into());
        }
        let mut r = json!({"server":server,"id":id,"job_id":job_id,"job_name":job_name,"state":state,"revision":v["revision"],"expires":v["expires"],"failures":v["failures"].as_u64().unwrap_or(0).min(3),"auto_allowed":v["auto_allowed"].as_bool().unwrap_or(false),"auto_attempts":v["auto_attempts"].as_u64().unwrap_or(0).min(2),"handled_by":v["handled_by"].as_str().unwrap_or("").chars().take(128).collect::<String>()});
        if let Some(outcome) = v["refresh_outcome"]
            .as_str()
            .filter(|v| captcha::REFRESH_OUTCOMES.contains(v))
        {
            r["refresh_outcome"] = json!(outcome);
        }
        if let Some(until) = v["refresh_command_until"].as_u64() {
            r["refresh_command_until"] = json!(until);
        }
        if v["window_id"].is_string() {
            let window = captcha::text(v, "window_id", 96)?;
            let opened = v["opened_at"].as_u64().ok_or("server_ops_protocol")?;
            let expires = v["window_expires"].as_u64().ok_or("server_ops_protocol")?;
            if !notch_modules::identifier(&window)
                || expires <= opened
                || expires > opened.saturating_add(captcha::WINDOW_SECONDS)
            {
                return Err("server_ops_protocol".into());
            }
            r["window_id"] = json!(window);
            r["opened_at"] = json!(opened);
            r["window_expires"] = json!(expires);
            r["auto_refresh_allowed"] = json!(v["auto_refresh_allowed"] == true);
        }
        if v["image_base64"].is_string() {
            let mime = captcha::text(v, "image_mime", 32)?;
            let image = captcha::text(v, "image_base64", captcha::MAX_IMAGE * 4 / 3 + 8)?;
            captcha::valid_image(&mime, &image)?;
            r["image_mime"] = json!(mime);
            r["image_base64"] = json!(image);
        }
        result.push(r);
    }
    Ok(result)
}
