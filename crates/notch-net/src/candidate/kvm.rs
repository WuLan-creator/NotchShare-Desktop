use super::{
    desktop_layout::{Board, InputStatus},
    *,
};
use iroh::{
    endpoint::transports::{Addr, PathSelection, PathSelectionContext, PathSelector},
    TransportAddr,
};
use std::{collections::VecDeque, net::IpAddr, time::Instant};

const ACK_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Default)]
pub struct Kvm {
    enabled: bool,
    peer: String,
    targets: Vec<String>,
    board: Option<Board>,
    pub(super) feedback: BTreeMap<String, InputStatus>,
    // Invalidate a pending begin on local takeover, reconfiguration or revocation.
    generation: u64,
    issuing: Option<Instant>,
    role: String,
    width: u32,
    height: u32,
    session: String,
    seq: u64,
    last: Option<Instant>,
    pending: VecDeque<Value>,
    motion: Option<Value>,
    motion_seq: u64,
    position: Option<Value>,
    datagrams: u64,
    connection: Option<usize>,
    scale: f64,
    ready: bool,
    offer: Option<Offer>,
    sending: bool,
    clock: u64,
    claim: (u64, String),
    side: String,
    layout: (u64, String),
}
struct Offer {
    id: String,
    peer: String,
    side: String,
    decision: Option<bool>,
    notify: Arc<Notify>,
}
impl Kvm {
    pub(super) fn observe(&mut self, id: &str, info: Option<InputStatus>) {
        if let Some(input) = info {
            self.feedback.insert(id.to_owned(), input);
        } else {
            self.feedback.remove(id);
        }
    }
    fn allowed(&self, id: &str) -> bool {
        self.enabled && self.targets.iter().any(|p| p == id)
    }
    pub(super) fn input_status(&self, id: &str) -> InputStatus {
        InputStatus::published(self.role == "duplex" && self.allowed(id), &self.board)
    }
    fn select(&mut self, id: &str) -> Result<()> {
        if !self.allowed(id) {
            return Err("kvm_paused".into());
        }
        if self.peer != id {
            if !self.session.is_empty() {
                return Err("kvm_busy".into());
            }
            self.claim = Default::default();
            self.issuing = None;
            self.peer = id.to_owned();
        }
        Ok(())
    }
    pub(super) fn forget_peer(&mut self, id: &str) {
        self.feedback.remove(id);
        self.targets.retain(|p| p != id);
        self.board = None;
        if self.offer.as_ref().is_some_and(|o| o.peer == id) {
            if let Some(o) = self.offer.take() {
                o.notify.notify_one();
            }
        }
        if self.peer == id {
            self.end();
            self.enabled = !self.targets.is_empty();
            self.peer = self.targets.first().cloned().unwrap_or_default();
            self.claim = Default::default();
        }
    }
    fn end(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.issuing = None;
        self.session.clear();
        self.last = None;
        self.pending.clear();
        self.motion = None;
        self.motion_seq = 0;
        self.position = None;
        self.connection = None;
        self.sending = false;
    }
    fn expire(&mut self) {
        if self
            .last
            .is_some_and(|v| v.elapsed() > Duration::from_millis(600))
        {
            self.end();
        }
    }
}
fn local_ip(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.is_private(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

pub(super) fn lan(conn: &Connection) -> bool {
    conn.paths().iter().any(|path| {
        path.is_selected()
            && matches!(path.remote_addr(), TransportAddr::Ip(addr) if local_ip(addr.ip()))
    })
}

// Keep iroh's direct-before-relay, IPv6 bias and switching margin. Prefer a
// private path without changing transport on an isolated RTT threshold crossing.
#[derive(Debug)]
pub(super) struct LanPathSelector;

impl PathSelector for LanPathSelector {
    fn select(&self, context: &PathSelectionContext<'_>) -> PathSelection {
        let mut best = None;
        let mut current = None;
        for path in context.paths() {
            let Some(stats) = path.stats() else { continue };
            let key = match path.network_path().remote() {
                Addr::Ip(addr) => {
                    let ip = addr.ip().to_canonical();
                    let tier = u8::from(!local_ip(ip));
                    let bias = if ip.is_ipv6() { 3_000 } else { 0 };
                    (tier, stats.rtt.as_micros() as i128 - bias)
                }
                _ => (2, stats.rtt.as_micros() as i128),
            };
            if context.current() == Some(path.network_path()) {
                current = Some(current.map_or(key, |previous| key.min(previous)));
            }
            if best.as_ref().is_none_or(|(_, previous)| key < *previous) {
                best = Some((path, key));
            }
        }
        let mut selection = PathSelection::none();
        if let Some((path, (tier, rtt))) = best {
            if current.is_none_or(|(old_tier, old_rtt)| {
                tier < old_tier || (tier == old_tier && rtt + 5_000 <= old_rtt)
            }) {
                selection.set(&path);
            }
        }
        selection
    }
}

fn validate(events: &Value) -> Result<Vec<Value>> {
    let events = events
        .as_array()
        .filter(|v| v.len() <= 64)
        .ok_or("kvm_limit")?;
    for e in events {
        let valid = match e["type"].as_str() {
            Some("move") => ["x", "y"]
                .iter()
                .all(|key| e[key].as_u64().is_some_and(|v| v <= 65535)),
            Some("key") => {
                e["code"].as_u64().is_some_and(|v| (1..=0x17f).contains(&v))
                    && e["down"].is_boolean()
                    && (e["numlock"].is_null() || e["numlock"].is_boolean())
            }
            Some("button") => {
                e["code"].as_u64().is_some_and(|v| (1..=3).contains(&v)) && e["down"].is_boolean()
            }
            Some("wheel") => {
                e["value"].as_i64().is_some_and(|v| (-8..=8).contains(&v))
                    && (e["axis"].is_null()
                        || matches!(e["axis"].as_str(), Some("vertical" | "horizontal")))
            }
            _ => false,
        };
        if !valid {
            return Err("kvm_limit".into());
        }
    }
    Ok(events.clone())
}
impl Core {
    async fn kvm_connection(
        self: &Arc<Self>,
        peer: &str,
        bound: Option<usize>,
    ) -> Result<Connection> {
        {
            let model = self.model.lock().await;
            if !model.saved.peers.contains_key(peer) {
                return Err("not_authorized".into());
            }
            if let Some(conn) = model.connections.iter().rev().find(|conn| {
                conn.close_reason().is_none()
                    && conn.remote_id().to_string() == peer
                    && bound.map_or_else(|| lan(conn), |id| conn.stable_id() == id)
            }) {
                return Ok(conn.clone());
            }
        }
        if bound.is_some() {
            return Err("kvm_session".into());
        }
        self.connect(peer).await
    }

    pub(super) async fn kvm_rpc(self: &Arc<Self>, msg: Value) -> Result<Value> {
        match msg["action"].as_str().ok_or("unknown_action")? {
            "kvm_lan" => {
                let peer = msg["peer"].as_str().ok_or("peer_missing")?;
                let conn = self.kvm_connection(peer, None).await?;
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                let reply = timeout(ACK_TIMEOUT, async {
                    let (mut send, mut recv) = conn.open_bi().await?;
                    wire::write(&mut send, &json!({"kind":"ping","version":1})).await?;
                    send.finish()?;
                    wire::read(&mut recv).await
                })
                .await
                .map_err(|_| "kvm_timeout")??;
                if reply["ok"] != true {
                    return Err("kvm_connection_failed".into());
                }
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                Ok(json!({"allowed":true}))
            }
            "kvm_ready" => {
                self.kvm.lock().await.ready = msg["enabled"] == true;
                Ok(json!({"ok":true}))
            }
            "kvm_offer_poll" => {
                let k = self.kvm.lock().await;
                Ok(
                    json!({"enabled":k.enabled,"offer":k.offer.as_ref().filter(|o|o.decision.is_none()).map(|o|json!({"id":o.id,"peer":o.peer,"side":o.side}))}),
                )
            }
            "kvm_local" => {
                let (peer, session, connection) = {
                    let mut k = self.kvm.lock().await;
                    let result = (k.peer.clone(), k.session.clone(), k.connection);
                    k.end();
                    result
                };
                if !peer.is_empty() && !session.is_empty() {
                    let conn = self.kvm_connection(&peer, connection).await?;
                    if !lan(&conn) {
                        return Err("kvm_lan_required".into());
                    }
                    let (mut send, mut recv) = conn.open_bi().await?;
                    wire::write(
                        &mut send,
                        &json!({"kind":"kvm","op":"kvm_release","session":session}),
                    )
                    .await?;
                    send.finish()?;
                    let response = timeout(ACK_TIMEOUT, wire::read(&mut recv))
                        .await
                        .map_err(|_| "kvm_timeout")??;
                    if response["ok"] != true {
                        return Err("kvm_session".into());
                    }
                }
                Ok(json!({"ok":true}))
            }
            "kvm_layout" => {
                let side = msg["side"]
                    .as_str()
                    .filter(|v| matches!(*v, "left" | "right"))
                    .ok_or("invalid_request")?;
                let stamp = (
                    msg["clock"].as_u64().ok_or("invalid_request")?,
                    msg["origin"].as_str().ok_or("invalid_request")?.to_string(),
                );
                let mut k = self.kvm.lock().await;
                if stamp >= k.layout {
                    if k.side != side {
                        k.end();
                    }
                    k.side = side.into();
                    k.layout = stamp;
                }
                Ok(json!({"side":k.side,"clock":k.layout.0,"origin":k.layout.1}))
            }
            "kvm_sync" => {
                let (peer, side, stamp) = {
                    let k = self.kvm.lock().await;
                    (k.peer.clone(), k.side.clone(), k.layout.clone())
                };
                let conn = self.kvm_connection(&peer, None).await?;
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                let (mut send, mut recv) = conn.open_bi().await?;
                wire::write(&mut send,&json!({"kind":"kvm","op":"kvm_sync","side":side,"clock":stamp.0,"origin":stamp.1})).await?;
                send.finish()?;
                let r = timeout(Duration::from_millis(800), wire::read(&mut recv))
                    .await
                    .map_err(|_| "kvm_timeout")??;
                if r["ok"] != true {
                    return Err(
                        safe_error(r["error"].as_str().unwrap_or("peer_version_old")).into(),
                    );
                }
                let other = (
                    r["clock"].as_u64().ok_or("kvm_limit")?,
                    r["origin"].as_str().ok_or("kvm_limit")?.to_string(),
                );
                let opposite = match r["side"].as_str() {
                    Some("left") => "right",
                    Some("right") => "left",
                    _ => return Err("kvm_limit".into()),
                };
                let mut k = self.kvm.lock().await;
                if other > k.layout {
                    if k.side != opposite {
                        k.end();
                    }
                    k.side = opposite.into();
                    k.layout = other;
                }
                Ok(json!({"side":k.side,"clock":k.layout.0,"origin":k.layout.1}))
            }
            "kvm_offer_resolve" => {
                let mut k = self.kvm.lock().await;
                let accepted = msg["accept"] == true && k.enabled && k.role == "receive";
                let o = k
                    .offer
                    .as_mut()
                    .filter(|o| msg["id"] == o.id)
                    .ok_or("kvm_session")?;
                o.decision = Some(accepted);
                o.notify.notify_one();
                Ok(json!({"ok":true}))
            }
            "kvm_request" | "kvm_stop_peer" => {
                let peer = msg["peer"].as_str().ok_or("peer_missing")?;
                let conn = self.kvm_connection(peer, None).await?;
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                let (mut send, mut recv) = conn.open_bi().await?;
                wire::write(
                    &mut send,
                    &json!({"kind":"kvm","op":msg["action"],"side":msg["side"]}),
                )
                .await?;
                send.finish()?;
                let r = timeout(Duration::from_secs(8), wire::read(&mut recv))
                    .await
                    .map_err(|_| "kvm_timeout")??;
                if r["ok"] != true {
                    return Err(
                        safe_error(r["error"].as_str().unwrap_or("peer_version_old")).into(),
                    );
                }
                Ok(r)
            }
            "kvm_motion" => {
                let position = msg["position"].clone();
                validate(&json!([position.clone()]))?;
                if position["type"] != "move" {
                    return Err("kvm_limit".into());
                }
                let (peer, session, connection) = {
                    let k = self.kvm.lock().await;
                    if !k.enabled
                        || !(k.role == "send" || (k.role == "duplex" && k.sending))
                        || k.session.is_empty()
                    {
                        return Err("kvm_paused".into());
                    }
                    (k.peer.clone(), k.session.clone(), k.connection)
                };
                let conn = self.kvm_connection(&peer, connection).await?;
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                let mut k = self.kvm.lock().await;
                if !k.enabled
                    || k.session != session
                    || k.peer != peer
                    || k.connection != Some(conn.stable_id())
                    || (msg["session"].is_string() && msg["session"] != session)
                {
                    return Err("kvm_paused".into());
                }
                let seq = position["source_seq"].as_u64().ok_or("kvm_limit")?;
                if seq > k.motion_seq {
                    k.motion_seq = seq;
                    k.position = Some(position.clone());
                    conn.send_datagram(serde_json::to_vec(&json!({"kind":"kvm_move","session":session,"seq":seq,"position":position}))?.into())?;
                }
                Ok(json!({"ok":true}))
            }
            "kvm_config" | "kvm_routes" => {
                let routes = msg["action"] == "kvm_routes";
                let enabled = routes || msg["enabled"].as_bool().ok_or("invalid_request")?;
                let peer = msg["peer"].as_str().unwrap_or("");
                let role = msg["role"].as_str().unwrap_or("");
                let targets = if !enabled {
                    Vec::new()
                } else if msg["peers"].is_null() {
                    vec![peer.to_owned()]
                } else {
                    serde_json::from_value::<Vec<String>>(msg["peers"].clone())
                        .map_err(|_| "invalid_request")?
                };
                let model = self.model.lock().await;
                if enabled
                    && (!(1..=8).contains(&targets.len())
                        || !targets.iter().any(|p| p == peer)
                        || !targets.iter().all(|p| model.saved.peers.contains_key(p))
                        || !matches!(role, "send" | "receive" | "duplex")
                        || (role != "duplex" && targets.len() != 1))
                {
                    return Err("not_authorized".into());
                }
                let board = if enabled && !msg["board"].is_null() {
                    Some(Board::parse(&msg["board"])?)
                } else {
                    None
                };
                let mut k = self.kvm.lock().await;
                if routes {
                    if role != "duplex" || !k.enabled || k.role != role {
                        return Err("kvm_paused".into());
                    }
                    if !targets.contains(&k.peer) {
                        k.end();
                        k.peer = peer.into();
                        k.claim = Default::default();
                    }
                    k.targets = targets;
                    k.board = board;
                    return Ok(json!({"enabled":true}));
                }
                k.end();
                k.targets = targets;
                k.board = board;
                k.claim = Default::default();
                k.enabled = enabled;
                k.peer = peer.into();
                k.role = role.into();
                if matches!(msg["side"].as_str(), Some("left" | "right")) {
                    k.side = msg["side"].as_str().unwrap_or("right").into();
                }
                k.width = msg["width"].as_u64().unwrap_or(1).clamp(1, 32768) as u32;
                k.height = msg["height"].as_u64().unwrap_or(1).clamp(1, 32768) as u32;
                k.scale = msg["scale"]
                    .as_f64()
                    .filter(|v| v.is_finite())
                    .unwrap_or(1.0)
                    .clamp(0.5, 4.0);
                Ok(json!({"enabled":enabled}))
            }
            "kvm_poll" => {
                let mut k = self.kvm.lock().await;
                k.expire();
                let mut events = Vec::new();
                for event in k.pending.drain(..) {
                    if event["at"].is_object() {
                        events.push(event["at"].clone());
                    }
                    events.push(event);
                }
                if let Some(motion) = k.motion.take() {
                    events.push(motion);
                }
                Ok(
                    json!({"enabled":k.enabled,"active":!k.session.is_empty(),"sending":k.sending,"peer":k.peer,"session":k.session,"events":events,"datagrams":k.datagrams,"side":k.side,"clock":k.layout.0,"origin":k.layout.1}),
                )
            }
            "kvm_begin" | "kvm_frame" | "kvm_end" => {
                let _permit = self.kvm_send.try_acquire().map_err(|_| "kvm_busy")?;
                let op = msg["action"].as_str().ok_or("unknown_action")?;
                let (peer, session, connection, generation) = {
                    let mut k = self.kvm.lock().await;
                    k.expire();
                    if !k.enabled || !matches!(k.role.as_str(), "send" | "duplex") {
                        return Err("kvm_paused".into());
                    }
                    if op == "kvm_begin" {
                        if !k.session.is_empty() {
                            return Err("kvm_busy".into());
                        }
                        if let Some(id) = msg["peer"].as_str() {
                            k.select(id)?;
                        }
                    } else if !k.sending || k.session.is_empty() {
                        return Err("kvm_session".into());
                    }
                    (
                        k.peer.clone(),
                        k.session.clone(),
                        k.connection,
                        k.generation,
                    )
                };
                let bound = if op == "kvm_begin" { None } else { connection };
                let conn = self.kvm_connection(&peer, bound).await?;
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                if op != "kvm_begin" && msg["session"].is_string() && msg["session"] != session {
                    return Err("kvm_session".into());
                }
                let claim = if op == "kvm_begin" {
                    let mut k = self.kvm.lock().await;
                    if !k.enabled || k.peer != peer || !matches!(k.role.as_str(), "send" | "duplex")
                    {
                        return Err("kvm_paused".into());
                    }
                    if k.session != session || k.generation != generation {
                        return Err("kvm_superseded".into());
                    }
                    k.clock = k.clock.checked_add(1).ok_or("kvm_limit")?;
                    k.end();
                    k.claim = (k.clock, self.ep.id().to_string());
                    k.issuing = Some(Instant::now());
                    Some(k.claim.clone())
                } else {
                    None
                };
                if op == "kvm_begin" {
                    let (mut probe, mut response) = conn.open_bi().await?;
                    wire::write(&mut probe, &json!({"kind":"ping","addr":self.ep.addr()})).await?;
                    probe.finish()?;
                    let capabilities =
                        timeout(Duration::from_millis(500), wire::read(&mut response))
                            .await
                            .map_err(|_| "kvm_timeout")??;
                    if !capabilities["capabilities"]
                        .as_array()
                        .is_some_and(|v| v.iter().any(|c| c == "kvm-native-v1"))
                    {
                        return Err("peer_version_old".into());
                    }
                    if !lan(&conn) {
                        return Err("kvm_lan_required".into());
                    }
                }
                let mut reliable = Vec::new();
                if op == "kvm_frame" {
                    let events = validate(&msg["events"])?;
                    let mut k = self.kvm.lock().await;
                    if k.generation != generation
                        || !k.sending
                        || k.session != session
                        || k.peer != peer
                    {
                        return Err("kvm_session".into());
                    }
                    let mut at = k.position.clone();
                    for mut event in events {
                        if event["type"] == "move" {
                            let seq = event["source_seq"].as_u64().unwrap_or(k.motion_seq + 1);
                            at = Some(event.clone());
                            if seq > k.motion_seq {
                                k.motion_seq = seq;
                                k.position = Some(event);
                            }
                        } else {
                            if let Some(at) = &at {
                                event["at"] = at.clone();
                                event["at_seq"] = at["source_seq"]
                                    .as_u64()
                                    .map_or(json!(k.motion_seq), |v| json!(v));
                            }
                            reliable.push(event);
                        }
                    }
                    // Re-send only the latest absolute position on each heartbeat.
                    // Lost/out-of-order datagrams never accumulate relative movement.
                    if let Some(position) = k.position.clone() {
                        let bytes = serde_json::to_vec(
                            &json!({"kind":"kvm_move","session":session,"seq":k.motion_seq,"position":position}),
                        )?;
                        conn.send_datagram(bytes.into())?;
                    }
                }
                let (mut send, mut recv) = conn.open_bi().await?;
                wire::write(&mut send,&json!({"kind":"kvm","op":op,"session":session,"seq":msg["seq"],"events":reliable,"claim":claim})).await?;
                send.finish()?;
                // Reliable input acknowledgements and the receiver lease tolerate
                // jitter while still releasing capture when delivery stalls.
                let answer = timeout(ACK_TIMEOUT, wire::read(&mut recv))
                    .await
                    .map_err(|_| "kvm_timeout")??;
                if answer["ok"] != true {
                    return Err(safe_error(answer["error"].as_str().unwrap_or("kvm_paused")).into());
                }
                if !lan(&conn) {
                    return Err("kvm_lan_required".into());
                }
                let mut k = self.kvm.lock().await;
                if op != "kvm_begin" && k.session != session {
                    return Err("kvm_session".into());
                }
                if !k.enabled || k.peer != peer || !matches!(k.role.as_str(), "send" | "duplex") {
                    return Err("kvm_paused".into());
                }
                if op == "kvm_begin" {
                    if claim.as_ref() != Some(&k.claim)
                        || k.generation != generation.wrapping_add(1)
                    {
                        return Err("kvm_superseded".into());
                    }
                    k.end();
                    k.session = answer["session"].as_str().ok_or("kvm_session")?.into();
                    k.connection = Some(conn.stable_id());
                    k.sending = true;
                }
                if op == "kvm_end" {
                    k.end();
                }
                Ok(answer)
            }
            _ => Err("unknown_action".into()),
        }
    }
    pub(super) async fn receive_kvm_motion(&self, conn: &Connection, data: &[u8]) {
        if data.len() > 512 || !lan(conn) {
            return;
        }
        let Ok(msg) = serde_json::from_slice::<Value>(data) else {
            return;
        };
        if msg["kind"] != "kvm_move" {
            return;
        }
        let Some(seq) = msg["seq"].as_u64() else {
            return;
        };
        let position = msg["position"].clone();
        if position["type"] != "move" || validate(&json!([position.clone()])).is_err() {
            return;
        }
        let mut k = self.kvm.lock().await;
        k.expire();
        if !k.enabled
            || !(k.role == "receive" || (k.role == "duplex" && !k.sending))
            || k.peer != conn.remote_id().to_string()
            || k.session.is_empty()
            || msg["session"] != k.session
            || k.connection != Some(conn.stable_id())
            || seq <= k.motion_seq
        {
            return;
        }
        k.motion_seq = seq;
        k.motion = Some(position);
        k.datagrams = k.datagrams.saturating_add(1);
    }
    pub(super) async fn kvm_disconnected(&self, conn: &Connection) {
        let mut k = self.kvm.lock().await;
        if k.connection == Some(conn.stable_id()) {
            k.end();
        }
    }
    pub(super) async fn receive_kvm(
        &self,
        conn: &Connection,
        mut send: iroh::endpoint::SendStream,
        msg: Value,
    ) -> Result<()> {
        let result: Result<Value> = async {
            if !lan(conn) {
                return Err("kvm_lan_required".into());
            }
            if msg["op"]=="kvm_release" {
                let mut k=self.kvm.lock().await;if k.peer==conn.remote_id().to_string() && k.connection==Some(conn.stable_id()) && msg["session"]==k.session{k.end();self.desktop_wake.notify_one();}
                return Ok(json!({"ok":true}));
            }
            if msg["op"]=="kvm_sync" {
                let side=match msg["side"].as_str(){Some("left")=>"right",Some("right")=>"left",_=>return Err("kvm_limit".into())};
                let other=(msg["clock"].as_u64().ok_or("kvm_limit")?,msg["origin"].as_str().ok_or("kvm_limit")?.to_string());
                if other.1.len()>64{return Err("kvm_limit".into());}
                let mut k=self.kvm.lock().await;if !k.enabled||k.peer!=conn.remote_id().to_string()||k.role!="duplex"{return Err("kvm_paused".into());}
                if other>k.layout {if k.side!=side{k.end();}k.side=side.into();k.layout=other;}
                return Ok(json!({"ok":true,"side":k.side,"clock":k.layout.0,"origin":k.layout.1}));
            }
            if msg["op"]=="kvm_stop_peer" {
                let mut k=self.kvm.lock().await;if k.peer==conn.remote_id().to_string(){k.end();if k.role!="duplex"{k.enabled=false;}self.desktop_wake.notify_one();}
                return Ok(json!({"ok":true}));
            }
            if msg["op"]=="kvm_request" {
                let side=match msg["side"].as_str(){Some("left")=>"right",Some("right")=>"left",_=>return Err("kvm_limit".into())};
                let id=random_id();let notify=Arc::new(Notify::new());
                {let mut k=self.kvm.lock().await;if !k.ready||k.offer.is_some(){return Err("kvm_busy".into());}k.offer=Some(Offer{id:id.clone(),peer:conn.remote_id().to_string(),side:side.into(),decision:None,notify:notify.clone()});}
                self.desktop_wake.notify_one();
                let done=timeout(Duration::from_secs(6),notify.notified()).await.is_ok();
                let mut k=self.kvm.lock().await;
                let accepted=k.offer.as_ref().is_some_and(|o|o.id==id&&o.decision==Some(true));k.offer=None;
                return if done&&accepted {Ok(json!({"ok":true}))}else{Err("kvm_paused".into())};
            }
            let mut k = self.kvm.lock().await;
            k.expire();
            let id=conn.remote_id().to_string();
            if !k.allowed(&id) || !matches!(k.role.as_str(),"receive"|"duplex") {
                return Err("kvm_paused".into());
            }
            if msg["op"]=="kvm_begin"{
                k.select(&id)?;
            } else if k.peer!=id || k.sending || k.connection!=Some(conn.stable_id()) {
                return Err("kvm_session".into());
            }
            match msg["op"].as_str() {
                Some("kvm_begin") => {
                    if k.role=="duplex" {
                        let claim:(u64,String)=serde_json::from_value(msg["claim"].clone()).map_err(|_|"peer_version_old")?;
                        if claim.1!=conn.remote_id().to_string(){return Err("kvm_limit".into());}
                        k.clock=k.clock.max(claim.0);
                        if !k.session.is_empty() && (!k.sending || claim<=k.claim){return Err("kvm_superseded".into());}
                        if k.issuing.is_some_and(|start|start.elapsed()<Duration::from_secs(2)) && claim<k.claim {return Err("kvm_superseded".into());}
                        k.claim=claim;
                    }
                    k.end();
                    k.session = random_id();
                    self.desktop_wake.notify_one();
                    k.seq = 0;
                    k.last = Some(Instant::now());
                    k.connection = Some(conn.stable_id());
                    Ok(json!({"ok":true,"session":k.session,"width":k.width,"height":k.height,"scale":k.scale}))
                }
                Some("kvm_frame") => {
                    if k.session.is_empty()
                        || msg["session"] != k.session
                        || k.connection != Some(conn.stable_id())
                        || msg["seq"].as_u64() != k.seq.checked_add(1)
                    {
                        return Err("kvm_session".into());
                    }
                    let events = validate(&msg["events"])?;
                    for event in &events {
                        if event["type"] == "move"
                            || (!event["at"].is_null()
                                && (event["at"]["type"] != "move"
                                    || validate(&json!([event["at"].clone()])).is_err()))
                        {
                            k.end();
                            return Err("kvm_limit".into());
                        }
                        if !event["at"].is_null() {
                            let seq = event["at_seq"].as_u64().ok_or("kvm_limit")?;
                            if seq >= k.motion_seq {
                                k.motion_seq = seq;
                                k.motion = None;
                            }
                        }
                    }
                    if k.pending.len() + events.len() > 256 {
                        k.end();
                        return Err("kvm_limit".into());
                    }
                    k.seq += 1;
                    k.last = Some(Instant::now());
                    k.pending.extend(events);
                    Ok(json!({"ok":true}))
                }
                Some("kvm_end") if msg["session"] == k.session => {
                    k.end();
                    Ok(json!({"ok":true}))
                }
                _ => Err("kvm_session".into()),
            }
        }
        .await;
        let reply = match result {
            Ok(v) => v,
            Err(e) => json!({"ok":false,"error":safe_error(&e.to_string())}),
        };
        wire::write(&mut send, &reply).await?;
        send.finish()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_is_local_and_never_steals_another_session() -> Result<()> {
        let mut k = Kvm {
            enabled: true,
            targets: vec!["b".into(), "c".into()],
            ..Default::default()
        };
        k.select("b")?;
        k.session = "one".into();
        assert!(k.select("c").is_err());
        assert_eq!(k.peer, "b");
        k.end();
        k.select("c")?;
        assert!(k.select("not-paired").is_err());
        k.forget_peer("c");
        assert!(k.allowed("b"));
        assert!(!k.allowed("c"));
        assert_eq!(k.peer, "b");
        Ok(())
    }
    #[test]
    fn arbitration_loss_is_preserved_at_the_ipc_boundary() {
        assert_eq!(safe_error("kvm_superseded"), "kvm_superseded");
        assert_eq!(safe_error("unlisted"), "connection_or_io_failed");
    }

    #[test]
    fn mapped_private_addresses_use_the_same_lan_rule_as_ipv4() -> Result<()> {
        for address in ["10.20.30.40", "::ffff:10.20.30.40", "fd00::1", "fe80::1"] {
            assert!(local_ip(address.parse()?));
        }
        for address in [
            "127.0.0.1",
            "::ffff:127.0.0.1",
            "2.0.0.1",
            "::1",
            "2001:db8::1",
        ] {
            assert!(!local_ip(address.parse()?));
        }
        Ok(())
    }
    #[test]
    fn input_limits_and_stale_lease() {
        assert!(validate(
            &json!([{"type":"move","x":65535,"y":0},{"type":"key","code":0x11d,"down":false},{"type":"key","code":0x52,"down":true,"numlock":true}])
        )
        .is_ok());
        for v in [
            json!([{"type":"move","x":65536,"y":0}]),
            json!([{"type":"key","code":0,"down":true}]),
            json!([{"type":"key","code":0x52,"down":true,"numlock":"on"}]),
            json!([{"type":"wheel","value":99}]),
            json!([{"type":"text","body":"never"}]),
        ] {
            assert!(validate(&v).is_err());
        }
        let mut k = Kvm {
            session: "old".into(),
            last: Some(Instant::now() - Duration::from_secs(2)),
            ..Default::default()
        };
        k.pending
            .push_back(json!({"type":"key","code":1,"down":true}));
        k.expire();
        assert!(k.session.is_empty());
        assert!(k.pending.is_empty());
    }
}
