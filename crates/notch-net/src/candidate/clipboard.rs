use super::*;
use std::collections::VecDeque;

const MAX: usize = 20 * 1024 * 1024;
const CHUNK: usize = 128 * 1024;
pub(super) const MAX_PEERS: usize = 2;
const QUEUE_ITEMS: usize = 32;
const QUEUE_BYTES: usize = 24 * 1024 * 1024;
const BRIDGE_TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Clipboard {
    peers: Vec<String>,
    history: bool,
    bridge: bool,
    forwarding: Option<tokio::task::JoinHandle<()>>,
    epoch: u64,
    clock: u64,
    stamp: (u64, String),
    upload: Option<Upload>,
    pending: VecDeque<Queued>,
    seen: VecDeque<(String, String)>,
}
struct Upload {
    id: String,
    mime: String,
    source_time: u64,
    size: usize,
    bytes: Vec<u8>,
}
struct Item {
    id: String,
    mime: String,
    origin: String,
    clock: u64,
    source_time: u64,
    forwarded: bool,
    bytes: Vec<u8>,
}
impl Item {
    fn header(&self) -> Value {
        json!({"kind":"clipboard","version":1,"id":self.id,"origin":self.origin,
            "clock":self.clock,"sourceTime":self.source_time,"forwarded":self.forwarded,
            "mime":self.mime,"size":self.bytes.len(),"hash":blake3::hash(&self.bytes).to_hex().to_string()})
    }
}
struct Queued {
    // IPC reads and ACKs use a fresh local handle, never a sender-supplied ID.
    handle: String,
    received: std::time::Instant,
    apply: bool,
    item: Item,
}

fn millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

fn source_time(msg: &Value, fallback: u64) -> Result<u64> {
    let time = match msg.get("sourceTime") {
        None => fallback,
        Some(value) => value.as_u64().ok_or("clipboard_clock_limit")?,
    };
    if !(1..=8_640_000_000_000_000).contains(&time) {
        return Err("clipboard_clock_limit".into());
    }
    Ok(time)
}

fn targets(msg: &Value, paired: impl Fn(&str) -> bool) -> Result<Vec<String>> {
    let primary = msg["peer"].as_str().ok_or("not_authorized")?;
    let requested = match msg.get("peers") {
        None => std::slice::from_ref(&msg["peer"]),
        Some(value) => value.as_array().ok_or("not_authorized")?.as_slice(),
    };
    if requested.is_empty() || requested.len() > MAX_PEERS {
        return Err("clipboard_limit".into());
    }
    let mut peers = Vec::new();
    for value in requested {
        let id = value.as_str().ok_or("not_authorized")?;
        if !paired(id) || peers.iter().any(|p| p == id) {
            return Err("not_authorized".into());
        }
        peers.push(id.to_owned());
    }
    if !peers.iter().any(|p| p == primary) {
        return Err("not_authorized".into());
    }
    Ok(peers)
}

impl Clipboard {
    fn select(&mut self, peers: Vec<String>, history: bool, bridge: bool) {
        if self.peers == peers
            && self.history == history
            && self.bridge == bridge
            && !peers.is_empty()
        {
            return;
        }
        self.cancel_forward();
        if peers.is_empty() || !self.peers.iter().any(|p| peers.contains(p)) {
            self.stamp = (0, String::new());
        }
        self.peers = peers;
        self.history = history;
        self.bridge = bridge;
        self.epoch = self.epoch.wrapping_add(1);
        self.pending.clear();
        self.seen.clear();
        self.upload = None;
    }

    fn allows(&self, peer: &str, epoch: u64) -> bool {
        self.epoch == epoch && self.peers.iter().any(|p| p == peer)
    }

    fn may_send(&self, peer: &str, epoch: u64, item: &Item) -> bool {
        self.allows(peer, epoch)
            && (!item.forwarded
                || (self.bridge
                    && self.stamp.0 == item.clock
                    && self.stamp.1 != peer
                    && self.peers.contains(&self.stamp.1)))
    }

    fn cancel_forward(&mut self) {
        if let Some(previous) = self.forwarding.take() {
            previous.abort();
        }
    }

    pub(super) fn forget_peer(&mut self, id: &str) {
        if !self.peers.iter().any(|p| p == id) {
            return;
        }
        self.peers.retain(|p| p != id);
        if self.peers.is_empty() {
            self.select(Vec::new(), false, false);
            return;
        }
        self.cancel_forward();
        self.bridge = false;
        self.pending.retain(|q| q.item.origin != id);
        self.seen.retain(|(peer, _)| peer != id);
        if self.stamp.1 == id {
            self.stamp = (0, String::new());
        }
        self.epoch = self.epoch.wrapping_add(1);
        self.upload = None;
    }

    fn advance(&mut self, clock: u64, origin: String) {
        self.cancel_forward();
        self.stamp = (clock, origin);
        if self.history {
            for queued in &mut self.pending {
                queued.apply = false;
            }
        } else {
            self.pending.clear();
        }
    }

    // Legacy callers see only the latest item. Explicit peers opt into FIFO
    // history, with at most one item eligible for the native clipboard.
    fn enqueue(&mut self, item: Item) -> Option<bool> {
        let key = (item.origin.clone(), item.id.clone());
        if self.seen.contains(&key) {
            return None;
        }
        self.seen.push_back(key);
        if self.seen.len() > 128 {
            self.seen.pop_front();
        }
        self.clock = self.clock.max(item.clock);
        let apply = (item.clock, item.origin.clone()) > self.stamp;
        if apply {
            self.advance(item.clock, item.origin.clone());
        } else if !self.history {
            return None;
        }
        self.pending.push_back(Queued {
            handle: random_id(),
            received: std::time::Instant::now(),
            apply,
            item,
        });
        while self.pending.len() > QUEUE_ITEMS
            || self
                .pending
                .iter()
                .map(|q| q.item.bytes.len())
                .sum::<usize>()
                > QUEUE_BYTES
        {
            // Keep the newest applicable item even if stale data arrived later.
            let old = self.pending.iter().position(|q| !q.apply)?;
            self.pending.remove(old);
        }
        Some(apply)
    }

    fn peek(&self) -> Value {
        let item = self.pending.front().map(|q| {
            let v = &q.item;
            json!({"id":q.handle,"eventId":v.id,"peer":v.origin,"origin":v.origin,
                "mime":v.mime,"size":v.bytes.len(),"clock":v.clock,
                "sourceTime":v.source_time,"forwarded":v.forwarded,"apply":q.apply})
        });
        json!({"item":item,"remaining":self.pending.len().saturating_sub(1)})
    }

    fn ack(&mut self, id: &Value, forward: bool, local: &str) -> Option<(String, Item, Duration)> {
        if id.as_str() != Some(self.pending.front()?.handle.as_str()) {
            return None;
        }
        let q = self.pending.pop_front()?;
        let mut item = q.item;
        if !forward
            || !self.bridge
            || self.peers.len() != 2
            || !q.apply
            || item.forwarded
            || self.stamp.0 != item.clock
            || self.stamp.1 != item.origin
            || !self.peers.contains(&item.origin)
        {
            return None;
        }
        let ttl = BRIDGE_TTL.checked_sub(q.received.elapsed())?;
        let recipient = self.peers.iter().find(|p| **p != item.origin)?.clone();
        // The second hop is authenticated as us. Preserve the original time
        // and logical order, never send the source identity or its event ID.
        item.origin = local.to_owned();
        item.id = random_id();
        item.forwarded = true;
        Some((recipient, item, ttl))
    }

    fn next_clock(&mut self, millis: u64) -> Result<u64> {
        // Never run backwards, including after a local clock adjustment.
        let next = self
            .clock
            .checked_add(1)
            .ok_or("clipboard_clock_limit")?
            .max(millis);
        if next == u64::MAX {
            return Err("clipboard_clock_limit".into());
        }
        self.clock = next;
        Ok(next)
    }
}
fn mime(s: &str) -> Result<String> {
    if !matches!(s, "text/plain" | "image/png") {
        return Err("clipboard_format".into());
    }
    Ok(s.to_owned())
}
impl Core {
    pub(super) async fn clipboard_rpc(self: &Arc<Self>, msg: Value) -> Result<Value> {
        let action = msg["action"].as_str().ok_or("unknown_action")?;
        if action == "clip_config" {
            let enabled = msg["enabled"].as_bool().ok_or("invalid_request")?;
            if !enabled {
                self.clipboard.lock().await.select(Vec::new(), false, false);
                return Ok(json!({"enabled":false,"peers":[],"legacyBridge":false}));
            }
            // Never authorize a provisional peer during a switch or revocation.
            let _edit = self.peer_edits.try_lock().map_err(|_| "clipboard_busy")?;
            let model = self.model.lock().await;
            let peers = targets(&msg, |peer| model.saved.peers.contains_key(peer))?;
            let bridge = msg["legacyBridge"] == true;
            if bridge && peers.len() != 2 {
                return Err("not_authorized".into());
            }
            let mut c = self.clipboard.lock().await;
            c.select(peers, msg.get("peers").is_some(), bridge);
            return Ok(
                json!({"enabled":true,"peers":c.peers,"history":c.history,"legacyBridge":c.bridge}),
            );
        }
        if action == "clip_commit" {
            return self.send_clipboard(&msg).await;
        }
        let mut c = self.clipboard.lock().await;
        if c.peers.is_empty() {
            return Err("clipboard_paused".into());
        }
        match action {
            "clip_begin" => {
                let size = msg["size"].as_u64().ok_or("clipboard_limit")?;
                if size == 0 || size > MAX as u64 {
                    return Err("clipboard_limit".into());
                }
                let id = random_id();
                let source_time = source_time(&msg, millis())?;
                let mime = mime(msg["mime"].as_str().ok_or("clipboard_format")?)?;
                c.upload = Some(Upload {
                    id: id.clone(),
                    mime,
                    source_time,
                    size: size as usize,
                    bytes: Vec::new(),
                });
                Ok(json!({"id":id,"eventId":id,"sourceTime":source_time}))
            }
            "clip_chunk" => {
                let upload = c.upload.as_mut().ok_or("clipboard_missing")?;
                if !msg["data"]
                    .as_array()
                    .is_some_and(|v| (1..=CHUNK).contains(&v.len()))
                {
                    return Err("clipboard_limit".into());
                }
                let bytes: Vec<u8> = serde_json::from_value(msg["data"].clone())?;
                if msg["id"] != upload.id
                    || msg["offset"].as_u64() != Some(upload.bytes.len() as u64)
                    || upload.bytes.len() + bytes.len() > upload.size
                {
                    return Err("clipboard_limit".into());
                }
                upload.bytes.extend_from_slice(&bytes);
                Ok(json!({"offset":upload.bytes.len()}))
            }
            "clip_peek" => Ok(c.peek()),
            "clip_read" => {
                let item = c
                    .pending
                    .front()
                    .filter(|v| msg["id"] == v.handle)
                    .map(|v| &v.item)
                    .ok_or("clipboard_missing")?;
                let offset = msg["offset"].as_u64().ok_or("clipboard_limit")?;
                if offset > item.bytes.len() as u64 {
                    return Err("clipboard_limit".into());
                }
                let offset = offset as usize;
                let end = std::cmp::min(offset + CHUNK, item.bytes.len());
                Ok(json!({"data":&item.bytes[offset..end],"done":end==item.bytes.len()}))
            }
            "clip_ack" => {
                let job = c.ack(
                    &msg["id"],
                    msg["forward"] == true,
                    &self.ep.id().to_string(),
                );
                if let Some((peer, item, ttl)) = job {
                    let epoch = c.epoch;
                    let core = self.clone();
                    c.cancel_forward();
                    c.forwarding = Some(tokio::spawn(async move {
                        let header = item.header();
                        let send = core.deliver_clipboard(&peer, &item, &header, epoch, true);
                        if !matches!(timeout(ttl, send).await, Ok(Ok(_))) {
                            eprintln!("candidate_clipboard_forward_failed");
                        }
                    }));
                    return Ok(json!({"ok":true,"forwardQueued":true}));
                }
                Ok(json!({"ok":true,"forwardQueued":false}))
            }
            _ => Err("unknown_action".into()),
        }
    }

    async fn send_clipboard(self: &Arc<Self>, msg: &Value) -> Result<Value> {
        let _permit = self
            .clipboard_send
            .try_acquire()
            .map_err(|_| "clipboard_busy")?;
        let (item, peers, epoch) = {
            let mut c = self.clipboard.lock().await;
            if c.peers.is_empty() {
                return Err("clipboard_paused".into());
            }
            if !c
                .upload
                .as_ref()
                .is_some_and(|u| msg["id"] == u.id && u.bytes.len() == u.size)
            {
                return Err("clipboard_missing".into());
            }
            let upload = c.upload.take().ok_or("clipboard_missing")?;
            let clock = c.next_clock(millis())?;
            let origin = self.ep.id().to_string();
            c.advance(clock, origin.clone());
            (
                Item {
                    id: upload.id,
                    mime: upload.mime,
                    origin,
                    clock,
                    source_time: upload.source_time,
                    forwarded: false,
                    bytes: upload.bytes,
                },
                c.peers.clone(),
                c.epoch,
            )
        };
        // Share the payload and digest between two concurrent, bounded sends.
        // Never enqueue an offline delivery for a later network reconnection.
        let header = item.header();
        let deliver = |i: usize| {
            timeout(
                Duration::from_secs(55),
                self.deliver_clipboard(&peers[i], &item, &header, epoch, peers.len() > 1),
            )
        };
        let mut outcomes = Vec::new();
        if peers.len() == 2 {
            let (a, b) = tokio::join!(deliver(0), deliver(1));
            outcomes.extend([a, b]);
        } else {
            outcomes.push(deliver(0).await);
        }
        let mut delivered = Vec::new();
        let mut failed = Vec::new();
        let mut error = None;
        let mut accepted = false;
        for (peer, outcome) in peers.iter().zip(outcomes) {
            match outcome.unwrap_or_else(|_| Err("clipboard_timeout".into())) {
                Ok(applied) => {
                    delivered.push(peer);
                    accepted |= applied;
                }
                Err(err) => {
                    failed.push(peer);
                    error = Some(err);
                }
            }
        }
        if delivered.is_empty() {
            return Err(error.unwrap_or_else(|| "clipboard_paused".into()));
        }
        Ok(
            json!({"delivered":true,"accepted_newer":accepted,"eventId":item.id,
            "sourceTime":item.source_time,"deliveredPeers":delivered,"failedPeers":failed}),
        )
    }

    async fn deliver_clipboard(
        self: &Arc<Self>,
        peer: &str,
        item: &Item,
        header: &Value,
        epoch: u64,
        multi: bool,
    ) -> Result<bool> {
        if multi
            && !self
                .model
                .lock()
                .await
                .saved
                .peers
                .get(peer)
                .is_some_and(|p| p.online)
        {
            return Err("clipboard_paused".into());
        }
        let conn = self.connect(peer).await?;
        let (mut send, mut recv) = conn.open_bi().await?;
        wire::write(
            &mut send,
            &json!({"kind":"ping","version":1,"addr":self.ep.addr()}),
        )
        .await?;
        send.finish()?;
        let pong = timeout(Duration::from_secs(5), wire::read(&mut recv)).await??;
        if !pong["capabilities"]
            .as_array()
            .is_some_and(|v| v.iter().any(|s| s == "clipboard-v1"))
        {
            return Err("peer_version_old".into());
        }
        let (mut send, mut recv) = conn.open_bi().await?;
        if !self.clipboard.lock().await.may_send(peer, epoch, item) {
            return Err("clipboard_paused".into());
        }
        wire::write(&mut send, header).await?;
        let ready = timeout(Duration::from_secs(5), wire::read(&mut recv)).await??;
        if ready["ready"] != true {
            return Err("clipboard_paused".into());
        }
        for chunk in item.bytes.chunks(CHUNK) {
            let c = self.clipboard.lock().await;
            if !c.may_send(peer, epoch, item) {
                return Err("clipboard_paused".into());
            }
            drop(c);
            timeout(Duration::from_secs(15), send.write_all(chunk)).await??;
        }
        send.finish()?;
        let ack = timeout(Duration::from_secs(15), wire::read(&mut recv)).await??;
        if ack["ok"] != true {
            return Err("hash_mismatch".into());
        }
        Ok(ack["applied"] == true)
    }
    pub(super) async fn receive_clipboard(
        &self,
        peer: String,
        mut send: iroh::endpoint::SendStream,
        mut recv: iroh::endpoint::RecvStream,
        msg: Value,
    ) -> Result<()> {
        let epoch = {
            let c = self.clipboard.lock().await;
            c.allows(&peer, c.epoch).then_some(c.epoch)
        };
        let Some(epoch) = epoch else {
            wire::write(&mut send, &json!({"ready":false})).await?;
            send.finish()?;
            return Ok(());
        };
        let _permit = self
            .clipboard_receive
            .try_acquire()
            .map_err(|_| "clipboard_busy")?;
        let size = msg["size"].as_u64().ok_or("clipboard_limit")?;
        let clock = msg["clock"].as_u64().ok_or("clipboard_clock_limit")?;
        let source_time = source_time(&msg, clock)?;
        let id = msg["id"].as_str().ok_or("clipboard_format")?;
        let hash = msg["hash"].as_str().ok_or("clipboard_format")?;
        let forwarded = match msg.get("forwarded") {
            None => false,
            Some(value) => value.as_bool().ok_or("clipboard_format")?,
        };
        if msg["version"] != 1
            || msg["origin"] != peer
            || clock == 0
            || clock > 8_640_000_000_000_000
            || size == 0
            || size > MAX as u64
            || hash.len() != 64
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || id.len() != 32
            || !id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("clipboard_limit".into());
        }
        let mime = mime(msg["mime"].as_str().ok_or("clipboard_format")?)?;
        wire::write(&mut send, &json!({"ready":true})).await?;
        let mut bytes = vec![0; size as usize];
        for chunk in bytes.chunks_mut(CHUNK) {
            if !self.clipboard.lock().await.allows(&peer, epoch) {
                return Err("clipboard_paused".into());
            }
            timeout(Duration::from_secs(15), recv.read_exact(chunk)).await??;
        }
        let mut extra = [0u8; 1];
        if timeout(Duration::from_secs(5), recv.read(&mut extra))
            .await??
            .is_some()
            || msg["hash"] != blake3::hash(&bytes).to_hex().to_string()
        {
            return Err("hash_mismatch".into());
        }
        if mime == "text/plain" && std::str::from_utf8(&bytes).is_err() {
            return Err("clipboard_format".into());
        }
        let mut c = self.clipboard.lock().await;
        if !c.allows(&peer, epoch) {
            return Err("clipboard_paused".into());
        }
        let queued = c.enqueue(Item {
            id: id.to_owned(),
            mime,
            origin: peer,
            clock,
            source_time,
            forwarded,
            bytes,
        });
        drop(c);
        if queued.is_some() {
            self.desktop_wake.notify_one();
        }
        wire::write(
            &mut send,
            &json!({"ok":true,"applied":queued == Some(true)}),
        )
        .await?;
        send.finish()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(origin: &str, id: &str, clock: u64) -> Item {
        Item {
            id: id.into(),
            mime: "text/plain".into(),
            origin: origin.into(),
            clock,
            source_time: clock,
            forwarded: false,
            bytes: vec![b'x'],
        }
    }

    #[test]
    fn switching_devices_releases_only_the_previous_receive_order() -> Result<()> {
        let mut c = Clipboard::default();
        c.select(vec!["first".into()], false, false);
        c.stamp = (600, "first".into());
        c.clock = 600;
        let epoch = c.epoch;
        c.select(vec!["first".into()], false, false);
        assert_eq!(c.stamp.0, 600);
        c.select(vec!["second".into()], false, false);
        assert_ne!(c.epoch, epoch);
        assert!((1, "second".to_owned()) > c.stamp);
        assert_eq!(c.next_clock(10)?, 601);
        assert_eq!(c.next_clock(3000)?, 3000);
        assert_eq!(c.next_clock(1000)?, 3001);
        c.stamp = (3001, "second".into());
        c.forget_peer("first");
        assert!(!c.peers.is_empty());
        c.forget_peer("second");
        assert!(c.peers.is_empty() && c.stamp.0 == 0);
        Ok(())
    }

    #[test]
    fn only_explicit_paired_targets_are_authorized() -> Result<()> {
        let paired = |id: &str| matches!(id, "a" | "b" | "c");
        assert_eq!(targets(&json!({"peer":"a"}), paired)?, vec!["a"]);
        assert_eq!(
            targets(&json!({"peer":"a","peers":["a","b"]}), paired)?,
            vec!["a", "b"]
        );
        for invalid in [
            json!([]),
            json!(null),
            json!(["a", "a"]),
            json!(["a", "d"]),
            json!(["b", "c"]),
            json!(["a", "b", "c"]),
            json!(["a", 42]),
        ] {
            assert!(targets(&json!({"peer":"a","peers":invalid}), paired).is_err());
        }
        assert!(targets(&json!({"peer":"d"}), paired).is_err());
        Ok(())
    }

    #[test]
    fn origins_have_independent_events_and_local_read_handles() {
        let mut c = Clipboard::default();
        c.select(vec!["a".into(), "b".into()], true, false);
        assert_eq!(c.enqueue(event("a", "same", 5)), Some(true));
        let first = c.peek()["item"]["id"].clone();
        assert_eq!(c.enqueue(event("b", "same", 6)), Some(true));
        assert_eq!(c.enqueue(event("a", "same", 7)), None);
        assert_eq!(c.peek()["remaining"], 1);
        assert_eq!(c.peek()["item"]["apply"], false);
        assert!(c.ack(&first, false, "local").is_none());
        let second = c.peek()["item"].clone();
        assert_ne!(second["id"], first);
        assert_eq!(second["eventId"], "same");
        assert_eq!(second["peer"], "b");
        assert_eq!(second["sourceTime"], 6);
        assert_eq!(second["apply"], true);
        assert!(c.ack(&first, false, "local").is_none());
        assert_eq!(c.peek()["item"], second);
        assert_eq!(c.enqueue(event("a", "late", 4)), Some(false));
        assert!(c.ack(&second["id"], false, "local").is_none());
        assert_eq!(c.peek()["item"]["apply"], false);
        c.enqueue(event("b", "new", 8));
        c.advance(9, "local".into());
        assert!(c.pending.iter().all(|q| !q.apply));
        assert_eq!(c.pending.len(), 2);
    }

    #[test]
    fn revocation_discards_only_matching_history_and_invalidates_streams() {
        let mut c = Clipboard::default();
        c.select(vec!["a".into(), "b".into()], true, false);
        let epoch = c.epoch;
        assert!(c.allows("a", epoch) && c.allows("b", epoch));
        assert!(!c.allows("c", epoch));
        c.enqueue(event("a", "one", 1));
        c.enqueue(event("b", "two", 2));
        c.forget_peer("a");
        assert!(!c.allows("a", epoch) && !c.allows("a", c.epoch));
        assert!(c.allows("b", c.epoch));
        assert_eq!(c.peek()["item"]["peer"], "b");
        assert_eq!(c.pending.len(), 1);
        c.forget_peer("b");
        assert!(c.pending.is_empty() && c.seen.is_empty());
    }

    #[test]
    fn legacy_is_latest_only_and_history_is_bounded() {
        let mut c = Clipboard::default();
        c.select(vec!["a".into()], false, false);
        c.enqueue(event("a", "first", 1));
        c.enqueue(event("a", "second", 2));
        assert_eq!(c.enqueue(event("a", "late", 1)), None);
        assert_eq!(c.pending.len(), 1);
        assert_eq!(c.peek()["item"]["eventId"], "second");
        c.select(vec!["a".into()], true, false);
        for i in 3..100 {
            c.enqueue(event("a", &i.to_string(), i));
        }
        assert_eq!(c.pending.len(), QUEUE_ITEMS);
        assert_eq!(c.pending.iter().filter(|q| q.apply).count(), 1);
        let mut large = event("a", "large", 101);
        large.bytes.resize(MAX, 0);
        c.enqueue(large);
        let mut stale = event("a", "stale", 100);
        stale.bytes.resize(QUEUE_BYTES - MAX + 1, 0);
        c.enqueue(stale);
        assert_eq!(c.pending.len(), 1);
        assert_eq!(c.peek()["item"]["eventId"], "large");
    }
    #[test]
    fn bridging_requires_opt_in_current_apply_and_never_repeats() -> Result<()> {
        let mut c = Clipboard::default();
        c.select(vec!["a".into(), "b".into()], true, false);
        c.enqueue(event("a", "one", 1));
        let id = c.peek()["item"]["id"].clone();
        assert!(c.ack(&id, true, "local").is_none());
        c.select(vec!["a".into(), "b".into()], true, true);
        c.enqueue(event("a", "two", 2));
        let id = c.peek()["item"]["id"].clone();
        assert!(c.ack(&id, false, "local").is_none());
        c.enqueue(event("a", "three", 3));
        c.enqueue(event("b", "four", 4));
        let stale = c.peek()["item"]["id"].clone();
        assert!(c.ack(&stale, true, "local").is_none());
        let active = c.peek()["item"]["id"].clone();
        let (dest, sent, _) = c.ack(&active, true, "local").ok_or("missing_forward")?;
        assert_eq!(dest, "a");
        assert_eq!(sent.origin, "local");
        assert_ne!(sent.id, "four");
        assert_eq!(sent.clock, 4);
        assert_eq!(sent.source_time, 4);
        assert_eq!(sent.header()["forwarded"], true);
        assert!(c.may_send("a", c.epoch, &sent));
        assert!(!c.may_send("b", c.epoch, &sent));
        assert!(c.ack(&active, true, "local").is_none());
        let mut forwarded = event("a", "five", 5);
        forwarded.forwarded = true;
        c.enqueue(forwarded);
        assert!(!c.may_send("a", c.epoch, &sent));
        let id = c.peek()["item"]["id"].clone();
        assert!(c.ack(&id, true, "local").is_none());
        c.enqueue(event("b", "six", 6));
        c.pending.front_mut().ok_or("missing_item")?.received -=
            BRIDGE_TTL + Duration::from_secs(1);
        let id = c.peek()["item"]["id"].clone();
        assert!(c.ack(&id, true, "local").is_none());
        Ok(())
    }
}
