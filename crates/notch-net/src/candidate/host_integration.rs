//! Bind a distinct boot host over the existing authenticated user channel.
use super::*;
use crate::{host, host_bridge};
use iroh::endpoint::{RecvStream, SendStream};
#[derive(Clone, Serialize, Deserialize)]
pub struct HostPeer {
    pub protocol: u32,
    pub addr: EndpointAddr,
    pub binding: String,
    #[serde(default)]
    pub online: bool,
    #[serde(default)]
    pub path: String,
}
#[derive(Clone, Serialize)]
pub(super) struct Binding {
    pub id: String,
    pub peer: String,
    pub role: String,
    pub owner: String,
    pub controller: String,
    pub addr: EndpointAddr,
    pub nonce: String,
    pub code: String,
    pub expires: u64,
    pub peer_confirmed: bool,
    pub local_confirmed: bool,
}
fn incoming_binding(peer: &str, local: &str, b: &Value) -> Result<Binding> {
    let owner = b["owner"].as_str().ok_or("host_binding_invalid")?;
    let controller = b["controller"].as_str().ok_or("host_binding_invalid")?;
    let addr: EndpointAddr = serde_json::from_value(b["addr"].clone())?;
    let nonce = b["nonce"].as_str().ok_or("host_binding_invalid")?;
    let code = host::binding_code(owner, controller, &addr.id.to_string(), nonce)?;
    let expires = b["expires"].as_u64().ok_or("host_binding_invalid")?;
    if owner != peer
        || controller != local
        || addr.id.to_string() == owner
        || addr.id.to_string() == controller
        || expires <= now()
        || expires > now() + 180
        || b["code"] != code
    {
        return Err("host_binding_invalid".into());
    }
    let id = b["id"]
        .as_str()
        .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("host_binding_invalid")?;
    Ok(Binding {
        id: id.into(),
        peer: peer.into(),
        role: "controller".into(),
        owner: owner.into(),
        controller: controller.into(),
        addr,
        nonce: nonce.into(),
        code,
        expires,
        peer_confirmed: true,
        local_confirmed: false,
    })
}
pub(super) fn load_bindings(root: &Path, saved: &mut Saved) -> String {
    let path = root.join("host-bindings.json");
    if !path.exists() {
        return String::new();
    }
    let parsed = (|| -> Result<BTreeMap<String, HostPeer>> {
        if fs::metadata(&path)?.len() > 65536 {
            return Err("host_binding_storage".into());
        }
        Ok(serde_json::from_slice(&fs::read(path)?)?)
    })();
    match parsed {
        Ok(bindings) => {
            for (id, host) in bindings {
                if host.protocol != 1 || host.addr.id.to_string() == id {
                    return "host_binding_storage".into();
                }
                if let Some(peer) = saved.peers.get_mut(&id) {
                    peer.host = Some(host);
                }
            }
            String::new()
        }
        Err(_) => "host_binding_storage".into(),
    }
}
impl Core {
    pub(super) fn persist_host_bindings(&self, m: &Model) -> Result<()> {
        let bindings: BTreeMap<_, _> = m
            .saved
            .peers
            .iter()
            .filter_map(|(id, p)| p.host.as_ref().map(|h| (id, h)))
            .collect();
        atomic_write(
            &self.root.join("host-bindings.json"),
            &serde_json::to_vec(&bindings)?,
        )
    }
    pub(super) async fn remote_connection(self: &Arc<Self>, peer: &str) -> Result<Connection> {
        let binding = self
            .model
            .lock()
            .await
            .saved
            .peers
            .get(peer)
            .ok_or("not_authorized")?
            .host
            .clone();
        let Some(binding) = binding else {
            return self.connect(peer).await;
        };
        if binding.protocol != 1 {
            return Err("peer_version_old".into());
        }
        if let Some(conn) = self
            .remote
            .lock()
            .await
            .host_connections
            .get(peer)
            .filter(|c| c.close_reason().is_none() && c.remote_id() == binding.addr.id)
        {
            return Ok(conn.clone());
        }
        let conn = timeout(
            Duration::from_secs(8),
            self.ep.connect(binding.addr.clone(), host::ALPN),
        )
        .await??;
        if conn.remote_id() != binding.addr.id {
            return Err("host_identity_invalid".into());
        }
        if !self
            .model
            .lock()
            .await
            .saved
            .peers
            .get(peer)
            .and_then(|p| p.host.as_ref())
            .is_some_and(|h| h.addr.id == binding.addr.id)
        {
            conn.close(1u32.into(), b"not_authorized");
            return Err("not_authorized".into());
        }
        self.remote
            .lock()
            .await
            .host_connections
            .insert(peer.into(), conn.clone());
        Ok(conn)
    }
    pub(super) async fn probe_host(self: &Arc<Self>, peer: &str) {
        let result = async {
            let conn = self.remote_connection(peer).await?;
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(&mut send, &json!({"kind":"ping"})).await?;
            send.finish()?;
            let reply =
                timeout(Duration::from_secs(4), wire::read_limit(&mut recv, 8192)).await??;
            if reply["ok"] != true {
                return Err("host_unavailable".into());
            }
            let addr: EndpointAddr = serde_json::from_value(reply["addr"].clone())?;
            if addr.id != conn.remote_id() {
                return Err("host_identity_invalid".into());
            }
            let path = conn
                .paths()
                .iter()
                .find(|p| p.is_selected())
                .map(|p| if p.is_ip() { "direct" } else { "relay" })
                .unwrap_or("unknown");
            Ok::<_, Box<dyn Error + Send + Sync>>((addr, path.to_string()))
        }
        .await;
        if let Some(h) = self
            .model
            .lock()
            .await
            .saved
            .peers
            .get_mut(peer)
            .and_then(|p| p.host.as_mut())
        {
            h.online = result.is_ok();
            if let Ok((addr, path)) = result {
                h.addr = addr;
                h.path = path;
            } else {
                h.path.clear();
            }
        }
    }
    async fn host_exchange(self: &Arc<Self>, peer: &str, msg: Value) -> Result<Value> {
        let conn = self.connect(peer).await?;
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(&mut send, &msg).await?;
        send.finish()?;
        let v = timeout(Duration::from_secs(8), wire::read_limit(&mut recv, 8192)).await??;
        if v["ok"] != true {
            return Err("host_binding_invalid".into());
        }
        Ok(v)
    }
    pub(super) async fn host_state(&self) -> Value {
        let (pending, error) = {
            let mut r = self.remote.lock().await;
            let count = r.host_bindings.len();
            r.host_bindings.retain(|_, b| b.expires > now());
            if r.host_bindings.len() != count {
                r.host_error = "host_binding_expired".into();
            }
            (
                r.host_bindings.values().cloned().collect::<Vec<_>>(),
                r.host_error.clone(),
            )
        };
        let service = if host_bridge::installed() {
            match host_bridge::local("status", json!({})).await {
                Ok(status) => json!({"installed":true,"ready":true,"status":status}),
                Err(e) => {
                    json!({"installed":true,"ready":false,"error":host::host_error(&e.to_string())})
                }
            }
        } else {
            json!({"installed":false,"ready":false})
        };
        json!({"service":service,"pending":pending,"error":error})
    }
    pub(super) async fn host_rpc(self: &Arc<Self>, msg: Value) -> Result<Value> {
        match msg["action"].as_str().unwrap_or("") {
            "host_status" => Ok(self.host_state().await),
            "host_bind" => {
                self.remote.lock().await.host_error.clear();
                let peer = msg["peer"].as_str().ok_or("peer_missing")?.to_owned();
                if !self.model.lock().await.saved.peers.contains_key(&peer) {
                    return Err("not_authorized".into());
                }
                let caps = self.host_exchange(&peer, json!({"kind":"ping"})).await?;
                if !caps["capabilities"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v == "host-binding-v1"))
                {
                    return Err("peer_version_old".into());
                }
                let owner = self.ep.id().to_string();
                let v = host_bridge::local("bind_begin", json!({"controller":peer,"owner":owner}))
                    .await?;
                let b = &v["binding"];
                let addr: EndpointAddr = serde_json::from_value(v["addr"].clone())?;
                let p = Binding {
                    id: b["id"].as_str().ok_or("host_binding_invalid")?.into(),
                    peer: peer.clone(),
                    role: "office".into(),
                    owner,
                    controller: peer.clone(),
                    addr,
                    nonce: b["nonce"].as_str().ok_or("host_binding_invalid")?.into(),
                    code: b["code"].as_str().ok_or("host_binding_invalid")?.into(),
                    expires: b["expires"].as_u64().ok_or("host_binding_invalid")?,
                    peer_confirmed: false,
                    local_confirmed: false,
                };
                self.remote
                    .lock()
                    .await
                    .host_bindings
                    .insert(p.id.clone(), p.clone());
                if let Err(e) = self
                    .host_exchange(&peer, json!({"kind":"host_binding_offer","binding":p}))
                    .await
                {
                    let _ = host_bridge::local("bind_cancel", json!({"binding":p.id})).await;
                    self.remote.lock().await.host_bindings.remove(&p.id);
                    return Err(e);
                }
                Ok(json!({"ok":true}))
            }
            "host_bind_confirm" | "host_bind_reject" => {
                let id = msg["id"].as_str().ok_or("host_binding_invalid")?;
                let p = self
                    .remote
                    .lock()
                    .await
                    .host_bindings
                    .get(id)
                    .filter(|b| b.expires > now())
                    .cloned()
                    .ok_or("host_binding_expired")?;
                let accept = msg["action"] == "host_bind_confirm";
                if p.role == "controller" {
                    if accept {
                        if let Some(b) = self.remote.lock().await.host_bindings.get_mut(id) {
                            b.local_confirmed = true;
                        }
                    }
                    self.host_exchange(
                        &p.peer,
                        json!({"kind":"host_binding_reply","id":p.id,"accept":accept}),
                    )
                    .await?;
                    if accept {
                        if let Some(b) = self.remote.lock().await.host_bindings.get_mut(id) {
                            b.local_confirmed = true;
                        }
                    } else {
                        self.remote.lock().await.host_bindings.remove(id);
                    }
                } else if !accept {
                    host_bridge::local("bind_cancel", json!({"binding":p.id})).await?;
                    let _ = self
                        .host_exchange(&p.peer, json!({"kind":"host_binding_cancel","id":p.id}))
                        .await;
                    self.remote.lock().await.host_bindings.remove(id);
                } else {
                    if !p.peer_confirmed {
                        return Err("host_binding_waiting".into());
                    }
                    if !p.local_confirmed {
                        host_bridge::local("bind_confirm", json!({"binding":p.id,"code":p.code}))
                            .await?;
                        if let Some(b) = self.remote.lock().await.host_bindings.get_mut(id) {
                            b.local_confirmed = true;
                        }
                    }
                    self.host_exchange(&p.peer, json!({"kind":"host_binding_commit","id":p.id}))
                        .await?;
                    self.remote.lock().await.host_bindings.remove(id);
                }
                Ok(json!({"ok":true}))
            }
            _ => Err("unknown_action".into()),
        }
    }
    pub(super) async fn receive_host_binding(
        self: &Arc<Self>,
        peer: String,
        mut send: SendStream,
        _recv: RecvStream,
        msg: Value,
    ) -> Result<()> {
        let result = async {
            match msg["kind"].as_str().unwrap_or("") {
                "host_binding_offer" => {
                    let b = incoming_binding(&peer, &self.ep.id().to_string(), &msg["binding"])?;
                    let mut r = self.remote.lock().await;
                    r.host_error.clear();
                    if r.host_bindings.len() >= 4 && !r.host_bindings.contains_key(&b.id) {
                        return Err("host_busy".into());
                    }
                    r.host_bindings.entry(b.id.clone()).or_insert(b);
                }
                "host_binding_reply" | "host_binding_cancel" => {
                    let id = msg["id"].as_str().ok_or("host_binding_invalid")?;
                    let mut r = self.remote.lock().await;
                    let b = r
                        .host_bindings
                        .get_mut(id)
                        .filter(|b| b.peer == peer && b.expires > now())
                        .ok_or("host_binding_expired")?;
                    if msg["kind"] == "host_binding_cancel" || msg["accept"] != true {
                        r.host_bindings.remove(id);
                        drop(r);
                        let _ = host_bridge::local("bind_cancel", json!({"binding":id})).await;
                    } else {
                        b.peer_confirmed = true;
                    }
                }
                "host_binding_commit" => {
                    let id = msg["id"].as_str().ok_or("host_binding_invalid")?;
                    let p = self.remote.lock().await.host_bindings.get(id).cloned();
                    if let Some(b) = p {
                        if b.peer != peer
                            || b.role != "controller"
                            || !b.local_confirmed
                            || b.expires <= now()
                        {
                            return Err("host_binding_invalid".into());
                        }
                        let mut m = self.model.lock().await;
                        let p = m.saved.peers.get_mut(&peer).ok_or("not_authorized")?;
                        let before = p.host.clone();
                        p.host = Some(HostPeer {
                            protocol: 1,
                            addr: b.addr,
                            binding: id.into(),
                            online: false,
                            path: String::new(),
                        });
                        if self.persist_host_bindings(&m).is_err() {
                            if let Some(p) = m.saved.peers.get_mut(&peer) {
                                p.host = before;
                            }
                            return Err("host_policy_failed".into());
                        }
                        drop(m);
                        self.remote.lock().await.host_bindings.remove(id);
                    } else if !self
                        .model
                        .lock()
                        .await
                        .saved
                        .peers
                        .get(&peer)
                        .and_then(|p| p.host.as_ref())
                        .is_some_and(|h| h.binding == id)
                    {
                        return Err("host_binding_expired".into());
                    }
                }
                _ => return Err("host_binding_invalid".into()),
            }
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        }
        .await;
        let reply = match result {
            Ok(()) => json!({"ok":true}),
            Err(e) => json!({"ok":false,"error":host::host_error(&e.to_string())}),
        };
        wire::write(&mut send, &reply).await?;
        send.finish()?;
        Ok(())
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    fn ids() -> (String, String, EndpointAddr) {
        (
            SecretKey::from_bytes(&[81; 32]).public().to_string(),
            SecretKey::from_bytes(&[82; 32]).public().to_string(),
            EndpointAddr::new(SecretKey::from_bytes(&[83; 32]).public()),
        )
    }
    #[test]
    fn binding_cannot_change_sender_controller_confirmation_or_expiry() {
        let (owner, controller, addr) = ids();
        let nonce = random_id();
        let code = host::binding_code(&owner, &controller, &addr.id.to_string(), &nonce).unwrap();
        let offer = json!({"id":random_id(),"owner":owner,"controller":controller,"addr":addr,"nonce":nonce,"code":code,"expires":now()+120});
        assert!(
            !incoming_binding(&owner, &controller, &offer)
                .unwrap()
                .local_confirmed
        );
        for (key, value) in [
            ("code", json!("wrong")),
            ("controller", json!(owner)),
            ("owner", json!(controller)),
            ("expires", json!(now() - 1)),
            ("expires", json!(now() + 3600)),
            ("id", json!("invalid")),
        ] {
            let mut bad = offer.clone();
            bad[key] = value;
            assert!(incoming_binding(&owner, &controller, &bad).is_err());
        }
    }
    #[test]
    fn rollback_roundtrip_preserves_host_binding_and_never_resurrects_removed_peers() {
        let (owner, _, addr) = ids();
        let root = std::env::temp_dir().join(format!("ns-host-skew-{}", random_id()));
        fs::create_dir_all(&root).unwrap();
        let host = HostPeer {
            protocol: 1,
            addr: addr.clone(),
            binding: random_id(),
            online: false,
            path: String::new(),
        };
        let peer = Peer {
            system: None,
            id: owner.clone(),
            name: "test".into(),
            addr: EndpointAddr::new(owner.parse().unwrap()),
            online: false,
            path: String::new(),
            rtt_ms: 0,
            host: Some(host.clone()),
        };
        let mut saved = Saved::default();
        saved.peers.insert(owner.clone(), peer);
        let legacy = serde_json::to_vec(&saved).unwrap();
        assert!(!String::from_utf8_lossy(&legacy).contains("binding"));
        atomic_write(
            &root.join("host-bindings.json"),
            &serde_json::to_vec(&BTreeMap::from([(owner.clone(), host)])).unwrap(),
        )
        .unwrap();
        let mut restored: Saved = serde_json::from_slice(&legacy).unwrap();
        assert!(restored.peers[&owner].host.is_none());
        assert_eq!(load_bindings(&root, &mut restored), "");
        assert_eq!(
            restored.peers[&owner].host.as_ref().unwrap().addr.id,
            addr.id
        );
        let mut deleted = Saved::default();
        assert_eq!(load_bindings(&root, &mut deleted), "");
        assert!(deleted.peers.is_empty());
        fs::write(root.join("host-bindings.json"), b"broken").unwrap();
        assert_eq!(load_bindings(&root, &mut restored), "host_binding_storage");
        assert_eq!(restored.peers.len(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
