//! Independent host identity and fixed RDP forwarding; never instantiates a user Core.
use crate::candidate::{atomic_write, now, random_id, wire, Result};
use iroh::{
    endpoint::{presets, Connection, RecvStream, SendStream},
    Endpoint, PublicKey, SecretKey, Signature,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::TcpStream,
    sync::{watch, Mutex, Semaphore},
    time::timeout,
};
pub const ALPN: &[u8] = b"notchshare/host/1";

#[derive(Default, Clone, Serialize, Deserialize)]
struct Policy {
    controllers: BTreeSet<String>,
}
#[derive(Clone)]
struct Session {
    peer: String,
    deadline: u64,
    cancel: watch::Sender<bool>,
    streams: Arc<Semaphore>,
}
#[derive(Clone, Serialize)]
struct Pending {
    id: String,
    controller: String,
    owner: String,
    nonce: String,
    code: String,
    expires: u64,
}
pub struct Host {
    _instance_lock: fs::File,
    pub ep: Endpoint,
    key: SecretKey,
    root: PathBuf,
    certificate: String,
    username: String,
    policy: Mutex<Policy>,
    pending: Mutex<BTreeMap<String, Pending>>,
    sessions: Mutex<BTreeMap<String, Session>>,
    connections: Mutex<Vec<Connection>>,
}
fn public(s: &str) -> Result<PublicKey> {
    Ok(s.parse().map_err(|_| "host_identity_invalid")?)
}
fn hex_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
pub fn binding_code(owner: &str, controller: &str, host: &str, nonce: &str) -> Result<String> {
    public(owner)?;
    public(controller)?;
    public(host)?;
    if !hex_id(nonce) {
        return Err("host_binding_invalid".into());
    }
    let digest = blake3::hash(
        format!("notchshare/host-binding/v1\0{owner}\0{controller}\0{host}\0{nonce}").as_bytes(),
    );
    let mut number = [0u8; 4];
    number.copy_from_slice(&digest.as_bytes()[..4]);
    Ok(format!("{:06}", u32::from_be_bytes(number) % 1_000_000))
}
fn request_hash(msg: &Value) -> String {
    let mut canonical = json!({});
    for field in ["nonce", "action", "owner", "controller", "binding", "code"] {
        canonical[field] = json!(msg[field].as_str().unwrap_or(""));
    }
    blake3::hash(format!("notchshare/host-rpc/v1\0{canonical}").as_bytes())
        .to_hex()
        .to_string()
}
pub fn verify_reply(value: &Value, key: PublicKey, request: &Value) -> Result<Value> {
    let payload: Vec<u8> =
        serde_json::from_value(value["payload"].clone()).map_err(|_| "host_reply_invalid")?;
    let signature: Vec<u8> =
        serde_json::from_value(value["signature"].clone()).map_err(|_| "host_reply_invalid")?;
    if payload.len() > 32768 || signature.len() != 64 {
        return Err("host_reply_invalid".into());
    }
    let bytes: [u8; 64] = signature.try_into().map_err(|_| "host_reply_invalid")?;
    let signature = Signature::from_bytes(&bytes);
    key.verify(&payload, &signature)
        .map_err(|_| "host_reply_invalid")?;
    let v: Value = serde_json::from_slice(&payload).map_err(|_| "host_reply_invalid")?;
    if v["protocol"] != 1
        || v["nonce"] != request["nonce"]
        || v["request_hash"] != request_hash(request)
    {
        return Err("host_reply_invalid".into());
    }
    if v["ok"] != true {
        return Err(host_error(v["error"].as_str().unwrap_or("")).into());
    }
    Ok(v["result"].clone())
}
pub fn host_error(code: &str) -> &str {
    match code {
        "host_local_required"
        | "host_binding_invalid"
        | "host_binding_expired"
        | "host_busy"
        | "host_identity_invalid"
        | "host_policy_failed"
        | "host_request_invalid"
        | "host_reply_invalid"
        | "host_unavailable" => code,
        _ => "host_unavailable",
    }
}
impl Host {
    pub async fn start(
        root: PathBuf,
        key: [u8; 32],
        certificate: String,
        username: String,
        direct: bool,
    ) -> Result<Arc<Self>> {
        if certificate.len() != 64
            || !certificate.bytes().all(|b| b.is_ascii_hexdigit())
            || username.len() > 256
            || username.chars().any(char::is_control)
        {
            return Err("host_identity_invalid".into());
        }
        if !root.is_absolute() {
            return Err("host_policy_failed".into());
        }
        fs::create_dir_all(&root)?;
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("host.lock"))?;
        lock.try_lock().map_err(|_| "host_busy")?;
        let file = root.join("controllers.json");
        let policy: Policy = if file.exists() {
            if fs::metadata(&file)?.len() > 32768 {
                return Err("host_policy_failed".into());
            }
            serde_json::from_slice(&fs::read(&file)?)?
        } else {
            Policy::default()
        };
        if policy.controllers.len() > 64 || policy.controllers.iter().any(|k| public(k).is_err()) {
            return Err("host_policy_failed".into());
        }
        let key = SecretKey::from_bytes(&key);
        let builder = if direct {
            Endpoint::builder(presets::Minimal)
        } else {
            Endpoint::builder(presets::N0)
        };
        #[cfg(test)]
        let builder = builder.clear_ip_transports().bind_addr("127.0.0.1:0")?;
        let ep = builder
            .secret_key(key.clone())
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        let h = Arc::new(Self {
            _instance_lock: lock,
            ep,
            key,
            root,
            certificate,
            username,
            policy: Mutex::new(policy),
            pending: Mutex::new(BTreeMap::new()),
            sessions: Mutex::new(BTreeMap::new()),
            connections: Mutex::new(vec![]),
        });
        let c = h.clone();
        tokio::spawn(async move {
            c.accept().await;
        });
        let c = h.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                c.prune().await;
            }
        });
        Ok(h)
    }
    async fn prune(&self) {
        self.pending.lock().await.retain(|_, p| p.expires > now());
        self.sessions.lock().await.retain(|_, s| {
            let live = s.deadline > now() && !*s.cancel.borrow();
            if !live {
                s.cancel.send_replace(true);
            }
            live
        });
    }
    pub async fn status(&self) -> Value {
        self.prune().await;
        let grants = self
            .policy
            .lock()
            .await
            .controllers
            .iter()
            .cloned()
            .collect::<Vec<_>>();
        let sessions = self
            .sessions
            .lock()
            .await
            .iter()
            .map(|(id, s)| json!({"id":id,"peer":s.peer,"state":"approved"}))
            .collect::<Vec<_>>();
        json!({"host_id":self.ep.id().to_string(),"addr":self.ep.addr(),"certificate":self.certificate,"username":self.username,"grants":grants,"incoming":sessions})
    }
    pub async fn rpc(&self, msg: Value, console: bool) -> Value {
        let nonce = msg["nonce"].as_str().unwrap_or("");
        let hash = request_hash(&msg);
        let result = self.command(&msg, console).await;
        let body = match result {
            Ok(v) => json!({"protocol":1,"nonce":nonce,"request_hash":hash,"ok":true,"result":v}),
            Err(e) => {
                json!({"protocol":1,"nonce":nonce,"request_hash":hash,"ok":false,"error":host_error(&e.to_string())})
            }
        };
        match serde_json::to_vec(&body) {
            Ok(payload) => {
                let signature = self.key.sign(&payload);
                json!({"payload":payload,"signature":signature.to_bytes().to_vec()})
            }
            Err(_) => json!({"error":"host_reply_invalid"}),
        }
    }
    async fn command(&self, msg: &Value, console: bool) -> Result<Value> {
        if msg["protocol"] != 1 || !hex_id(msg["nonce"].as_str().unwrap_or("")) {
            return Err("host_request_invalid".into());
        }
        self.prune().await;
        match msg["action"].as_str().unwrap_or("") {
            "status" => Ok(self.status().await),
            "bind_begin" => {
                if !console {
                    return Err("host_local_required".into());
                }
                let controller = msg["controller"].as_str().ok_or("host_identity_invalid")?;
                let owner = msg["owner"].as_str().ok_or("host_identity_invalid")?;
                public(controller)?;
                public(owner)?;
                let mut pending = self.pending.lock().await;
                if pending.len() >= 4 {
                    return Err("host_busy".into());
                }
                let nonce = random_id();
                let p = Pending {
                    id: random_id(),
                    controller: controller.into(),
                    owner: owner.into(),
                    code: binding_code(owner, controller, &self.ep.id().to_string(), &nonce)?,
                    nonce,
                    expires: now() + 180,
                };
                let result = json!({"binding":p,"addr":self.ep.addr()});
                pending.insert(p.id.clone(), p);
                Ok(result)
            }
            "bind_confirm" => {
                if !console {
                    return Err("host_local_required".into());
                }
                let id = msg["binding"].as_str().ok_or("host_binding_invalid")?;
                let mut pending = self.pending.lock().await;
                let p = pending.get(id).ok_or("host_binding_expired")?;
                if msg["code"].as_str() != Some(p.code.as_str()) {
                    return Err("host_binding_invalid".into());
                }
                let mut policy = self.policy.lock().await;
                let mut next = policy.clone();
                next.controllers.insert(p.controller.clone());
                if next.controllers.len() > 64 {
                    return Err("host_busy".into());
                }
                self.persist(&next)?;
                *policy = next;
                pending.remove(id);
                Ok(json!({"ok":true}))
            }
            "bind_cancel" => {
                if let Some(id) = msg["binding"].as_str() {
                    self.pending.lock().await.remove(id);
                }
                Ok(json!({"ok":true}))
            }
            "revoke" => {
                let peer = msg["controller"].as_str().ok_or("host_identity_invalid")?;
                public(peer)?;
                let mut policy = self.policy.lock().await;
                let mut next = policy.clone();
                next.controllers.remove(peer);
                self.persist(&next)?;
                *policy = next;
                drop(policy);
                self.sessions.lock().await.retain(|_, s| {
                    if s.peer == peer {
                        s.cancel.send_replace(true);
                        false
                    } else {
                        true
                    }
                });
                for c in self
                    .connections
                    .lock()
                    .await
                    .iter()
                    .filter(|c| c.remote_id().to_string() == peer)
                {
                    c.close(1u32.into(), b"not_authorized");
                }
                Ok(json!({"ok":true}))
            }
            _ => Err("host_request_invalid".into()),
        }
    }
    fn persist(&self, p: &Policy) -> Result<()> {
        atomic_write(&self.root.join("controllers.json"), &serde_json::to_vec(p)?)
            .map_err(|_| "host_policy_failed".into())
    }
    async fn revoke(&self, peer: &str, close_connections: bool) -> Result<()> {
        public(peer)?;
        let mut policy = self.policy.lock().await;
        let mut next = policy.clone();
        next.controllers.remove(peer);
        self.persist(&next)?;
        *policy = next;
        drop(policy);
        self.sessions.lock().await.retain(|_, s| {
            if s.peer == peer {
                s.cancel.send_replace(true);
                false
            } else {
                true
            }
        });
        if close_connections {
            for c in self
                .connections
                .lock()
                .await
                .iter()
                .filter(|c| c.remote_id().to_string() == peer)
            {
                c.close(1u32.into(), b"not_authorized");
            }
        }
        Ok(())
    }
    async fn allowed(&self, peer: &str) -> bool {
        self.policy.lock().await.controllers.contains(peer)
    }
    async fn accept(self: Arc<Self>) {
        let limit = Arc::new(Semaphore::new(8));
        while let Some(incoming) = self.ep.accept().await {
            let Ok(permit) = limit.clone().try_acquire_owned() else {
                incoming.refuse();
                continue;
            };
            let c = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                if let Ok(Ok(conn)) = timeout(Duration::from_secs(8), incoming).await {
                    if !c.allowed(&conn.remote_id().to_string()).await {
                        conn.close(1u32.into(), b"not_authorized");
                        return;
                    }
                    let mut all = c.connections.lock().await;
                    all.retain(|c| c.close_reason().is_none());
                    all.push(conn.clone());
                    drop(all);
                    c.connection(conn).await;
                }
            });
        }
    }
    async fn connection(self: Arc<Self>, conn: Connection) {
        let limit = Arc::new(Semaphore::new(8));
        while let Ok((send, recv)) = conn.accept_bi().await {
            let Ok(permit) = limit.clone().try_acquire_owned() else {
                continue;
            };
            let h = self.clone();
            let peer = conn.remote_id().to_string();
            tokio::spawn(async move {
                let _permit = permit;
                let _ = h.request(peer, send, recv).await;
            });
        }
    }
    async fn request(
        &self,
        peer: String,
        mut send: SendStream,
        mut recv: RecvStream,
    ) -> Result<()> {
        if !self.allowed(&peer).await {
            return Err("remote_not_allowed".into());
        }
        let msg = timeout(Duration::from_secs(8), wire::read_limit(&mut recv, 8192)).await??;
        if msg["kind"] == "remote_revoke_self" {
            self.revoke(&peer, false).await?;
            wire::write(&mut send, &json!({"ok":true})).await?;
            send.finish()?;
            return Ok(());
        }
        if msg["kind"] == "ping" {
            wire::write(&mut send,&json!({"ok":true,"addr":self.ep.addr(),"version":1,"capabilities":["rdp-tunnel-v1","hostd-v1"]})).await?;
            send.finish()?;
            return Ok(());
        }
        self.prune().await;
        let id = msg["id"].as_str().ok_or("remote_expired")?;
        if !hex_id(id) {
            return Err("remote_expired".into());
        }
        let policy = self.policy.lock().await;
        if !policy.controllers.contains(&peer) {
            return Err("remote_not_allowed".into());
        }
        let mut sessions = self.sessions.lock().await;
        let reply = match msg["kind"].as_str().unwrap_or("") {
            "remote_request" => {
                if sessions.get(id).is_some_and(|s| s.peer == peer) {
                    json!({"ok":true})
                } else if !sessions.is_empty() {
                    json!({"ok":false,"error":"remote_busy"})
                } else {
                    let (cancel, _) = watch::channel(false);
                    sessions.insert(
                        id.into(),
                        Session {
                            peer,
                            deadline: now() + 45,
                            cancel,
                            streams: Arc::new(Semaphore::new(2)),
                        },
                    );
                    json!({"ok":true})
                }
            }
            "remote_status" => {
                if let Some(s) = sessions.get_mut(id).filter(|s| s.peer == peer) {
                    s.deadline = now() + 45;
                    json!({"ok":true,"state":"approved","certificate":self.certificate,"username":self.username})
                } else {
                    json!({"ok":false,"error":"remote_expired"})
                }
            }
            "remote_cancel" => {
                if let Some(s) = sessions.get(id).filter(|s| s.peer == peer) {
                    s.cancel.send_replace(true);
                    sessions.remove(id);
                }
                json!({"ok":true})
            }
            "remote_tcp" => {
                let session = sessions
                    .get(id)
                    .filter(|s| s.peer == peer && s.deadline > now() && !*s.cancel.borrow())
                    .cloned();
                drop(sessions);
                drop(policy);
                let Some(s) = session else {
                    wire::write(&mut send, &json!({"ok":false,"error":"remote_not_allowed"}))
                        .await?;
                    send.finish()?;
                    return Ok(());
                };
                let _permit = s
                    .streams
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| "remote_busy")?;
                let mut stop = s.cancel.subscribe();
                if *stop.borrow() {
                    return Err("remote_not_allowed".into());
                }
                let operation = async {
                    let tcp = timeout(
                        Duration::from_secs(5),
                        TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, 3389)),
                    )
                    .await??;
                    wire::write(&mut send, &json!({"ok":true})).await?;
                    crate::candidate::Core::remote_copy(tcp, send, recv).await
                };
                return tokio::select! {_=stop.changed()=>Ok(()),r=operation=>r};
            }
            _ => json!({"ok":false,"error":"host_request_invalid"}),
        };
        drop(sessions);
        drop(policy);
        wire::write(&mut send, &reply).await?;
        send.finish()?;
        Ok(())
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    fn root() -> PathBuf {
        std::env::temp_dir().join(format!("notch-host-{}", random_id()))
    }
    fn request(action: &str) -> Value {
        json!({"protocol":1,"nonce":random_id(),"action":action})
    }
    #[tokio::test]
    async fn host_binding_requires_console_and_persists_separate_identity() {
        let root = root();
        let h = Host::start(
            root.clone(),
            [71; 32],
            "ab".repeat(32),
            "domain\\user".into(),
            true,
        )
        .await
        .unwrap();
        let owner = SecretKey::from_bytes(&[72; 32]).public().to_string();
        let peer = SecretKey::from_bytes(&[73; 32]).public().to_string();
        let mut begin = request("bind_begin");
        begin["owner"] = json!(owner);
        begin["controller"] = json!(peer);
        assert!(h
            .command(&begin, false)
            .await
            .unwrap_err()
            .to_string()
            .contains("local_required"));
        let pending = h.command(&begin, true).await.unwrap();
        assert_eq!(pending["binding"]["code"].as_str().unwrap().len(), 6);
        let mut confirm = request("bind_confirm");
        confirm["binding"] = pending["binding"]["id"].clone();
        confirm["code"] = pending["binding"]["code"].clone();
        assert!(h.command(&confirm, false).await.is_err());
        h.command(&confirm, true).await.unwrap();
        assert!(h.allowed(&peer).await);
        let loaded: Policy =
            serde_json::from_slice(&fs::read(root.join("controllers.json")).unwrap()).unwrap();
        assert!(loaded.controllers.contains(&peer));
        assert!(!loaded.controllers.contains(&owner));
        let mut revoke = request("revoke");
        revoke["controller"] = json!(peer);
        h.command(&revoke, false).await.unwrap();
        assert!(!h.allowed(&peer).await);
        h.ep.close().await;
        fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn signed_local_reply_binds_nonce_and_rejects_forgery() {
        let root = root();
        let h = Host::start(root.clone(), [74; 32], "ab".repeat(32), "user".into(), true)
            .await
            .unwrap();
        let msg = request("status");
        let reply = h.rpc(msg.clone(), false).await;
        assert!(verify_reply(&reply, h.ep.id(), &msg).is_ok());
        let mut changed = msg.clone();
        changed["nonce"] = json!(random_id());
        assert!(verify_reply(&reply, h.ep.id(), &changed).is_err());
        changed = msg.clone();
        changed["action"] = json!("revoke");
        assert!(verify_reply(&reply, h.ep.id(), &changed).is_err());
        let mut forged = reply.clone();
        forged["payload"] = json!([1, 2, 3]);
        assert!(verify_reply(&forged, h.ep.id(), &msg).is_err());
        h.ep.close().await;
        fs::remove_dir_all(root).unwrap();
    }
}
