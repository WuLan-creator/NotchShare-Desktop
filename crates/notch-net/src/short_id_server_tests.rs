use super::*;
use iroh::{endpoint::presets, EndpointAddr, RelayMode};
use notch_net::short_id::RegistryClient;
use std::path::PathBuf;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Result<Self> {
        let root = std::env::temp_dir().join(format!(
            "notch-id-preflight-{:032x}",
            rand::random::<u128>()
        ));
        initialize(&root)?;
        Ok(Self(root))
    }
    fn allow(&self, ids: &[EndpointId]) -> Result<()> {
        fs::write(
            self.0.join("publishers"),
            ids.iter().map(|s| format!("{s}\n")).collect::<String>(),
        )?;
        Ok(())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        for f in ["identity", "publishers", "registry.log"] {
            let _ = fs::remove_file(self.0.join(f));
        }
        let _ = fs::remove_dir(&self.0);
    }
}
fn request(op: u8, id: &str) -> Vec<u8> {
    [&[op], id.as_bytes()].concat()
}
fn key(n: u8) -> EndpointId {
    SecretKey::from_bytes(&[n; 32]).public()
}

#[test]
fn collision_reopen_tombstone_and_exclusive_writer() -> Result<()> {
    let dir = Fixture::new()?;
    let (a, b, c) = (key(1), key(2), key(3));
    dir.allow(&[a, b, c])?;
    let mut s = Store::open(&dir.0)?;
    assert!(Store::open(&dir.0).is_err());
    assert_eq!(s.assign(a, "000000001")?, "000000001");
    let other = s.assign(b, "000000001")?;
    assert_ne!(other, "000000001");
    assert!(digits(other.as_bytes()));
    s.handle(a, &[2], Instant::now())?;
    drop(s);
    let mut s = Store::open(&dir.0)?;
    assert_eq!(s.assign(b, "123456789")?, other);
    assert_eq!(
        s.handle(b, &request(4, "000000001"), Instant::now())?,
        DENIED
    );
    s.admin_revoke(a)?;
    drop(s);
    let mut s = Store::open(&dir.0)?;
    assert_eq!(
        s.handle(a, &request(1, &preferred(a)), Instant::now())?,
        DENIED
    );
    assert_ne!(s.assign(c, "000000001")?, "000000001");
    Ok(())
}

#[test]
fn legacy_or_corrupt_state_is_not_reinitialized() -> Result<()> {
    let dir = Fixture::new()?;
    assert!(initialize(&dir.0).is_err());
    fs::write(dir.0.join("registry.log"), b"NS-SHORT-ID-1\n+ torn")?;
    assert!(Store::open(&dir.0).is_err());
    assert_eq!(
        fs::read(dir.0.join("registry.log"))?,
        b"NS-SHORT-ID-1\n+ torn"
    );
    Ok(())
}

#[test]
fn visibility_expiry_and_rate_limits_fail_closed() -> Result<()> {
    let dir = Fixture::new()?;
    let (a, b) = (key(11), key(22));
    dir.allow(&[a])?;
    let mut s = Store::open(&dir.0)?;
    let t = Instant::now();
    let id = preferred(a);
    assert_eq!(s.handle(b, &request(1, &preferred(b)), t)?, DENIED);
    assert_eq!(s.handle(a, &request(1, &preferred(b)), t)?, DENIED);
    assert_eq!(s.handle(a, &request(1, &id), t)?, request(0, &id));
    assert_eq!(s.handle(a, &[2], t)?, [0]);
    assert_eq!(s.handle(b, &[3], t)?, DENIED);
    assert_eq!(s.handle(b, &[5], t)?, DENIED);
    for q in [
        vec![9],
        request(4, "000000"),
        request(2, "ignored"),
        request(1, "0123456789"),
    ] {
        assert_eq!(s.handle(a, &q, t)?, DENIED);
    }
    assert_eq!(
        &s.handle(b, &request(4, &id), t + TTL - Duration::from_millis(1))?[1..],
        a.as_bytes()
    );
    assert_eq!(s.handle(b, &request(4, &id), t + TTL)?, DENIED);
    for _ in 0..32 {
        s.handle(b, &request(4, &id), t + TTL)?;
    }
    assert_eq!(s.handle(b, &request(4, &id), t + TTL)?, BUSY);
    Ok(())
}

async fn local(serve_registry: bool, secret: SecretKey) -> Result<Endpoint> {
    let protos = if serve_registry {
        vec![ALPN.to_vec()]
    } else {
        vec![b"fixture/peer/1".to_vec()]
    };
    Ok(Endpoint::builder(presets::Minimal)
        .secret_key(secret)
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .alpns(protos)
        .bind()
        .await?)
}

async fn loopback(ep: &Endpoint) -> Result<EndpointAddr> {
    Ok(timeout(Duration::from_secs(3), async {
        loop {
            if let Some(addr) = ep
                .addr()
                .ip_addrs()
                .find(|addr| addr.ip().is_loopback())
                .copied()
            {
                return EndpointAddr::new(ep.id()).with_ip_addr(addr);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await?)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn isolated_three_endpoint_preflight() -> Result<()> {
    let dir = Fixture::new()?;
    let reg = local(true, identity(&dir.0)?).await?;
    let publisher = local(false, SecretKey::generate()).await?;
    let caller = local(false, SecretKey::generate()).await?;
    dir.allow(&[publisher.id()])?;
    let client = RegistryClient::pinned(loopback(&reg).await?);
    let id = preferred(publisher.id());
    let (stop, rx) = tokio::sync::oneshot::channel::<()>();
    let svc = tokio::spawn(serve(reg, Store::open(&dir.0)?, rx));
    assert!(client
        .register(&caller, &preferred(caller.id()))
        .await
        .is_err());
    assert_eq!(client.register(&publisher, &id).await?, id);
    assert!(client.lookup(&caller, &id).await.is_err());
    client.publish(&publisher).await?;
    let resolved = client.lookup(&caller, &id).await?;
    assert_eq!(resolved.id, publisher.id());
    assert_eq!(resolved.addrs.len(), 0);
    for op in [3, 5] {
        assert!(if op == 3 {
            client.hide(&caller).await
        } else {
            client.revoke(&caller).await
        }
        .is_err());
    }
    client.hide(&publisher).await?;
    assert!(client.lookup(&caller, &id).await.is_err());
    client.publish(&publisher).await?;
    client.revoke(&publisher).await?;
    assert!(client.lookup(&caller, &id).await.is_err());
    assert!(client.register(&publisher, &id).await.is_err());
    let _ = stop.send(());
    svc.await??;
    // Use the full key and a locally known route after the registry is down.
    // This is a transport check only; this fixture never creates application pairing trust.
    let peer = publisher.clone();
    let accept = tokio::spawn(async move {
        let c = peer.accept().await.ok_or("fixture_closed")?.await?;
        let (mut tx, mut rx) = c.accept_bi().await?;
        if rx.read_to_end(1).await? != [7] {
            return Err("fixture_message".into());
        }
        tx.write_all(&[8]).await?;
        tx.finish()?;
        let _ = tx.stopped().await;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    });
    let hint = loopback(&publisher).await?;
    let addr = resolved.with_ip_addr(*hint.ip_addrs().next().ok_or("fixture_addr")?);
    timeout(Duration::from_secs(4), async {
        let c = caller.connect(addr, b"fixture/peer/1").await?;
        assert_eq!(c.remote_id(), publisher.id());
        let (mut tx, mut rx) = c.open_bi().await?;
        tx.write_all(&[7]).await?;
        tx.finish()?;
        assert_eq!(rx.read_to_end(1).await?, [8]);
        accept.await??;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    })
    .await??;
    publisher.close().await;
    caller.close().await;
    Ok(())
}
