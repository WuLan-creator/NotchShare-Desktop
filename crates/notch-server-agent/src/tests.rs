use super::*;
use notch_modules::Registry;
use notch_net::server_ops_client::ServerOps;

#[tokio::test]
async fn site_inventory_and_authenticated_repair_cross_real_quic() -> Result<()> {
    let root = root();
    let a = Agent::start(root.join("agent"), "Site fixture".into(), true).await?;
    let (ep, r) = client(root.join("client"), "Windows fixture", 83).await?;
    let server = pair(&a, &r).await?;
    api(&a,"site.inventory",json!({"schema_version":1,"revision":1,"sites":[{"site_id":"own-site","name":"隔离自有站","kind":"source","enabled":true}]})).await?;
    api(&a,"incident.report",json!({"schema_version":1,"incident_id":"incident-a","revision":1,"site_id":"own-site","component":"fetch","severity":"error","event":"open","reason_code":"fixture_failure","reason_text":"隔离测试故障","opened_at":"2026-11-10T01:00:00Z","updated_at":"2026-11-10T01:00:00Z"})).await?;
    let seen = until(&r, |v| v["servers"][0]["site_ops"]["inventory_total"] == 1).await?;
    assert_eq!(
        seen["servers"][0]["site_ops"]["sites"][0]["status"],
        "unknown"
    );
    let consume = async {
        let q = api(&a, "repair.wait", json!({"wait_seconds":5})).await?;
        assert_eq!(q["actor"], ep.id().to_string());
        assert!(q["data"].get("command").is_none());
        api(&a,"repair.reply",json!({"request_id":q["request_id"],"result":{"accepted":true,"incident_id":"incident-a","attempt_id":"attempt-a","state":"claimed","executor_id":ep.id().to_string(),"lease_id":"PRIVATE-LEASE","lease_expires":captcha::now()+90,"reason_code":"claimed"}})).await
    };
    let send = action(
        &r,
        "repair_claim",
        json!({"server":server,"request_id":"request-a","incident_id":"incident-a","attempt_id":"attempt-a","actor":"spoof","command":"DO-NOT-RUN"}),
    );
    let (received, produced) = tokio::join!(send, consume);
    produced?;
    assert_eq!(received?["lease_id"], "PRIVATE-LEASE");
    assert!(!view(&r).await?.to_string().contains("PRIVATE-LEASE"));
    let saved = fs::read(a.root.join("site-ops.json"))?;
    let restored: notch_modules::sites::SiteBoard = serde_json::from_slice(&saved)?;
    assert_eq!(restored.snapshot()["inventory_total"], 1);
    assert!(restored
        .response("request-a", &ep.id().to_string(), captcha::now())?
        .is_some());
    let file = a.root.join("site-ops.json");
    fs::remove_file(&file)?;
    fs::create_dir(&file)?;
    assert!(api(&a,"site.inventory",json!({"schema_version":1,"revision":2,"sites":[{"site_id":"own-site","name":"Updated","kind":"source","enabled":true}]})).await.is_err());
    assert_eq!(a.sites.lock().await.inventory_revision, 1);
    fs::remove_dir(&file)?;
    fs::write(file, saved)?;
    finish(a, vec![(ep, r)], &root).await
}

fn root() -> PathBuf {
    std::env::temp_dir().join(format!("notch-server-ops-test-{}", random_id()))
}
fn create(id: &str, revision: u64, expires: u64) -> Value {
    json!({"id":id,"revision":revision,"job_id":"fixture-job","job_name":"隔离登录任务","image_mime":"image/png","image_base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6TKwAAAAASUVORK5CYII=","expires":expires})
}

#[tokio::test]
async fn failed_durable_write_rolls_back_the_visible_state_and_attempt_claim() -> Result<()> {
    let root = root();
    let a = Agent::start(root.join("agent"), "Durability fixture".into(), true).await?;
    let mut request = create("durable", 1, captcha::now() + 30);
    request["auto_solve_allowed"] = json!(true);
    api(&a, "captcha.create", request).await?;
    let file = a.root.join("recovery.json");
    let saved = fs::read(&file)?;
    fs::remove_file(&file)?;
    fs::create_dir(&file)?;
    let data = json!({"id":"durable","revision":1});
    assert!(a
        .mutate_board(|b| b.action("fixture", "auto_claim", &data, captcha::now(), "fixture"))
        .await
        .is_err());
    let snapshot = a.board.lock().await.snapshot("fixture");
    assert_eq!(snapshot["requests"][0]["state"], "pending");
    assert_eq!(snapshot["requests"][0]["auto_attempts"], 0);
    fs::remove_dir(&file)?;
    fs::write(&file, saved)?;
    a.mutate_board(|b| b.action("fixture", "auto_claim", &data, captcha::now(), "fixture"))
        .await?;
    let restored = Board::restore(&serde_json::from_slice(&fs::read(&file)?)?, captcha::now())?;
    assert_eq!(restored.auto_attempts.get("fixture-job"), Some(&1));
    finish(a, vec![], &root).await
}
async fn api(a: &Arc<Agent>, action: &str, data: Value) -> Result<Value> {
    let mut v = data;
    v["action"] = json!(action);
    v["token"] = json!(a.producer);
    a.local(v).await
}
async fn admin(a: &Arc<Agent>, action: &str, data: Value) -> Result<Value> {
    let mut v = data;
    v["action"] = json!(action);
    v["token"] = json!(a.admin);
    a.local(v).await
}
async fn view(r: &Registry) -> Result<Value> {
    r.rpc(&json!({"action":"module_view","module":"server-ops"}))
        .await
}
async fn action(r: &Registry, name: &str, data: Value) -> Result<Value> {
    r.rpc(&json!({"action":"module_action","module":"server-ops","name":name,"data":data}))
        .await
}
async fn until(r: &Registry, test: impl Fn(&Value) -> bool) -> Result<Value> {
    for _ in 0..240 {
        let v = view(r).await?;
        if test(&v) {
            return Ok(v);
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    Err("fixture_view_timeout".into())
}
async fn client(root: PathBuf, name: &str, seed: u8) -> Result<(Endpoint, Registry)> {
    let ep = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .secret_key(SecretKey::from_bytes(&[seed; 32]))
        .bind()
        .await?;
    let mut registry = Registry::new(root)?;
    registry.register(Arc::new(ServerOps::new(ep.clone(), name.into())?))?;
    registry.start().await;
    Ok((ep, registry))
}
async fn pair(a: &Arc<Agent>, r: &Registry) -> Result<String> {
    let ticket = admin(a, "invite", json!({})).await?;
    action(r, "pair_join", json!({"ticket":ticket["ticket"]})).await?;
    let v = until(r, |v| v["pairs"].as_array().is_some_and(|p| !p.is_empty())).await?;
    let mut server = None;
    for _ in 0..120 {
        let x = admin(a, "pairs", json!({})).await?;
        if x["pairs"].as_array().is_some_and(|p| !p.is_empty()) {
            server = Some(x);
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let server = server.ok_or("fixture_server_pair_timeout")?;
    assert_eq!(v["pairs"][0]["code"], server["pairs"][0]["code"]);
    admin(
        a,
        "confirm",
        json!({"id":server["pairs"][0]["id"],"accept":true}),
    )
    .await?;
    action(
        r,
        "pair_confirm",
        json!({"id":v["pairs"][0]["id"],"accept":true}),
    )
    .await?;
    let v = until(r, |v| {
        v["servers"].as_array().is_some_and(|p| p.len() == 1) && v["servers"][0]["online"] == true
    })
    .await?;
    Ok(v["servers"][0]["id"]
        .as_str()
        .ok_or("fixture_server_id")?
        .into())
}
async fn finish(a: Arc<Agent>, clients: Vec<(Endpoint, Registry)>, root: &Path) -> Result<()> {
    for (ep, r) in clients {
        r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":false}))
            .await?;
        ep.close().await;
    }
    a.shutdown().await;
    drop(a);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn real_quic_push_two_devices_first_answer_and_revocation() -> Result<()> {
    let root = root();
    let a = Agent::start(root.join("agent"), "隔离服务器".into(), true).await?;
    let (ep1, r1) = client(root.join("client-a"), "设备A", 41).await?;
    let (ep2, r2) = client(root.join("client-b"), "设备B", 42).await?;
    let server = pair(&a, &r1).await?;
    pair(&a, &r2).await?;
    let pushed = std::time::Instant::now();
    api(
        &a,
        "captcha.create",
        create("captcha-1", 1, captcha::now() + 600),
    )
    .await?;
    let first = until(&r1, |v| v["requests"][0]["state"] == "pending").await?;
    until(&r2, |v| v["requests"][0]["state"] == "pending").await?;
    assert!(pushed.elapsed() < Duration::from_secs(10));
    println!(
        "SERVER_OPS_ISOLATED_PUSH_MS {}",
        pushed.elapsed().as_millis()
    );
    assert!(first["requests"][0]["image_base64"].is_string());
    let one = json!({"server":server,"id":"captcha-1","revision":1,"answer":"CANARY-A-SECRET"});
    let two = json!({"server":server,"id":"captcha-1","revision":1,"answer":"CANARY-B-SECRET"});
    let (ra, rb) = tokio::join!(action(&r1, "submit", one), action(&r2, "submit", two));
    assert_ne!(ra.is_ok(), rb.is_ok());
    let answer = api(
        &a,
        "captcha.wait",
        json!({"id":"captcha-1","revision":1,"wait_seconds":0}),
    )
    .await?;
    assert!(answer["answer"]
        .as_str()
        .is_some_and(|s| s.starts_with("CANARY-")));
    api(
        &a,
        "captcha.result",
        json!({"id":"captcha-1","revision":1,"accepted":true}),
    )
    .await?;
    until(&r1, |v| v["requests"][0]["state"] == "accepted").await?;
    until(&r2, |v| v["requests"][0]["state"] == "accepted").await?;
    for file in ["recovery.json", "devices.json"] {
        let text = fs::read_to_string(a.root.join(file))?;
        assert!(!text.contains("CANARY"));
        assert!(!text.contains("image_base64"));
    }
    assert!(!r1
        .rpc(&json!({"action":"module_list"}))
        .await?
        .to_string()
        .contains("CANARY"));
    assert!(a
        .local(json!({"action":"status","token":"wrong"}))
        .await
        .is_err());
    admin(&a, "revoke", json!({"id":ep1.id().to_string()})).await?;
    api(
        &a,
        "captcha.create",
        create("captcha-2", 1, captcha::now() + 600),
    )
    .await?;
    until(&r2, |v| {
        v["requests"][0]["id"] == "captcha-2" || v["requests"][1]["id"] == "captcha-2"
    })
    .await?;
    assert!(action(
        &r1,
        "submit",
        json!({"server":server,"id":"captcha-2","revision":1,"answer":"revoked"})
    )
    .await
    .is_err());
    let devices = admin(&a, "devices", json!({})).await?;
    assert_eq!(devices["devices"].as_array().map(Vec::len), Some(1));
    finish(a, vec![(ep1, r1), (ep2, r2)], &root).await
}

#[tokio::test]
async fn offline_queue_refresh_expiry_and_restart_recovery_metadata() -> Result<()> {
    let root = root();
    let a = Agent::start(root.join("agent"), "恢复测试".into(), true).await?;
    let (ep, r) = client(root.join("client"), "设备", 43).await?;
    let server = pair(&a, &r).await?;
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":false}))
        .await?;
    api(
        &a,
        "captcha.create",
        create("queued", 1, captcha::now() + 600),
    )
    .await?;
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":true}))
        .await?;
    until(&r, |v| v["requests"][0]["id"] == "queued").await?;
    action(
        &r,
        "refresh",
        json!({"server":server,"id":"queued","revision":1}),
    )
    .await?;
    assert_eq!(
        api(
            &a,
            "captcha.wait",
            json!({"id":"queued","revision":1,"wait_seconds":0})
        )
        .await?["event"],
        "refresh"
    );
    api(
        &a,
        "captcha.create",
        create("queued", 2, captcha::now() + 600),
    )
    .await?;
    assert!(action(
        &r,
        "submit",
        json!({"server":server,"id":"queued","revision":1,"answer":"stale"})
    )
    .await
    .is_err());
    api(
        &a,
        "captcha.create",
        create("expires", 1, captcha::now() + 1),
    )
    .await?;
    until(&r, |v| {
        v["requests"].as_array().is_some_and(|rs| {
            rs.iter()
                .any(|r| r["id"] == "expires" && r["state"] == "expired")
        })
    })
    .await?;
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":false}))
        .await?;
    ep.close().await;
    a.shutdown().await;
    drop(a);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let restarted = Agent::start(root.join("agent"), "恢复测试".into(), true).await?;
    let status = api(&restarted, "status", json!({})).await?;
    assert!(status["recovery_required"]
        .as_array()
        .is_some_and(|rs| rs.iter().any(|r| r["id"] == "queued")));
    assert!(!restarted
        .board
        .lock()
        .await
        .snapshot("fixture")
        .to_string()
        .contains("image_base64"));
    let original_deadline = restarted.board.lock().await.requests["queued"].expires;
    api(
        &restarted,
        "captcha.create",
        create("queued", 2, original_deadline),
    )
    .await?;
    assert!(
        api(&restarted, "status", json!({})).await?["recovery_required"]
            .as_array()
            .is_some_and(Vec::is_empty)
    );
    finish(restarted, vec![], &root).await
}

#[tokio::test]
async fn telemetry_uses_authorized_watch_without_exposing_configuration_or_disrupting_captcha(
) -> Result<()> {
    let root = root();
    let a = Agent::start(root.join("agent"), "隔离遥测服务器".into(), true).await?;
    let (ep, r) = client(root.join("client"), "隔离设备", 49).await?;
    let server = pair(&a, &r).await?;
    let sample = json!({"version":1,"sampled_at":1234567890,"interval_seconds":10,
        "cpu_percent":50,"load_average":[0.1,0.2,0.3],
        "memory":{"total_bytes":8192,"available_bytes":4096,"used_bytes":4096,"used_percent":50},
        "swap":{"total_bytes":0,"free_bytes":0,"used_bytes":0,"used_percent":null},
        "disks":[{"mount":"/","total_bytes":1000,"used_bytes":400,"available_bytes":500,"used_percent":44.444}],
        "network":[],"uptime_seconds":100,"projects_configured":true,
        "projects":[{"id":"web","name":"网站","source":"http","state":"unhealthy","checked_at":1234567890,"restart_count":null,"http_status":503,"latency_ms":2,
            "health_url":"http://127.0.0.1:8080/CANARY-PATH","response_body":"CANARY-BODY"}],
        "errors":[],"token":"CANARY-TOKEN","identity":"CANARY-IDENTITY"});
    {
        let mut t = a.telemetry.lock().await;
        t.0 += 1;
        t.1 = Some(sample);
    }
    a.changed.notify_waiters();
    let v = until(&r, |v| {
        v["servers"][0]["telemetry"]["sample"]["memory"]["total_bytes"] == 8192
    })
    .await?;
    assert_eq!(v["servers"][0]["telemetry"]["status"], "ok");
    assert_eq!(
        v["servers"][0]["telemetry"]["sample"]["projects"][0]["http_status"],
        503
    );
    assert!(!v["servers"][0]["telemetry"].to_string().contains("CANARY"));
    assert!(admin(&a, "status", json!({})).await?["telemetry"].is_object());
    assert!(api(&a, "status", json!({}))
        .await?
        .get("telemetry")
        .is_none());
    assert!(api(&a, "telemetry", json!({})).await.is_err());
    assert!(action(
        &r,
        "exec",
        json!({"server":server,"command":"CANARY-COMMAND"})
    )
    .await
    .is_err());
    api(
        &a,
        "captcha.create",
        create("alongside-telemetry", 1, captcha::now() + 600),
    )
    .await?;
    until(&r, |v| v["requests"][0]["id"] == "alongside-telemetry").await?;
    let outsider = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .bind()
        .await?;
    let conn = outsider.connect(a.ep.addr(), ALPN).await?;
    let (mut tx, mut rx) = conn.open_bi().await?;
    wire::write(&mut tx, &json!({"kind":"watch","protocol":1})).await?;
    tx.finish()?;
    assert!(timeout(Duration::from_secs(2), wire::read(&mut rx))
        .await?
        .is_err());
    outsider.close().await;
    // Revocation retains the last sample as stale but never grants further access.
    admin(&a, "revoke", json!({"id":ep.id().to_string()})).await?;
    until(&r, |v| v["servers"][0]["telemetry"]["status"] == "stale").await?;
    finish(a, vec![(ep, r)], &root).await
}

#[cfg(unix)]
#[tokio::test]
async fn unix_socket_producer_authentication_and_bounded_frames() -> Result<()> {
    use tokio::{io::AsyncWriteExt, net::UnixStream};
    let root = root();
    let a = Agent::start(root.join("agent"), "本机接口测试".into(), true).await?;
    let serving = tokio::spawn(a.clone().serve_local());
    let path = a.root.join("agent.sock");
    for _ in 0..100 {
        if path.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    async fn call(path: &Path, msg: Value) -> Result<Value> {
        let mut s = UnixStream::connect(path).await?;
        wire::write(&mut s, &msg).await?;
        timeout(Duration::from_secs(3), wire::read(&mut s)).await?
    }
    assert_eq!(
        call(&path, json!({"action":"status","token":"CANARY-INVALID"})).await?["error"],
        "server_ops_not_authorized"
    );
    assert_eq!(
        call(&path, json!({"action":"invite","token":a.producer})).await?["ok"],
        false
    );
    let mut msg = create("socket-captcha", 1, captcha::now() + 600);
    msg["token"] = json!(a.producer);
    msg["action"] = json!("captcha.create");
    assert_eq!(call(&path, msg).await?["ok"], true);
    let status = call(&path, json!({"action":"status","token":a.producer})).await?;
    assert_eq!(status["ok"], true);
    assert!(!status.to_string().contains("image_base64"));
    let mut oversized = UnixStream::connect(&path).await?;
    oversized
        .write_all(&(512_u32 * 1024 + 1).to_be_bytes())
        .await?;
    assert!(timeout(Duration::from_secs(3), wire::read(&mut oversized))
        .await?
        .is_err());
    drop(oversized);
    serving.abort();
    let _ = serving.await;
    finish(a, vec![], &root).await
}

#[tokio::test]
async fn owned_auto_lease_and_attachment_status_cross_real_quic_and_survive_restart() -> Result<()>
{
    let root = root();
    let a = Agent::start(root.join("agent"), "owned fixture".into(), true).await?;
    let (ep, r) = client(root.join("client"), "fixture", 57).await?;
    let server = pair(&a, &r).await?;
    let opened = captcha::now();
    let mut c = create("owned", 1, opened + captcha::WINDOW_SECONDS);
    c["window_id"] = json!("original-window");
    c["opened_at"] = json!(opened);
    c["auto_solve_allowed"] = json!(true);
    let status = api(&a, "status", json!({})).await?;
    let capabilities = status["capabilities"]
        .as_array()
        .ok_or("missing_capabilities")?;
    for capability in [
        "captcha.window.v1",
        "captcha.window.60s.v1",
        "captcha.window.120s.v1",
        "captcha.refresh-result.v1",
    ] {
        assert!(capabilities.iter().any(|value| value == capability));
    }
    api(&a, "captcha.create", c.clone()).await?;
    until(&r, |v| v["requests"][0]["auto_allowed"] == true).await?;
    let data = json!({"server":server,"id":"owned","revision":1});
    action(&r, "auto_claim", data.clone()).await?;
    until(&r, |v| {
        v["requests"][0]["state"] == "recognizing" && v["requests"][0]["auto_attempts"] == 1
    })
    .await?;
    let mut submitted = data.clone();
    submitted["answer"] = json!("fixture");
    action(&r, "submit", submitted).await?;
    let answer = api(
        &a,
        "captcha.wait",
        json!({"id":"owned","revision":1,"wait_seconds":0}),
    )
    .await?;
    assert_eq!(answer["automatic"], true);
    assert_eq!(answer["auto_attempts"], 1);
    api(
        &a,
        "captcha.result",
        json!({"id":"owned","revision":1,"accepted":false}),
    )
    .await?;
    until(&r, |v| {
        v["requests"][0]["state"] == "rejected" && v["requests"][0]["auto_refresh_allowed"] == true
    })
    .await?;
    action(&r, "auto_refresh", data).await?;
    let refresh = api(
        &a,
        "captcha.wait",
        json!({"id":"owned","revision":1,"wait_seconds":0}),
    )
    .await?;
    assert_eq!(refresh["automatic"], true);
    assert_eq!(refresh["command_until"], opened + captcha::WINDOW_SECONDS);
    c["revision"] = json!(2);
    api(&a, "captcha.create", c).await?;
    until(&r, |v| {
        v["requests"][0]["revision"] == 2
            && v["requests"][0]["window_expires"] == opened + captcha::WINDOW_SECONDS
            && v["requests"][0]["auto_attempts"] == 1
    })
    .await?;
    api(
        &a,
        "attachment.status",
        json!({"job_id":"fixture-job","job_name":"owned fixture","state":"running"}),
    )
    .await?;
    until(&r, |v| v["jobs"][0]["state"] == "running").await?;
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":false}))
        .await?;
    ep.close().await;
    a.shutdown().await;
    drop(a);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let restarted = Agent::start(root.join("agent"), "owned fixture".into(), true).await?;
    assert_eq!(
        restarted
            .board
            .lock()
            .await
            .auto_attempts
            .get("fixture-job")
            .copied(),
        Some(1)
    );
    finish(restarted, vec![], &root).await
}
