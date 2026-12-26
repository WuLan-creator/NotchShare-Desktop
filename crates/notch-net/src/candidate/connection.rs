use super::*;
use iroh::endpoint::{RecvStream, SendStream};
impl Core {
    pub async fn listen_connection(self: Arc<Self>, conn: Connection) {
        let datagrams = self.clone();
        let dc = conn.clone();
        tokio::spawn(async move {
            while let Ok(data) = dc.read_datagram().await {
                datagrams.receive_kvm_motion(&dc, &data).await;
            }
        });
        let limit = Arc::new(Semaphore::new(16));
        loop {
            let (send, recv) = match conn.accept_bi().await {
                Ok(stream) => stream,
                Err(_) => break,
            };
            let permit = match limit.clone().try_acquire_owned() {
                Ok(p) => p,
                Err(_) => {
                    drop(send);
                    drop(recv);
                    continue;
                }
            };
            let c = self.clone();
            let connection = conn.clone();
            tokio::spawn(async move {
                let _permit = permit;
                if let Err(e) = c.handle_stream(connection, send, recv).await {
                    eprintln!("candidate_request_failed:{}", safe_error(&e.to_string()));
                }
            });
        }
        self.kvm_disconnected(&conn).await;
    }
    async fn handle_stream(
        self: &Arc<Self>,
        conn: Connection,
        mut send: SendStream,
        mut recv: RecvStream,
    ) -> Result<()> {
        let limit = if self
            .model
            .lock()
            .await
            .saved
            .peers
            .contains_key(&conn.remote_id().to_string())
        {
            wire::MAX_JSON
        } else {
            8192
        };
        let msg = timeout(Duration::from_secs(10), wire::read_limit(&mut recv, limit)).await??;
        let kind = msg["kind"].as_str().ok_or("unknown_message")?;
        if kind == "pair" {
            return self.incoming_pair(conn, send, recv, msg).await;
        }
        let peer = conn.remote_id().to_string();
        if !self.model.lock().await.saved.peers.contains_key(&peer) {
            conn.close(1u32.into(), b"not_authorized");
            return Err("not_authorized".into());
        }
        if let Ok(addr) = serde_json::from_value::<EndpointAddr>(msg["addr"].clone()) {
            if addr.id == conn.remote_id() {
                if let Some(p) = self.model.lock().await.saved.peers.get_mut(&peer) {
                    p.addr = addr;
                    p.online = true;
                }
            }
        }
        match kind {
            "host_binding_offer"
            | "host_binding_reply"
            | "host_binding_commit"
            | "host_binding_cancel" => self.receive_host_binding(peer, send, recv, msg).await,
            "remote_request" | "remote_status" | "remote_cancel" | "remote_tcp" => {
                self.receive_remote(peer, send, recv, msg).await
            }
            "kvm" => self.receive_kvm(&conn, send, msg).await,
            "cancel_transfer" | "pause_transfer" => {
                self.stop_incoming(&peer, &msg).await?;
                wire::write(&mut send, &json!({"ok":true})).await?;
                send.finish()?;
                Ok(())
            }
            "ping" => {
                let system = self.system.lock().await.clone().filter(|v| {
                    v["received_at"]
                        .as_u64()
                        .is_some_and(|t| now().saturating_sub(t) <= 30)
                });
                let input = if kvm::lan(&conn) {
                    Some(self.kvm.lock().await.input_status(&peer))
                } else {
                    None
                };
                let mut capabilities = vec![
                    "files-v1",
                    "tree-resume-v2",
                    "clipboard-v1",
                    "kvm-native-v1",
                    "kvm-mesh-v1",
                    "rdp-tunnel-v1",
                    "host-binding-v1",
                ];
                if self.remote.lock().await.desktop_ready() {
                    capabilities.push("desktop-v1");
                }
                wire::write(
                    &mut send,
                    &json!({"ok":true,"input":input,"system":system,"addr":self.ep.addr(),"version":1,"capabilities":capabilities}),
                )
                .await?;
                send.finish()?;
                Ok(())
            }
            "offer" if msg["layout"] == "tree-v2" => self.receive_tree(conn, send, recv, msg).await,
            "clipboard" => self.receive_clipboard(peer, send, recv, msg).await,
            "offer" => self.receive_files(conn, send, recv, msg).await,
            "update_manifest" | "update_asset" => self.serve_update(send, msg).await,
            _ => Err("unknown_message".into()),
        }
    }
    pub async fn cancelled(&self, id: &str) {
        let (flag, notify) = match self.model.lock().await.tasks.get(id) {
            Some(t) => (t.cancel.clone(), t.cancel_notify.clone()),
            None => return,
        };
        loop {
            let wait = notify.notified();
            if flag.load(std::sync::atomic::Ordering::Relaxed) {
                return;
            }
            wait.await;
        }
    }
}
