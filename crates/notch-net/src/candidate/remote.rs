//! Paired-device remote sessions. Both host destinations are fixed locally.
use super::*;
use iroh::endpoint::{RecvStream, SendStream};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    net::{TcpListener, TcpStream},
    sync::watch,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Engine {
    Rdp,
    Desktop,
}
impl Engine {
    fn parse(value: Option<&Value>) -> Result<Self> {
        match value.map(Value::as_str) {
            None | Some(Some("rdp-v1")) => Ok(Self::Rdp),
            Some(Some("desktop-v1")) => Ok(Self::Desktop),
            _ => Err("remote_engine_unsupported".into()),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Rdp => "rdp-v1",
            Self::Desktop => "desktop-v1",
        }
    }
    fn offered(msg: &Value) -> Result<Vec<Self>> {
        let Some(value) = msg.get("engines") else {
            return Ok(vec![Self::Rdp]);
        };
        let values = value
            .as_array()
            .filter(|a| (1..=2).contains(&a.len()))
            .ok_or("remote_engine_unsupported")?;
        let mut engines = Vec::new();
        for value in values {
            let e = Self::parse(Some(value))?;
            if engines.contains(&e) {
                return Err("remote_engine_unsupported".into());
            }
            engines.push(e);
        }
        Ok(engines)
    }
    fn negotiate(offered: &[Self], caps: &Value) -> Result<Self> {
        let has = |name: &str| {
            caps["capabilities"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == name))
        };
        if offered.contains(&Self::Desktop) && has("desktop-v1") {
            Ok(Self::Desktop)
        } else if offered.contains(&Self::Rdp) && has("rdp-tunnel-v1") {
            Ok(Self::Rdp)
        } else {
            Err("peer_version_old".into())
        }
    }
    fn message(self, kind: &str, id: &str) -> Value {
        let mut msg = json!({"kind":kind,"id":id});
        if self == Self::Desktop {
            if kind == "remote_request" {
                msg["engines"] = json!([self.name()]);
            } else {
                msg["engine"] = self.name().into();
            }
        }
        msg
    }
    fn check_reply(self, reply: &Value) -> Result<()> {
        if Self::parse(reply.get("engine"))? != self {
            return Err("remote_engine_unsupported".into());
        }
        Ok(())
    }
    fn approval(self, reply: &Value) -> Result<(&str, &str)> {
        self.check_reply(reply)?;
        if self == Self::Desktop {
            return Ok(("", ""));
        }
        let cert = reply["certificate"].as_str().ok_or("remote_certificate")?;
        if cert.len() != 64 || !cert.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("remote_certificate".into());
        }
        let user = reply["username"].as_str().unwrap_or("");
        if user.len() > 256 || user.chars().any(char::is_control) {
            return Err("invalid_name".into());
        }
        Ok((cert, user))
    }
}

#[derive(Clone)]
struct Session {
    engine: Engine,
    desktop_claimed: bool,
    peer: String,
    state: String,
    deadline: u64,
    cancel: watch::Sender<bool>,
    streams: Arc<Semaphore>,
}
struct Controller {
    engine: Engine,
    ticket: Option<LocalTicket>,
    id: String,
    peer: String,
    state: String,
    port: u16,
    certificate: String,
    username: String,
    error: String,
    cancel: watch::Sender<bool>,
}
// The bytes are random; Hash's fixed-size equality is constant-time. Never
// derive Debug/Serialize or place this capability on a peer stream.
struct LocalTicket(blake3::Hash);
impl LocalTicket {
    fn new() -> Self {
        Self(blake3::Hash::from_bytes(rand::random::<[u8; 32]>()))
    }
    async fn read(socket: &mut (impl AsyncRead + Unpin)) -> Result<[u8; 32]> {
        let mut bytes = [0; 32];
        timeout(Duration::from_secs(2), socket.read_exact(&mut bytes))
            .await
            .map_err(|_| "remote_not_allowed")?
            .map_err(|_| "remote_not_allowed")?;
        Ok(bytes)
    }
}
impl Controller {
    fn view(&self) -> Value {
        let mut v = json!({"peer":self.peer,"state":self.state,"port":self.port,"engine":self.engine.name(),"certificate":self.certificate,"username":self.username,"error":self.error});
        if self.engine == Engine::Desktop && self.state == "ready" && !*self.cancel.borrow() {
            if let Some(ticket) = &self.ticket {
                v["local_ticket"] = ticket.0.to_hex().to_string().into();
            }
        }
        v
    }
    fn redeem(&mut self, id: &str, proof: [u8; 32]) -> Result<()> {
        if self.id != id
            || self.engine != Engine::Desktop
            || self.state != "ready"
            || *self.cancel.borrow()
            || !self
                .ticket
                .as_ref()
                .is_some_and(|t| t.0 == blake3::Hash::from_bytes(proof))
        {
            return Err("remote_not_allowed".into());
        }
        self.ticket = None;
        Ok(())
    }
    fn stop(&mut self) {
        self.ticket = None;
        self.cancel.send_replace(true);
    }
}
#[derive(Default)]
pub struct Remote {
    desktop_ready: bool,
    native_ready: bool,
    pending_desktop: Option<(String, tokio::io::DuplexStream)>,
    pub(super) host_connections: BTreeMap<String, Connection>,
    pub(super) host_bindings: BTreeMap<String, super::host_integration::Binding>,
    pub(super) host_error: String,
    certificate: String,
    username: String,
    grants: Vec<String>,
    sessions: BTreeMap<String, Session>,
    controller: Option<Controller>,
}
impl Remote {
    pub(super) fn desktop_ready(&self) -> bool {
        (cfg!(unix) && self.desktop_ready) || self.native_ready
    }
    fn available(&self, engine: Engine) -> bool {
        match engine {
            Engine::Desktop => self.desktop_ready(),
            Engine::Rdp => !self.certificate.is_empty(),
        }
    }
    fn request(&mut self, peer: String, id: &str, msg: &Value) -> Result<Value> {
        let offered = Engine::offered(msg)?;
        if msg.get("engine").is_some() {
            return Err("remote_engine_unsupported".into());
        }
        let engine = [Engine::Desktop, Engine::Rdp]
            .into_iter()
            .find(|e| offered.contains(e) && self.available(*e))
            .ok_or("remote_host_unavailable")?;
        if self.sessions.contains_key(id)
            || self.controller.as_ref().is_some_and(|c| c.state != "ended")
            || self
                .sessions
                .values()
                .any(|s| s.state == "approved" || s.peer == peer)
            || self.sessions.len() >= 4
        {
            return Err("remote_busy".into());
        }
        // Never reuse a prior RDP or X11 grant to share a Mac/Windows console.
        let approved =
            self.grants.contains(&peer) && !(engine == Engine::Desktop && self.native_ready);
        let (cancel, _) = watch::channel(false);
        self.sessions.insert(
            id.to_owned(),
            Session {
                engine,
                desktop_claimed: false,
                peer,
                state: if approved { "approved" } else { "waiting" }.into(),
                deadline: now() + if approved { 45 } else { 120 },
                cancel,
                streams: Arc::new(Semaphore::new(2)),
            },
        );
        Ok(json!({"ok":true}))
    }
    // The local user chooses Allow once in the visible desktop window. The
    // IPC socket carrying that decision becomes the only media channel. It
    // cannot select a TCP destination, a path, another engine or a credential.
    fn accept_desktop(
        &mut self,
        id: &str,
        peer: &str,
    ) -> Result<(tokio::io::DuplexStream, watch::Sender<bool>)> {
        self.prune();
        if !self.native_ready
            || self.desktop_ready
            || self.sessions.values().any(|s| s.state == "approved")
            || self.controller.as_ref().is_some_and(|c| c.state != "ended")
        {
            return Err("remote_busy".into());
        }
        let session = self.sessions.get_mut(id).ok_or("remote_expired")?;
        if session.peer != peer
            || session.state != "waiting"
            || session.engine != Engine::Desktop
            || session.desktop_claimed
        {
            return Err("remote_not_allowed".into());
        }
        let (client, host) = tokio::io::duplex(128 * 1024);
        session.state = "approved".into();
        session.deadline = now() + 45;
        self.pending_desktop = Some((id.to_owned(), host));
        Ok((client, session.cancel.clone()))
    }

    fn take_desktop(&mut self, id: &str, peer: &str) -> Result<tokio::io::DuplexStream> {
        let s = self.permitted(id, peer)?;
        if !self.native_ready
            || !s.desktop_claimed
            || s.engine != Engine::Desktop
            || !self.pending_desktop.as_ref().is_some_and(|v| v.0 == id)
        {
            return Err("remote_not_allowed".into());
        }
        let (_, stream) = self.pending_desktop.take().ok_or("remote_expired")?;
        Ok(stream)
    }
    fn cancel_engine(&mut self, engine: Engine) {
        if engine == Engine::Desktop {
            self.pending_desktop = None;
        }
        self.sessions.retain(|_, s| {
            if s.engine == engine {
                s.cancel.send_replace(true);
                false
            } else {
                true
            }
        });
    }
    pub fn load(root: &Path) -> Result<Self> {
        let file = root.join("remote-grants.json");
        let grants = if file.exists() {
            serde_json::from_slice(&fs::read(file)?)?
        } else {
            vec![]
        };
        Ok(Self {
            grants,
            ..Self::default()
        })
    }
    fn prune(&mut self) {
        self.sessions.retain(|_, s| {
            let alive = s.deadline > now() && !*s.cancel.borrow();
            if !alive {
                s.cancel.send_replace(true);
            }
            alive
        });
        if self
            .pending_desktop
            .as_ref()
            .is_some_and(|(id, _)| !self.sessions.contains_key(id))
        {
            self.pending_desktop = None;
        }
    }
    fn permitted(&self, id: &str, peer: &str) -> Result<Session> {
        let s = self.sessions.get(id).ok_or("remote_expired")?;
        if s.peer != peer || s.state != "approved" || s.deadline <= now() || *s.cancel.borrow() {
            return Err("remote_not_allowed".into());
        }
        Ok(s.clone())
    }
    fn stop_peer(&mut self, peer: &str) {
        self.sessions.retain(|_, s| {
            if s.peer == peer {
                s.cancel.send_replace(true);
                false
            } else {
                true
            }
        });
        if let Some(c) = &mut self.controller {
            if c.peer == peer {
                c.stop();
            }
        }
    }
    fn claim_stream(&mut self, id: &str, peer: &str) -> Result<Session> {
        let session = self.permitted(id, peer)?;
        if session.engine == Engine::Desktop {
            let s = self.sessions.get_mut(id).ok_or("remote_expired")?;
            if s.desktop_claimed {
                return Err("remote_not_allowed".into());
            }
            s.desktop_claimed = true;
        }
        Ok(session)
    }
}

impl Core {
    pub async fn remote_revoke(self: &Arc<Self>, peer: &str) -> Result<()> {
        // Stop user-session access (and invalidate any unredeemed local ticket)
        // even if the separate boot service is currently unreachable.
        {
            let mut r = self.remote.lock().await;
            let grants: Vec<_> = r
                .grants
                .iter()
                .filter(|p| p.as_str() != peer)
                .cloned()
                .collect();
            atomic_write(
                &self.root.join("remote-grants.json"),
                &serde_json::to_vec(&grants)?,
            )?;
            r.grants = grants;
            r.stop_peer(peer);
        }
        if crate::host_bridge::installed() {
            crate::host_bridge::local("revoke", json!({"controller":peer})).await?;
        }
        if self
            .model
            .lock()
            .await
            .saved
            .peers
            .get(peer)
            .is_some_and(|p| p.host.is_some())
        {
            let conn = self.remote_connection(peer).await?;
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(&mut send, &json!({"kind":"remote_revoke_self"})).await?;
            send.finish()?;
            let reply =
                timeout(Duration::from_secs(8), wire::read_limit(&mut recv, 8192)).await??;
            if reply["ok"] != true {
                return Err("host_unavailable".into());
            }
            let mut m = self.model.lock().await;
            if let Some(p) = m.saved.peers.get_mut(peer) {
                p.host = None;
            }
            self.persist_host_bindings(&m)?;
        }
        let mut r = self.remote.lock().await;
        if let Some(conn) = r.host_connections.remove(peer) {
            conn.close(1u32.into(), b"revoked");
        }
        Ok(())
    }
    pub(super) async fn desktop_accept<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        mut socket: S,
        msg: &Value,
    ) -> Result<()> {
        if msg["token"].as_str() != Some(&self.token) {
            return Err("not_authorized".into());
        }
        let id = msg["id"].as_str().ok_or("remote_expired")?;
        let peer = msg["peer"].as_str().ok_or("peer_missing")?;
        let accepted = self.remote.lock().await.accept_desktop(id, peer);
        let (pipe, cancel) = match accepted {
            Ok(value) => value,
            Err(e) => {
                return wire::write(
                    &mut socket,
                    &json!({"ok":false,"error":safe_error(&e.to_string())}),
                )
                .await
            }
        };
        let mut stop = cancel.subscribe();
        self.desktop_wake.notify_one();
        let channel = async {
            if *cancel.borrow() {
                return Err("remote_not_allowed".into());
            }
            wire::write(&mut socket, &json!({"ok":true,"result":{"attached":true}})).await?;
            let (mut local_read, mut local_write) = tokio::io::split(socket);
            let (mut net_read, mut net_write) = tokio::io::split(pipe);
            tokio::select! {
                result=tokio::io::copy(&mut local_read,&mut net_write)=>{ result?; },
                result=tokio::io::copy(&mut net_read,&mut local_write)=>{ result?; },
            }
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        };
        let result = tokio::select! { biased; _=stop.changed()=>Ok(()), result=channel=>result };
        cancel.send_replace(true);
        self.desktop_wake.notify_one();
        result
    }
    pub async fn remote_rpc(self: &Arc<Self>, msg: Value) -> Result<Value> {
        let action = msg["action"].as_str().ok_or("unknown_action")?;
        match action {
            "remote_stream_host" => {
                let ready = msg["ready"].as_bool().ok_or("invalid_request")?;
                let mut r = self.remote.lock().await;
                if ready && r.desktop_ready {
                    return Err("remote_busy".into());
                }
                if !ready && r.native_ready {
                    r.cancel_engine(Engine::Desktop);
                }
                r.native_ready = ready;
                Ok(json!({"ready":ready}))
            }
            "remote_end_desktop" => {
                let id = msg["id"].as_str().ok_or("remote_expired")?;
                let mut r = self.remote.lock().await;
                if !r.native_ready
                    || !r
                        .sessions
                        .get(id)
                        .is_some_and(|s| s.engine == Engine::Desktop)
                {
                    return Err("remote_expired".into());
                }
                if let Some(s) = r.sessions.remove(id) {
                    s.cancel.send_replace(true);
                }
                r.prune();
                self.desktop_wake.notify_one();
                Ok(json!({"ok":true}))
            }
            "remote_desktop_host" => {
                if !cfg!(unix) {
                    return Err("remote_host_unavailable".into());
                }
                let ready = msg["ready"].as_bool().ok_or("remote_host_unavailable")?;
                if !msg.as_object().is_some_and(|m| {
                    m.keys()
                        .all(|k| matches!(k.as_str(), "action" | "token" | "ready"))
                }) {
                    return Err("remote_host_unavailable".into());
                }
                let mut r = self.remote.lock().await;
                if r.native_ready {
                    return Err("remote_busy".into());
                }
                r.desktop_ready = ready;
                if !ready {
                    r.cancel_engine(Engine::Desktop);
                }
                Ok(json!({"ok":true}))
            }
            "remote_host" => {
                let cert = msg["certificate"].as_str().unwrap_or("");
                if !cert.is_empty()
                    && (cert.len() != 64 || !cert.bytes().all(|b| b.is_ascii_hexdigit()))
                {
                    return Err("remote_certificate".into());
                }
                if !cert.is_empty() && !cfg!(windows) {
                    return Err("remote_host_unavailable".into());
                }
                let mut r = self.remote.lock().await;
                r.certificate = cert.to_ascii_lowercase();
                let username = msg["username"].as_str().unwrap_or("");
                if username.len() > 256 || username.chars().any(char::is_control) {
                    return Err("invalid_name".into());
                }
                r.username = username.into();
                if cert.is_empty() {
                    r.cancel_engine(Engine::Rdp);
                }
                Ok(json!({"ok":true}))
            }
            "remote_status" => {
                let mut r = self.remote.lock().await;
                r.prune();
                let incoming: Vec<Value> = r
                    .sessions
                    .iter()
                    .filter(|(_,s)|s.state!="declined")
                    .map(|(id, s)| json!({"id":id,"peer":s.peer,"state":s.state,"engine":s.engine.name(),"interactive":r.native_ready&&s.engine==Engine::Desktop}))
                    .collect();
                let controller = r.controller.as_ref().map(Controller::view);
                let mut result = json!({"host_ready":r.desktop_ready()||!r.certificate.is_empty(),"desktop_ready":r.desktop_ready(),"rdp_ready":!r.certificate.is_empty(),"native_ready":r.native_ready,"incoming":incoming,"grants":r.grants,"controller":controller});
                drop(r);
                let host = self.host_state().await;
                if let Some(active) = host["service"]["status"]["incoming"].as_array() {
                    if let Some(list) = result["incoming"].as_array_mut() {
                        list.extend(active.iter().cloned());
                    }
                }
                if let Some(allowed) = host["service"]["status"]["grants"].as_array() {
                    if let Some(list) = result["grants"].as_array_mut() {
                        for p in allowed {
                            if !list.contains(p) {
                                list.push(p.clone());
                            }
                        }
                    }
                }
                result["host"] = host;
                Ok(result)
            }
            "remote_decide" => {
                let id = msg["id"].as_str().ok_or("remote_expired")?;
                let mut r = self.remote.lock().await;
                r.prune();
                let busy = r
                    .sessions
                    .iter()
                    .any(|(other, s)| other != id && s.state == "approved");
                let native = r.native_ready;
                let s = r.sessions.get_mut(id).ok_or("remote_expired")?;
                if s.state != "waiting" {
                    return Err("remote_expired".into());
                }
                if msg["accept"] == true {
                    if native && s.engine == Engine::Desktop {
                        return Err("remote_not_allowed".into());
                    }
                    if busy {
                        return Err("remote_busy".into());
                    }
                    s.state = "approved".into();
                    s.deadline = now() + 45;
                    let peer = s.peer.clone();
                    if msg["remember"] == true && !r.grants.contains(&peer) {
                        let mut grants = r.grants.clone();
                        grants.push(peer);
                        atomic_write(
                            &self.root.join("remote-grants.json"),
                            &serde_json::to_vec(&grants)?,
                        )?;
                        r.grants = grants;
                    }
                } else {
                    s.state = "declined".into();
                    s.deadline = now() + 15;
                }
                Ok(json!({"ok":true}))
            }
            "remote_revoke" => {
                self.remote_revoke(msg["peer"].as_str().ok_or("peer_missing")?)
                    .await?;
                Ok(json!({"ok":true}))
            }
            "remote_connect" => {
                let offered = Engine::offered(&msg)?;
                if msg.get("engine").is_some() {
                    return Err("remote_engine_unsupported".into());
                }
                let peer = msg["peer"].as_str().ok_or("peer_missing")?.to_owned();
                if !self.model.lock().await.saved.peers.contains_key(&peer) {
                    return Err("not_authorized".into());
                }
                let id = random_id();
                let (cancel, _) = watch::channel(false);
                let mut r = self.remote.lock().await;
                r.prune();
                if r.controller.as_ref().is_some_and(|c| c.state != "ended")
                    || r.sessions
                        .values()
                        .any(|s| s.state == "approved" || s.state == "waiting")
                {
                    return Err("remote_busy".into());
                }
                r.controller = Some(Controller {
                    engine: offered[0],
                    ticket: None,
                    id: id.clone(),
                    peer: peer.clone(),
                    state: "waiting".into(),
                    port: 0,
                    certificate: String::new(),
                    username: String::new(),
                    error: String::new(),
                    cancel: cancel.clone(),
                });
                drop(r);
                let core = self.clone();
                tokio::spawn(async move {
                    let stop = cancel.subscribe();
                    let result = core.remote_controller(&peer, &id, &offered, stop).await;
                    if let Some(c) = core
                        .remote
                        .lock()
                        .await
                        .controller
                        .as_mut()
                        .filter(|c| c.id == id)
                    {
                        c.stop();
                        c.state = "ended".into();
                        c.port = 0;
                        c.error = result
                            .err()
                            .map(|e| safe_error(&e.to_string()))
                            .unwrap_or_default();
                    }
                });
                Ok(json!({"ok":true}))
            }
            "remote_stop" => {
                if let Some(c) = &mut self.remote.lock().await.controller {
                    c.stop();
                }
                Ok(json!({"ok":true}))
            }
            _ => Err("unknown_action".into()),
        }
    }
    async fn remote_exchange(
        self: &Arc<Self>,
        peer: &str,
        pinned: Option<&Connection>,
        msg: Value,
    ) -> Result<Value> {
        let conn = match pinned {
            Some(c) => c.clone(),
            None => self.remote_connection(peer).await?,
        };
        timeout(Duration::from_secs(9), async {
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(&mut send, &msg).await?;
            send.finish()?;
            let v = wire::read_limit(&mut recv, 8192).await?;
            if v["ok"] != true {
                return Err(v["error"]
                    .as_str()
                    .unwrap_or("peer_version_old")
                    .to_owned()
                    .into());
            }
            Ok(v)
        })
        .await?
    }
    async fn remote_controller(
        self: &Arc<Self>,
        peer: &str,
        id: &str,
        offered: &[Engine],
        mut stop: watch::Receiver<bool>,
    ) -> Result<()> {
        if *stop.borrow() {
            return Ok(());
        }
        let start = async {
            // A desktop-only viewer connects to the paired user endpoint. The
            // separately bound boot service remains the preferred RDP route.
            let conn = if offered == [Engine::Desktop] {
                self.connect(peer).await?
            } else {
                self.remote_connection(peer).await?
            };
            let caps = self
                .remote_exchange(peer, Some(&conn), json!({"kind":"ping"}))
                .await?;
            let engine = Engine::negotiate(offered, &caps)?;
            if engine == Engine::Desktop
                && (conn.alpn() != ALPN || conn.remote_id().to_string() != peer)
            {
                return Err("remote_not_allowed".into());
            }
            Ok::<_, Box<dyn Error + Send + Sync>>((engine, conn))
        };
        let (engine, conn) = tokio::select! {_=stop.changed()=>return Ok(()), r=start=>r?};
        let pinned = (engine == Engine::Desktop).then_some(conn);
        let result = self
            .run_controller(peer, id, engine, pinned.as_ref(), stop)
            .await;
        if let Some(c) = self
            .remote
            .lock()
            .await
            .controller
            .as_mut()
            .filter(|c| c.id == id)
        {
            c.stop();
        }
        let _ = self
            .remote_exchange(peer, pinned.as_ref(), engine.message("remote_cancel", id))
            .await;
        result
    }
    async fn run_controller(
        self: &Arc<Self>,
        peer: &str,
        id: &str,
        engine: Engine,
        pinned: Option<&Connection>,
        mut stop: watch::Receiver<bool>,
    ) -> Result<()> {
        let requested = self.remote_exchange(peer, pinned, engine.message("remote_request", id));
        tokio::select! { _ = stop.changed() => return Ok(()), r = requested => {r?;} }
        let deadline = now() + 120;
        let listener;
        loop {
            let v = tokio::select! { _ = stop.changed() => return Ok(()), v=self.remote_exchange(peer,pinned,engine.message("remote_status",id))=>v? };
            if v["state"] == "approved" {
                let (cert, username) = engine.approval(&v)?;
                listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
                if let Some(c) = self
                    .remote
                    .lock()
                    .await
                    .controller
                    .as_mut()
                    .filter(|c| c.id == id)
                {
                    c.state = "ready".into();
                    c.engine = engine;
                    if *c.cancel.borrow() {
                        return Ok(());
                    }
                    c.ticket = (engine == Engine::Desktop).then(LocalTicket::new);
                    c.port = listener.local_addr()?.port();
                    c.certificate = cert.into();
                    c.username = username.into();
                }
                break;
            }
            if now() > deadline {
                return Err("remote_expired".into());
            }
            tokio::select! { _=stop.changed()=>return Ok(()), _=tokio::time::sleep(Duration::from_secs(1))=>{} }
        }
        let slots = Arc::new(Semaphore::new(2));
        let mut tick = tokio::time::interval(Duration::from_secs(3));
        loop {
            tokio::select! {
                _=stop.changed()=>return Ok(()),
                _=tick.tick()=>{
                    let v=tokio::select!{_=stop.changed()=>return Ok(()),v=self.remote_exchange(peer,pinned,engine.message("remote_status",id))=>v?};
                    if v["state"]!="approved"{return Err("remote_not_allowed".into());}
                    engine.check_reply(&v)?;
                },
                accepted=listener.accept()=>{
                    let (tcp,_) = accepted?;
                    let Ok(permit) = slots.clone().try_acquire_owned() else {continue};
                    let core=self.clone(); let peer=peer.to_owned();let id=id.to_owned();let cancel=stop.clone();let pinned=pinned.cloned();
                    tokio::spawn(async move {
                        let _permit=permit;
                        let _ = core.remote_outgoing(&peer,&id,engine,pinned.as_ref(),tcp,cancel).await;
                    });
                }
            }
        }
    }
    async fn remote_outgoing(
        self: &Arc<Self>,
        peer: &str,
        id: &str,
        engine: Engine,
        pinned: Option<&Connection>,
        mut tcp: TcpStream,
        mut stop: watch::Receiver<bool>,
    ) -> Result<()> {
        let operation = async {
            if engine == Engine::Desktop {
                let proof = LocalTicket::read(&mut tcp).await?;
                self.remote
                    .lock()
                    .await
                    .controller
                    .as_mut()
                    .ok_or("remote_not_allowed")?
                    .redeem(id, proof)?;
            }
            let conn = match pinned {
                Some(c) => c.clone(),
                None => self.remote_connection(peer).await?,
            };
            let (mut send, mut recv) = conn.open_bi().await?;
            wire::write(&mut send, &engine.message("remote_tcp", id)).await?;
            let reply =
                timeout(Duration::from_secs(8), wire::read_limit(&mut recv, 8192)).await??;
            if reply["ok"] != true {
                return Err("remote_not_allowed".into());
            }
            Self::remote_copy(tcp, send, recv).await
        };
        if *stop.borrow() {
            return Ok(());
        }
        tokio::select! { biased; _=stop.changed()=>Ok(()), r=operation=>r }
    }
    pub(crate) async fn remote_copy(
        tcp: TcpStream,
        send: SendStream,
        recv: RecvStream,
    ) -> Result<()> {
        tcp.set_nodelay(true)?;
        Self::copy_stream(tcp, send, recv).await
    }
    async fn copy_stream<S: AsyncRead + AsyncWrite + Unpin>(
        socket: S,
        mut send: SendStream,
        mut recv: RecvStream,
    ) -> Result<()> {
        let (mut read, mut write) = tokio::io::split(socket);
        tokio::try_join!(
            async {
                tokio::io::copy(&mut read, &mut send).await?;
                send.finish()?;
                Ok::<_, Box<dyn Error + Send + Sync>>(())
            },
            async {
                tokio::io::copy(&mut recv, &mut write).await?;
                tokio::io::AsyncWriteExt::shutdown(&mut write).await?;
                Ok::<_, Box<dyn Error + Send + Sync>>(())
            }
        )?;
        Ok(())
    }
    #[cfg(unix)]
    async fn desktop_socket(root: &Path) -> Result<tokio::net::UnixStream> {
        use std::os::unix::fs::{FileTypeExt, MetadataExt};
        let path = root.join("desktop.sock");
        let dir = fs::symlink_metadata(root).map_err(|_| "remote_host_unavailable")?;
        let meta = fs::symlink_metadata(&path).map_err(|_| "remote_host_unavailable")?;
        if !dir.is_dir()
            || dir.mode() & 0o077 != 0
            || !meta.file_type().is_socket()
            || meta.uid() != dir.uid()
        {
            return Err("remote_host_unavailable".into());
        }
        let socket = tokio::net::UnixStream::connect(path)
            .await
            .map_err(|_| "remote_host_unavailable")?;
        if socket
            .peer_cred()
            .map_err(|_| "remote_host_unavailable")?
            .uid()
            != dir.uid()
        {
            return Err("remote_host_unavailable".into());
        }
        Ok(socket)
    }
    async fn session_expiry(&self, id: &str, peer: &str) -> Result<()> {
        loop {
            let mut r = self.remote.lock().await;
            r.prune();
            let expires = r.permitted(id, peer)?.deadline;
            drop(r);
            tokio::time::sleep(Duration::from_secs(expires.saturating_sub(now()))).await;
        }
    }
    pub async fn receive_remote(
        self: &Arc<Self>,
        peer: String,
        mut send: SendStream,
        recv: RecvStream,
        msg: Value,
    ) -> Result<()> {
        let kind = msg["kind"].as_str().unwrap_or("");
        let id = msg["id"].as_str().ok_or("remote_expired")?;
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("remote_expired".into());
        }
        let mut r = self.remote.lock().await;
        r.prune();
        // The session owns its engine. A subsequent frame cannot redirect it.
        if kind != "remote_request" && msg.get("engine").is_some() {
            let engine = Engine::parse(msg.get("engine"));
            if !engine.is_ok_and(|e| {
                r.sessions
                    .get(id)
                    .is_some_and(|s| s.peer == peer && s.engine == e)
            }) {
                drop(r);
                wire::write(
                    &mut send,
                    &json!({"ok":false,"error":"remote_engine_unsupported"}),
                )
                .await?;
                send.finish()?;
                return Ok(());
            }
        }
        let reply = match kind {
            "remote_request" => r
                .request(peer, id, &msg)
                .unwrap_or_else(|e| json!({"ok":false,"error":safe_error(&e.to_string())})),
            "remote_cancel" => {
                if let Some(s) = r.sessions.get(id).filter(|s| s.peer == peer) {
                    s.cancel.send_replace(true);
                    r.sessions.remove(id);
                }
                json!({"ok":true})
            }
            "remote_status" => match r.sessions.get_mut(id).filter(|s| s.peer == peer) {
                Some(s) => {
                    if s.state == "declined" {
                        drop(r);
                        wire::write(&mut send, &json!({"ok":false,"error":"remote_declined"}))
                            .await?;
                        send.finish()?;
                        return Ok(());
                    }
                    if s.state == "approved" {
                        s.deadline = now() + 45;
                    }
                    let state = s.state.clone();
                    if s.engine == Engine::Desktop {
                        json!({"ok":true,"state":state,"engine":"desktop-v1"})
                    } else {
                        json!({"ok":true,"state":state,"certificate":if state=="approved"{r.certificate.clone()}else{String::new()},"username":if state=="approved"{r.username.clone()}else{String::new()}})
                    }
                }
                None => json!({"ok":false,"error":"remote_expired"}),
            },
            "remote_tcp" => {
                let session = r.claim_stream(id, &peer);
                let desktop = if r.native_ready
                    && session.as_ref().is_ok_and(|s| s.engine == Engine::Desktop)
                {
                    Some(r.take_desktop(id, &peer)?)
                } else {
                    None
                };
                drop(r);
                let session = match session {
                    Ok(s) => s,
                    Err(_) => {
                        wire::write(&mut send, &json!({"ok":false,"error":"remote_not_allowed"}))
                            .await?;
                        send.finish()?;
                        return Ok(());
                    }
                };
                let _permit = session
                    .streams
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| "remote_busy")?;
                let mut stop = session.cancel.subscribe();
                let operation = async {
                    if session.engine == Engine::Desktop {
                        if let Some(pipe) = desktop {
                            if *session.cancel.borrow() {
                                return Err("remote_not_allowed".into());
                            }
                            wire::write(&mut send, &json!({"ok":true})).await?;
                            return Self::copy_stream(pipe, send, recv).await;
                        }
                        #[cfg(unix)]
                        {
                            let socket =
                                timeout(Duration::from_secs(5), Self::desktop_socket(&self.root))
                                    .await;
                            let Ok(Ok(socket)) = socket else {
                                wire::write(
                                    &mut send,
                                    &json!({"ok":false,"error":"remote_host_unavailable"}),
                                )
                                .await?;
                                send.finish()?;
                                return Ok(());
                            };
                            if *session.cancel.borrow() {
                                return Err("remote_not_allowed".into());
                            }
                            wire::write(&mut send, &json!({"ok":true})).await?;
                            return Self::copy_stream(socket, send, recv).await;
                        }
                        #[cfg(not(unix))]
                        return Err("remote_host_unavailable".into());
                    }
                    let tcp = timeout(
                        Duration::from_secs(5),
                        TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, 3389)),
                    )
                    .await??;
                    wire::write(&mut send, &json!({"ok":true})).await?;
                    Self::remote_copy(tcp, send, recv).await
                };
                if *stop.borrow() {
                    return Err("remote_not_allowed".into());
                }
                return tokio::select! {biased;_=stop.changed()=>Ok(()),v=self.session_expiry(id,&peer),if session.engine==Engine::Desktop=>v,v=operation=>v};
            }
            _ => json!({"ok":false,"error":"peer_version_old"}),
        };
        drop(r);
        if matches!(kind, "remote_request" | "remote_cancel") {
            self.desktop_wake.notify_one();
        }
        wire::write(&mut send, &reply).await?;
        send.finish()?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "remote_desktop_tests.rs"]
#[allow(clippy::unwrap_used)]
mod desktop_tests;

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[tokio::test]
    async fn tcp_eof_preserves_reply_after_remote_half_close() -> Result<()> {
        // Local stream test: don't rely on OS-dependent interface discovery or a LAN route back to this host.
        let server = Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")?
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        let client = Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")?
            .bind()
            .await?;
        let result = timeout(Duration::from_secs(15), async {
            let (sc, cc) = tokio::try_join!(
                async {
                    Ok::<_, Box<dyn Error + Send + Sync>>(
                        server.accept().await.ok_or("missing_incoming")?.await?,
                    )
                },
                async {
                    Ok::<_, Box<dyn Error + Send + Sync>>(
                        client.connect(server.addr(), ALPN).await?,
                    )
                }
            )?;
            let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
            let mut app = TcpStream::connect(listener.local_addr()?).await?;
            let (socket, _) = listener.accept().await?;
            let (mut send, recv) = cc.open_bi().await?;
            send.write_all(b"open").await?;
            let forward = tokio::spawn(Core::remote_copy(socket, send, recv));
            let responder = tokio::spawn(async move {
                let (mut send, mut recv) = sc.accept_bi().await?;
                let mut header = [0; 4];
                recv.read_exact(&mut header).await?;
                send.write_all(b"server-first").await?;
                send.finish()?;
                let reply = recv.read_to_end(1024).await?;
                assert_eq!(reply, b"client-reply");
                Ok::<_, Box<dyn Error + Send + Sync>>(())
            });
            let mut data = vec![];
            app.read_to_end(&mut data).await?;
            assert_eq!(data, b"server-first");
            app.write_all(b"client-reply").await?;
            app.shutdown().await?;
            responder.await??;
            forward.await??;
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        })
        .await?;
        client.close().await;
        server.close().await;
        result
    }
    fn session(peer: &str, state: &str, deadline: u64) -> Session {
        let (cancel, _) = watch::channel(false);
        Session {
            engine: Engine::Rdp,
            desktop_claimed: false,
            peer: peer.into(),
            state: state.into(),
            deadline,
            cancel,
            streams: Arc::new(Semaphore::new(2)),
        }
    }
    #[test]
    fn authorization_is_per_peer_per_session_and_revocable() {
        let mut r = Remote::default();
        r.sessions
            .insert("s".into(), session("paired", "waiting", now() + 45));
        assert!(r.permitted("s", "paired").is_err());
        r.sessions.get_mut("s").unwrap().state = "approved".into();
        let active = r.permitted("s", "paired").unwrap();
        assert!(r.permitted("s", "other").is_err());
        assert!(r.permitted("other", "paired").is_err());
        r.stop_peer("paired");
        assert!(*active.cancel.borrow());
        assert!(r.permitted("s", "paired").is_err());
    }
    #[test]
    fn expiration_cancels_existing_streams() {
        let mut r = Remote::default();
        let s = session("p", "approved", now() - 1);
        let cancel = s.cancel.clone();
        r.sessions.insert("s".into(), s);
        assert!(r.permitted("s", "p").is_err());
        r.prune();
        assert!(*cancel.borrow());
        assert!(r.sessions.is_empty());
    }
}
