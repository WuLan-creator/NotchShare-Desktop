use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

struct Fixture {
    manifest: Manifest,
    fail: AtomicBool,
}
impl Fixture {
    fn new() -> Result<Arc<Self>> {
        Ok(Arc::new(Self {
            manifest: Manifest::parse(include_str!("../../../modules/server-ops/module.toml"))?,
            fail: AtomicBool::new(false),
        }))
    }
}
#[async_trait]
impl Module for Fixture {
    fn manifest(&self) -> &Manifest {
        &self.manifest
    }
    async fn start(&self, _: ModuleContext) -> Result<()> {
        if self.fail.load(Ordering::SeqCst) {
            Err("PRIVATE-EXCEPTION".into())
        } else {
            Ok(())
        }
    }
    async fn stop(&self) -> Result<()> {
        Ok(())
    }
    async fn view(&self) -> Result<Value> {
        Ok(json!({"working":true}))
    }
    async fn handle_action(&self, ctx: ModuleContext, _: &str, _: Value) -> Result<Value> {
        ctx.require("net.peer")?;
        Ok(json!({"working":true}))
    }
}
#[tokio::test]
async fn lifecycle_failure_isolated_disabled_persisted_and_corruption_preserved() -> Result<()> {
    let root = std::env::temp_dir().join(format!("notch-module-test-{}", random_id()));
    let mut r = Registry::new(root.clone())?;
    let fixture = Fixture::new()?;
    fixture.fail.store(true, Ordering::SeqCst);
    r.register(fixture.clone())?;
    assert!(r.register(fixture.clone()).is_err());
    r.start().await;
    let list = r.rpc(&json!({"action":"module_list"})).await?;
    assert_eq!(list["modules"][0]["state"], "failed");
    assert!(!list.to_string().contains("PRIVATE"));
    fixture.fail.store(false, Ordering::SeqCst);
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":true}))
        .await?;
    assert_eq!(
        r.rpc(&json!({"action":"module_view","module":"server-ops"}))
            .await?["working"],
        true
    );
    assert!(r
        .rpc(&json!({"action":"module_action","module":"server-ops","name":"exec"}))
        .await
        .is_err());
    assert!(r
        .rpc(&json!({"action":"module_view","module":"unknown"}))
        .await
        .is_err());
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":false}))
        .await?;
    drop(r);
    let mut r = Registry::new(root.clone())?;
    r.register(Fixture::new()?)?;
    r.start().await;
    assert_eq!(
        r.rpc(&json!({"action":"module_list"})).await?["modules"][0]["state"],
        "disabled"
    );
    assert!(r
        .rpc(&json!({"action":"module_action","module":"server-ops","name":"submit"}))
        .await
        .is_err());
    drop(r);
    let file = root.join("server-ops/settings.json");
    fs::write(&file, b"BROKEN-USER-DATA")?;
    let mut r = Registry::new(root.clone())?;
    r.register(Fixture::new()?)?;
    r.start().await;
    assert_eq!(
        r.rpc(&json!({"action":"module_list"})).await?["modules"][0]["error"],
        "module_storage"
    );
    assert_eq!(fs::read(&file)?, b"BROKEN-USER-DATA");
    r.rpc(&json!({"action":"module_config","module":"server-ops","enabled":true}))
        .await?;
    drop(r);
    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn context_rejects_ungranted_capabilities_and_filters_other_topics() -> Result<()> {
    let (events, _) = broadcast::channel(8);
    let manifest = Manifest::parse(include_str!("../../../modules/server-ops/module.toml"))?;
    let ctx = ModuleContext {
        root: PathBuf::new(),
        manifest,
        events: events.clone(),
    };
    assert!(ctx.require("exec").is_err());
    assert!(ctx.publish("other.changed").is_err());
    assert!(ctx.subscribe("other.changed").is_err());
    let mut sub = ctx.subscribe("device.online")?;
    events.send(json!({"topic":"other.private","value":"PRIVATE"}))?;
    events.send(json!({"topic":"device.online","online":true}))?;
    let event = tokio::time::timeout(std::time::Duration::from_secs(1), sub.recv()).await??;
    assert_eq!(event["topic"], "device.online");
    assert!(!event.to_string().contains("PRIVATE"));
    Ok(())
}
