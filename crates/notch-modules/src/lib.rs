//! Trusted built-in modules. No executable user plugins are loaded.
pub mod captcha;
#[cfg(test)]
mod lifecycle_tests;
pub mod sites;
pub mod wire;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    error::Error,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::{broadcast, Mutex};
pub type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
pub fn error_code(error: &str) -> &'static str {
    match error {
        "module_action" => "module_action",
        "module_disabled" => "module_disabled",
        "module_storage" => "module_storage",
        "agent_not_authorized" | "server_ops_not_authorized" => "server_ops_not_authorized",
        "server_ops_invalid" => "server_ops_invalid",
        "server_ops_revision" => "server_ops_revision",
        "server_ops_handled" => "server_ops_handled",
        "server_ops_expired" => "server_ops_expired",
        "server_ops_missing" => "server_ops_missing",
        "server_ops_attempt_limit" => "server_ops_attempt_limit",
        "server_ops_job_closed" => "server_ops_job_closed",
        "server_ops_image_invalid" => "server_ops_image_invalid",
        "server_ops_image_limit" => "server_ops_image_limit",
        "server_ops_queue_limit" => "server_ops_queue_limit",
        "agent_storage" => "module_storage",
        _ => "server_ops_request_failed",
    }
}

pub fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}
pub fn random_id() -> String {
    rand::random::<[u8; 16]>()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn private_dir(path: &Path) -> Result<()> {
    if path.is_symlink() {
        return Err("module_storage".into());
    }
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
pub fn atomic_json(path: &Path, value: &Value) -> Result<()> {
    let parent = path.parent().ok_or("module_storage")?;
    private_dir(parent)?;
    if path.is_symlink() {
        return Err("module_storage".into());
    }
    let temp = parent.join(format!(".module-{}.tmp", random_id()));
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    let result = (|| -> Result<()> {
        let mut file = options.open(&temp)?;
        file.write_all(&serde_json::to_vec(value)?)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub title: String,
    pub version: String,
    pub api: String,
    pub kind: String,
    pub platforms: Vec<String>,
    pub permissions: Vec<String>,
    pub island: Island,
    pub events: Events,
    pub actions: Actions,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Island {
    pub compact: Vec<String>,
    pub expanded: String,
    pub settings: String,
    pub priority: u8,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Events {
    pub publishes: Vec<String>,
    pub subscribes: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Actions {
    pub provides: Vec<String>,
}
impl Manifest {
    pub fn parse(text: &str) -> Result<Self> {
        let m: Self = toml::from_str(text).map_err(|_| "module_manifest")?;
        let permissions = ["net.peer", "notify", "hotkey", "settings"];
        if !identifier(&m.id)
            || m.api != "1"
            || m.kind != "builtin"
            || m.title.len() > 128
            || m.version.len() > 32
            || m.island.priority > 100
            || m.platforms.is_empty()
            || m.platforms
                .iter()
                .any(|p| !["windows", "linux", "macos"].contains(&p.as_str()))
            || m.permissions
                .iter()
                .any(|p| !permissions.contains(&p.as_str()))
            || m.actions.provides.iter().any(|a| !identifier(a))
            || m.events
                .publishes
                .iter()
                .any(|e| !e.starts_with(&format!("{}.", m.id)))
        {
            return Err("module_manifest".into());
        }
        let unique: BTreeSet<_> = m.actions.provides.iter().collect();
        if unique.len() != m.actions.provides.len() {
            return Err("module_manifest".into());
        }
        Ok(m)
    }
}
#[derive(Clone)]
pub struct ModuleContext {
    pub root: PathBuf,
    pub manifest: Manifest,
    events: broadcast::Sender<Value>,
}
pub struct Subscription {
    topic: String,
    receiver: broadcast::Receiver<Value>,
}
impl Subscription {
    pub async fn recv(&mut self) -> Result<Value> {
        loop {
            let event = self.receiver.recv().await?;
            if event["topic"] == self.topic {
                return Ok(event);
            }
        }
    }
}
impl ModuleContext {
    pub fn require(&self, permission: &str) -> Result<()> {
        if self.manifest.permissions.iter().any(|p| p == permission) {
            Ok(())
        } else {
            Err("module_permission".into())
        }
    }
    pub fn publish(&self, topic: &str) -> Result<()> {
        if !self.manifest.events.publishes.iter().any(|e| e == topic) {
            return Err("module_permission".into());
        }
        let _ = self
            .events
            .send(json!({"module":self.manifest.id,"topic":topic}));
        Ok(())
    }
    pub fn subscribe(&self, topic: &str) -> Result<Subscription> {
        if !self.manifest.events.subscribes.iter().any(|e| e == topic) {
            return Err("module_permission".into());
        }
        Ok(Subscription {
            topic: topic.into(),
            receiver: self.events.subscribe(),
        })
    }
}
#[async_trait]
pub trait Module: Send + Sync {
    fn manifest(&self) -> &Manifest;
    async fn start(&self, ctx: ModuleContext) -> Result<()>;
    async fn stop(&self) -> Result<()>;
    async fn view(&self) -> Result<Value>;
    async fn handle_action(&self, ctx: ModuleContext, name: &str, data: Value) -> Result<Value>;
}
struct Entry {
    module: Arc<dyn Module>,
    ctx: ModuleContext,
    state: Mutex<(&'static str, String, bool)>,
    lifecycle: Mutex<()>,
}
pub struct Registry {
    root: PathBuf,
    entries: BTreeMap<String, Arc<Entry>>,
    events: broadcast::Sender<Value>,
}
impl Registry {
    pub fn new(root: PathBuf) -> Result<Self> {
        private_dir(&root)?;
        let (events, _) = broadcast::channel(64);
        Ok(Self {
            root,
            entries: BTreeMap::new(),
            events,
        })
    }
    pub fn register(&mut self, module: Arc<dyn Module>) -> Result<()> {
        #[derive(Deserialize)]
        struct Index {
            api: u32,
            modules: Vec<String>,
            defaults: BTreeMap<String, bool>,
        }
        let index: Index = toml::from_str(include_str!("../../../modules/index.toml"))
            .map_err(|_| "module_manifest")?;
        let m = module.manifest().clone();
        if index.api != 1 || !index.modules.contains(&m.id) {
            return Err("module_manifest".into());
        }
        if self.entries.contains_key(&m.id) {
            return Err("module_duplicate".into());
        }
        let root = self.root.join(&m.id);
        private_dir(&root)?;
        let ctx = ModuleContext {
            root: root.clone(),
            manifest: m.clone(),
            events: self.events.clone(),
        };
        let file = root.join("settings.json");
        let setting = if file.exists() {
            fs::read(file)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v["enabled"].as_bool())
        } else {
            index.defaults.get(&m.id).copied()
        };
        let state = if let Some(enabled) = setting {
            ("registered", String::new(), enabled)
        } else {
            ("failed", "module_storage".into(), false)
        };
        self.entries.insert(
            m.id,
            Arc::new(Entry {
                module,
                ctx,
                state: Mutex::new(state),
                lifecycle: Mutex::new(()),
            }),
        );
        Ok(())
    }
    pub async fn start(&self) {
        for entry in self.entries.values() {
            let s = entry.state.lock().await;
            if !s.1.is_empty() {
                continue;
            }
            let enabled = s.2;
            drop(s);
            let _ = Self::configure_entry(entry, enabled).await;
        }
    }
    async fn configure_entry(entry: &Entry, enabled: bool) -> Result<Value> {
        let _guard = entry.lifecycle.lock().await;
        atomic_json(
            &entry.ctx.root.join("settings.json"),
            &json!({"enabled":enabled}),
        )
        .map_err(|_| "module_storage")?;
        *entry.state.lock().await = (
            if enabled { "starting" } else { "disabled" },
            String::new(),
            enabled,
        );
        let result = if enabled {
            entry.module.start(entry.ctx.clone()).await
        } else {
            entry.module.stop().await
        };
        match result {
            Ok(()) => {
                *entry.state.lock().await = (
                    if enabled { "running" } else { "disabled" },
                    String::new(),
                    enabled,
                );
                Ok(json!({"enabled":enabled}))
            }
            Err(_) => {
                *entry.state.lock().await = ("failed", "module_start_failed".into(), enabled);
                Err("module_start_failed".into())
            }
        }
    }
    pub async fn rpc(&self, msg: &Value) -> Result<Value> {
        let action = msg["action"].as_str().ok_or("module_action")?;
        if action == "module_list" {
            let mut list = vec![];
            for (id, e) in &self.entries {
                let s = e.state.lock().await;
                list.push(json!({"id":id,"title":e.ctx.manifest.title,"enabled":s.2,"state":s.0,"error":s.1,"permissions":e.ctx.manifest.permissions,"priority":e.ctx.manifest.island.priority}));
            }
            return Ok(json!({"modules":list}));
        }
        let id = msg["module"].as_str().ok_or("module_missing")?;
        let e = self.entries.get(id).ok_or("module_missing")?;
        if action == "module_config" {
            return Self::configure_entry(e, msg["enabled"].as_bool().ok_or("module_action")?)
                .await;
        }
        let state = e.state.lock().await;
        if action == "module_view" && !state.2 {
            return Ok(
                json!({"id":id,"enabled":false,"state":"disabled","error":state.1,"servers":[],"pairs":[],"requests":[]}),
            );
        }
        if !state.2 || state.0 != "running" {
            return Err("module_disabled".into());
        }
        drop(state);
        if action == "module_view" {
            return e.module.view().await;
        }
        if action != "module_action" {
            return Err("module_action".into());
        }
        let name = msg["name"].as_str().ok_or("module_action")?;
        if !e.ctx.manifest.actions.provides.iter().any(|a| a == name) {
            return Err("module_action".into());
        }
        e.module
            .handle_action(
                e.ctx.clone(),
                name,
                msg.get("data").cloned().unwrap_or_else(|| json!({})),
            )
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manifests_are_scoped_and_versioned() {
        let s = include_str!("../../../modules/server-ops/module.toml");
        assert!(Manifest::parse(s).is_ok());
        assert!(Manifest::parse(&s.replace("api = \"1\"", "api = \"99\"")).is_err());
        assert!(Manifest::parse(&s.replace("server-ops.changed", "other.changed")).is_err());
        assert!(Manifest::parse(&s.replace("\"net.peer\"", "\"exec\"")).is_err());
    }
}
