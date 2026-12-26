use super::*;
use tokio::io::AsyncWriteExt;

#[test]
fn legacy_rdp_requires_a_pin_and_desktop_requires_an_explicit_offer() -> Result<()> {
    let both = json!({"capabilities":["rdp-tunnel-v1","desktop-v1"]});
    let legacy = json!({"capabilities":["rdp-tunnel-v1","hostd-v1"]});
    assert_eq!(
        Engine::negotiate(&Engine::offered(&json!({}))?, &both)?,
        Engine::Rdp
    );
    assert!(Engine::negotiate(&[Engine::Desktop], &legacy).is_err());
    assert_eq!(
        Engine::negotiate(&[Engine::Rdp, Engine::Desktop], &legacy)?,
        Engine::Rdp
    );
    assert_eq!(
        Engine::negotiate(&[Engine::Rdp, Engine::Desktop], &both)?,
        Engine::Desktop
    );
    for bad in [
        Value::Null,
        json!([]),
        json!("desktop-v1"),
        json!(["unknown"]),
        json!(["rdp-v1", "rdp-v1"]),
        json!([null]),
    ] {
        assert!(Engine::offered(&json!({"engines":bad})).is_err());
    }
    for kind in [
        "remote_request",
        "remote_status",
        "remote_tcp",
        "remote_cancel",
    ] {
        assert_eq!(
            Engine::Rdp.message(kind, "s"),
            json!({"kind":kind,"id":"s"})
        );
    }
    assert!(Engine::Rdp.approval(&json!({})).is_err());
    assert!(Engine::Rdp
        .approval(&json!({"certificate":"short"}))
        .is_err());
    assert!(Engine::Desktop
        .approval(&json!({"certificate":"a".repeat(64)}))
        .is_err());
    assert!(Engine::Rdp
        .approval(&json!({"engine":"desktop-v1","certificate":"a".repeat(64)}))
        .is_err());
    assert!(Engine::Desktop
        .approval(&json!({"engine":"other"}))
        .is_err());
    assert!(Engine::Rdp
        .approval(&json!({"certificate":"a".repeat(64)}))
        .is_ok());
    assert_eq!(
        Engine::Desktop.approval(&json!({"engine":"desktop-v1"}))?,
        ("", "")
    );
    Ok(())
}

#[test]
fn one_desktop_claim_per_approved_session_and_legacy_stream_limit() -> Result<()> {
    let mut r = Remote::default();
    let msg = Engine::Desktop.message("remote_request", "s");
    assert!(r.request("p".into(), "s", &msg).is_err());
    r.certificate = "a".repeat(64);
    r.request("p".into(), "s", &json!({}))?;
    assert!(r.claim_stream("s", "p").is_err());
    assert!(r.request("other".into(), "s", &json!({})).is_err());
    let s = r.sessions.get_mut("s").unwrap();
    s.state = "approved".into();
    let rdp = r.claim_stream("s", "p")?;
    let _one = rdp.streams.clone().try_acquire_owned()?;
    let _two = r.claim_stream("s", "p")?.streams.try_acquire_owned()?;
    assert!(rdp.streams.clone().try_acquire_owned().is_err());
    r.sessions.get_mut("s").unwrap().engine = Engine::Desktop;
    assert!(r.claim_stream("s", "other").is_err());
    let desktop = r.claim_stream("s", "p")?;
    assert!(r.claim_stream("s", "p").is_err());
    r.cancel_engine(Engine::Rdp);
    assert!(!*desktop.cancel.borrow());
    r.cancel_engine(Engine::Desktop);
    assert!(*desktop.cancel.borrow());
    Ok(())
}

fn controller() -> Controller {
    Controller {
        id: "session".into(),
        peer: "peer".into(),
        engine: Engine::Desktop,
        state: "ready".into(),
        port: 1,
        ticket: Some(LocalTicket::new()),
        certificate: String::new(),
        username: String::new(),
        error: String::new(),
        cancel: watch::channel(false).0,
    }
}

#[test]
fn ticket_private_ready_only_atomic_single_use_and_revocation() {
    let mut c = controller();
    let proof = *c.ticket.as_ref().unwrap().0.as_bytes();
    assert!(c.view()["local_ticket"]
        .as_str()
        .is_some_and(|s| s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))));
    c.engine = Engine::Rdp;
    assert!(c.view().get("local_ticket").is_none());
    c.engine = Engine::Desktop;
    c.state = "waiting".into();
    assert!(c.view().get("local_ticket").is_none());
    assert!(c.redeem("session", proof).is_err());
    c.state = "ready".into();
    let mut wrong = proof;
    wrong[0] ^= 1;
    assert!(c.redeem("session", wrong).is_err());
    assert!(c.redeem("stale-session", proof).is_err());
    assert!(c.redeem("session", proof).is_ok());
    assert!(c.redeem("session", proof).is_err());
    assert!(c.view().get("local_ticket").is_none());
    let mut other = controller();
    assert!(other.redeem("session", proof).is_err());
    let own = *other.ticket.as_ref().unwrap().0.as_bytes();
    other.stop();
    assert!(other.redeem("session", own).is_err());
    assert!(other.view().get("local_ticket").is_none());
}

#[tokio::test]
async fn ticket_reader_accepts_fragmentation_leaves_payload_and_bounds_short_reads() -> Result<()> {
    let (mut client, mut server) = tokio::io::duplex(64);
    let proof = rand::random::<[u8; 32]>();
    client.write_all(&proof[..7]).await?;
    let send = async {
        tokio::task::yield_now().await;
        client.write_all(&proof[7..]).await?;
        client.write_all(b"data").await
    };
    let (received, sent) = tokio::join!(LocalTicket::read(&mut server), send);
    sent?;
    assert!(received? == proof);
    let mut extra = [0; 4];
    server.read_exact(&mut extra).await?;
    assert_eq!(&extra, b"data");
    client.write_all(&[0; 31]).await?;
    assert!(
        timeout(Duration::from_secs(4), LocalTicket::read(&mut server))
            .await?
            .is_err()
    );
    drop(client);
    assert!(LocalTicket::read(&mut server).await.is_err());
    Ok(())
}

async fn pair_fixture(core: &Core, ep: &Endpoint) {
    let id = ep.id().to_string();
    core.model.lock().await.saved.peers.insert(
        id.clone(),
        Peer {
            id,
            name: "fixture".into(),
            addr: ep.addr(),
            online: true,
            path: String::new(),
            rtt_ms: 0,
            system: None,
            host: None,
        },
    );
}

async fn ready_port(core: &Arc<Core>) -> Result<(u16, [u8; 32])> {
    timeout(Duration::from_secs(8), async {
        loop {
            let v = core.remote_rpc(json!({"action":"remote_status"})).await?;
            let c = &v["controller"];
            if c["state"] == "ended" {
                return Err("fixture_controller_ended".into());
            }
            if c["state"] == "ready" {
                assert_eq!(c["engine"], "desktop-v1");
                let value = c["local_ticket"].as_str().ok_or("missing_local_ticket")?;
                return Ok((
                    c["port"].as_u64().ok_or("missing_local_port")? as u16,
                    *blake3::Hash::from_hex(value)?.as_bytes(),
                ));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await?
}

async fn controller_transport(root: PathBuf) -> Result<()> {
    let core = Core::start(
        root,
        "local fixture".into(),
        rand::random(),
        "fixture".into(),
        true,
    )
    .await?;
    let remote = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await?;
    pair_fixture(&core, &remote).await;
    let peer = remote.id().to_string();
    let opens = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let calls = opens.clone();
    let host = remote.clone();
    let responder = tokio::spawn(async move {
        let conn = host.accept().await.ok_or("no_client")?.await?;
        loop {
            let (mut tx, mut rx) = conn.accept_bi().await?;
            let m = wire::read_limit(&mut rx, 8192).await?;
            assert!(m.get("local_ticket").is_none());
            let reply = match m["kind"].as_str() {
                Some("ping") => json!({"ok":true,"capabilities":["rdp-tunnel-v1","desktop-v1"]}),
                Some("remote_request") => {
                    assert_eq!(m["engines"], json!(["desktop-v1"]));
                    json!({"ok":true})
                }
                Some("remote_status") => {
                    json!({"ok":true,"state":"approved","engine":"desktop-v1"})
                }
                Some("remote_cancel") => {
                    wire::write(&mut tx, &json!({"ok":true})).await?;
                    tx.finish()?;
                    break;
                }
                Some("remote_tcp") => {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    wire::write(&mut tx, &json!({"ok":true})).await?;
                    let mut payload = [0; 4];
                    rx.read_exact(&mut payload).await?;
                    assert_eq!(&payload, b"PING");
                    tx.write_all(b"PONG").await?;
                    tx.finish()?;
                    continue;
                }
                _ => return Err("unexpected_request".into()),
            };
            wire::write(&mut tx, &reply).await?;
            tx.finish()?;
        }
        Ok::<_, Box<dyn Error + Send + Sync>>(())
    });
    core.remote_rpc(json!({"action":"remote_connect","peer":peer,"engines":["desktop-v1"]}))
        .await?;
    let (port, proof) = ready_port(&core).await?;
    let local = (std::net::Ipv4Addr::LOCALHOST, port);
    let mut wrong = proof;
    wrong[31] ^= 1;
    let mut stranger = TcpStream::connect(local).await?;
    stranger.write_all(&wrong).await?;
    let mut b = [0; 1];
    assert_eq!(
        timeout(Duration::from_secs(4), stranger.read(&mut b)).await??,
        0
    );
    assert_eq!(opens.load(std::sync::atomic::Ordering::SeqCst), 0);
    let mut viewer = TcpStream::connect(local).await?;
    viewer.write_all(&proof).await?;
    viewer.write_all(b"PING").await?;
    let mut response = [0; 4];
    timeout(Duration::from_secs(4), viewer.read_exact(&mut response)).await??;
    assert_eq!(&response, b"PONG");
    assert!(
        core.remote_rpc(json!({"action":"remote_status"})).await?["controller"]
            .get("local_ticket")
            .is_none()
    );
    let mut replay = TcpStream::connect(local).await?;
    replay.write_all(&proof).await?;
    assert_eq!(
        timeout(Duration::from_secs(4), replay.read(&mut b)).await??,
        0
    );
    core.remote_rpc(json!({"action":"remote_stop"})).await?;
    timeout(Duration::from_secs(5), responder).await???;
    assert_eq!(opens.load(std::sync::atomic::Ordering::SeqCst), 1);
    core.ep.close().await;
    remote.close().await;
    Ok(())
}

// Run the real node in a child so its loopback-only endpoint and disabled
// discovery environment never change concurrently running tests.
#[test]
fn actual_controller_authenticates_local_tcp_before_one_quic_data_stream() -> Result<()> {
    const CHILD: &str = "NOTCH_DESKTOP_TEST_CHILD";
    if std::env::var(CHILD).as_deref() != Ok("1") {
        let status=std::process::Command::new(std::env::current_exe()?)
            .args(["--exact","candidate::remote::desktop_tests::actual_controller_authenticates_local_tcp_before_one_quic_data_stream"])
            .env(CHILD,"1").env("NOTCH_TEST_MODE","1").env("NOTCH_TEST_NEARBY_PORT","disabled").status()?;
        assert!(status.success());
        return Ok(());
    }
    let root = std::env::temp_dir().join(format!("notch-render-test-{}", random_id()));
    fs::create_dir(&root)?;
    let rt = tokio::runtime::Runtime::new()?;
    let result = rt.block_on(async {
        timeout(Duration::from_secs(20), controller_transport(root.clone())).await?
    });
    drop(rt);
    fs::remove_dir_all(root)?;
    result
}

#[cfg(unix)]
#[tokio::test]
async fn unix_host_uses_only_private_fixed_socket_and_explicit_grant() -> Result<()> {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let mut host = Remote {
        desktop_ready: true,
        ..Remote::default()
    };
    let req = Engine::Desktop.message("remote_request", "id");
    assert!(host.request("p".into(), "old", &json!({})).is_err());
    host.request("p".into(), "first", &req)?;
    assert!(host.claim_stream("first", "p").is_err());
    host.stop_peer("p");
    host.grants.push("p".into());
    host.request("p".into(), "second", &req)?;
    let approved = host.claim_stream("second", "p")?;
    host.desktop_ready = false;
    host.cancel_engine(Engine::Desktop);
    assert!(*approved.cancel.borrow());
    assert!(host.request("p".into(), "third", &req).is_err());
    let dir = std::env::temp_dir().join(format!("notch-ds-{}", random_id()));
    private_dir(&dir)?;
    let result = async {
        let socket = dir.join("desktop.sock");
        assert!(Core::desktop_socket(&dir).await.is_err());
        fs::write(&socket, b"not a socket")?;
        assert!(Core::desktop_socket(&dir).await.is_err());
        fs::remove_file(&socket)?;
        let alternate = dir.join("other");
        let other = tokio::net::UnixListener::bind(&alternate)?;
        symlink(&alternate, &socket)?;
        assert!(Core::desktop_socket(&dir).await.is_err());
        fs::remove_file(&socket)?;
        drop(other);
        let host = tokio::net::UnixListener::bind(&socket)?;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755))?;
        assert!(Core::desktop_socket(&dir).await.is_err());
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
        let mut client = Core::desktop_socket(&dir).await?;
        let (mut backend, _) = host.accept().await?;
        client.write_all(b"fixture").await?;
        let mut buf = [0; 7];
        backend.read_exact(&mut buf).await?;
        assert_eq!(&buf, b"fixture");
        Ok::<_, Box<dyn Error + Send + Sync>>(())
    }
    .await;
    fs::remove_dir_all(dir)?;
    result
}

#[tokio::test]
async fn console_slot_requires_a_fresh_local_decision_and_is_one_use() -> Result<()> {
    let mut host = Remote {
        native_ready: true,
        grants: vec!["paired".to_owned()],
        ..Remote::default()
    };
    let req = Engine::Desktop.message("remote_request", "desk");
    host.request("paired".into(), "desk", &req)?;
    assert!(host.claim_stream("desk", "paired").is_err());
    assert!(host.accept_desktop("desk", "stranger").is_err());
    assert!(host.accept_desktop("stale", "paired").is_err());
    let (mut app, cancel) = host.accept_desktop("desk", "paired")?;
    assert!(host.take_desktop("desk", "paired").is_err());
    assert!(host.accept_desktop("desk", "paired").is_err());
    assert!(host.claim_stream("desk", "stranger").is_err());
    host.claim_stream("desk", "paired")?;
    let mut socket = host.take_desktop("desk", "paired")?;
    assert!(host.take_desktop("desk", "paired").is_err());
    assert!(host.claim_stream("desk", "paired").is_err());
    app.write_all(b"test").await?;
    let mut bytes = [0; 4];
    socket.read_exact(&mut bytes).await?;
    assert_eq!(bytes, *b"test");
    host.stop_peer("paired");
    assert!(*cancel.borrow());
    Ok(())
}

#[tokio::test]
async fn console_uses_authenticated_ipc_and_cancels_the_pipe_on_revoke() -> Result<()> {
    let dir = std::env::temp_dir().join(format!("notch-console-{}", random_id()));
    private_dir(&dir)?;
    let result = async {
        let core = Core::start(
            dir.clone(),
            "fixture".into(),
            rand::random(),
            "local-only".into(),
            true,
        )
        .await?;
        core.remote_rpc(json!({"action":"remote_stream_host","ready":true}))
            .await?;
        core.remote.lock().await.request(
            "peer".into(),
            "id",
            &Engine::Desktop.message("remote_request", "id"),
        )?;
        let (a, _b) = tokio::io::duplex(1024);
        let mut decision = json!({"token":"wrong","peer":"peer","id":"id"});
        assert!(core.desktop_accept(a, &decision).await.is_err());
        assert!(core
            .remote_rpc(json!({"action":"remote_decide","id":"id","accept":true,"remember":true}))
            .await
            .is_err());
        decision["token"] = json!("local-only");
        let (a, mut b) = tokio::io::duplex(1024);
        let bound = core.clone();
        let task = tokio::spawn(async move { bound.desktop_accept(a, &decision).await });
        let answer = wire::read(&mut b).await?;
        assert_eq!(answer["result"]["attached"], true);
        let mut stream = {
            let mut host = core.remote.lock().await;
            host.claim_stream("id", "peer")?;
            host.take_desktop("id", "peer")?
        };
        b.write_all(b"mock!").await?;
        let mut buffer = [0; 5];
        stream.read_exact(&mut buffer).await?;
        assert_eq!(buffer, *b"mock!");
        stream.write_all(b"reply").await?;
        b.read_exact(&mut buffer).await?;
        assert_eq!(buffer, *b"reply");
        core.remote_rpc(json!({"action":"remote_end_desktop","id":"id"}))
            .await?;
        timeout(Duration::from_secs(1), task).await???;
        assert_eq!(b.read(&mut buffer).await?, 0);
        assert!(core.remote.lock().await.grants.is_empty());
        core.ep.close().await;
        Ok::<_, Box<dyn Error + Send + Sync>>(())
    }
    .await;
    fs::remove_dir_all(dir)?;
    result
}

// Interoperability fixture. Three isolated iroh endpoints, all directional
// combinations, no desktop APIs, real credentials or user input.
#[tokio::test]
async fn three_way_desktop_tunnels_require_explicit_consent_in_all_six_directions() -> Result<()> {
    let root = std::env::temp_dir().join(format!("notch-desk-mesh-{}", random_id()));
    private_dir(&root)?;
    let result = timeout(Duration::from_secs(50), async {
        let mut nodes = Vec::new();
        for name in ["first", "second", "third"] {
            let dir = root.join(name);
            private_dir(&dir)?;
            let node = Core::start(dir, name.into(), rand::random(), "mock".into(), true).await?;
            node.remote_rpc(json!({"action":"remote_stream_host","ready":true}))
                .await?;
            nodes.push(node);
        }
        for node in &nodes {
            for other in &nodes {
                if !Arc::ptr_eq(node, other) {
                    pair_fixture(node, &other.ep).await;
                }
            }
        }
        for client in &nodes {
            for server in &nodes {
                if Arc::ptr_eq(client, server) {
                    continue;
                }
                let src = client.ep.id().to_string();
                let dst = server.ep.id().to_string();
                client
                    .remote_rpc(
                        json!({"action":"remote_connect","peer":dst,"engines":["desktop-v1"]}),
                    )
                    .await?;
                let id = timeout(Duration::from_secs(5), async {
                    loop {
                        let status = server.remote_rpc(json!({"action":"remote_status"})).await?;
                        if let Some(req) = status["incoming"].as_array().and_then(|a| a.first()) {
                            assert_eq!(req["state"], "waiting");
                            assert_eq!(req["peer"], src);
                            assert_eq!(req["interactive"], true);
                            break Ok::<_, Box<dyn Error + Send + Sync>>(req["id"].clone());
                        }
                        tokio::time::sleep(Duration::from_millis(18)).await;
                    }
                })
                .await??;
                let (bridge, mut host) = tokio::io::duplex(8192);
                let reply = json!({"id":id,"peer":src,"token":"mock"});
                let srv = server.clone();
                let channel = tokio::spawn(async move { srv.desktop_accept(bridge, &reply).await });
                assert_eq!(wire::read(&mut host).await?["ok"], true);
                let (port, ticket) = ready_port(client).await?;
                let mut viewer = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await?;
                viewer.write_all(&ticket).await?;
                viewer.write_all(b"VIEW").await?;
                let mut data = [0; 4];
                timeout(Duration::from_secs(3), host.read_exact(&mut data)).await??;
                assert_eq!(data, *b"VIEW");
                host.write_all(b"HOST").await?;
                timeout(Duration::from_secs(3), viewer.read_exact(&mut data)).await??;
                assert_eq!(data, *b"HOST");
                server
                    .remote_rpc(json!({"action":"remote_end_desktop","id":id}))
                    .await?;
                client.remote_rpc(json!({"action":"remote_stop"})).await?;
                drop(viewer);
                timeout(Duration::from_secs(2), channel).await???;
                timeout(Duration::from_secs(4), async {
                    while client
                        .remote
                        .lock()
                        .await
                        .controller
                        .as_ref()
                        .is_some_and(|v| v.state != "ended")
                    {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                })
                .await?;
            }
        }
        for node in &nodes {
            node.ep.close().await;
        }
        Ok::<_, Box<dyn Error + Send + Sync>>(())
    })
    .await;
    fs::remove_dir_all(root)?;
    result?
}
