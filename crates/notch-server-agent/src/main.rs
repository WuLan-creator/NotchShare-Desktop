use notch_modules::{wire, Result};
use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};
#[tokio::main]
async fn main() {
    if run().await.is_err() {
        eprintln!("server_ops_agent_failed");
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let get = |flag: &str| -> Result<String> {
        let n = args
            .iter()
            .position(|a| a == flag)
            .ok_or("agent_argument")?;
        args.get(n + 1)
            .cloned()
            .ok_or_else(|| "agent_argument".into())
    };
    let root = PathBuf::from(get("--data-dir")?);
    if !root.is_absolute() {
        return Err("agent_data_directory".into());
    }
    let action = args.first().ok_or("agent_argument")?;
    if action == "serve" {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            notch_modules::private_dir(&root)?;
            if std::fs::metadata(&root)?.uid() == 0 {
                return Err("agent_non_root_required".into());
            }
            let agent = notch_server_agent::Agent::start(
                root,
                get("--name").unwrap_or_else(|_| "服务器".into()),
                false,
            )
            .await?;
            println!("{{\"event\":\"server_agent_started\",\"protocol\":1}}");
            tokio::select! {result=agent.serve_local()=>result,_=tokio::signal::ctrl_c()=>Ok(())}
        }
        #[cfg(not(unix))]
        {
            Err("agent_linux_required".into())
        }
    } else {
        #[cfg(unix)]
        {
            let token = notch_server_agent::token(&root.join("admin-token"))?;
            let mut msg = json!({"action":action,"token":token});
            if action == "confirm" || action == "revoke" {
                msg["id"] = json!(get("--id")?);
            }
            if action == "confirm" {
                msg["accept"] = json!(args.iter().any(|a| a == "--accept"));
            }
            let mut socket = tokio::net::UnixStream::connect(root.join("agent.sock")).await?;
            wire::write(&mut socket, &msg).await?;
            let result: Value =
                tokio::time::timeout(Duration::from_secs(15), wire::read(&mut socket)).await??;
            println!("{}", result);
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let _ = json!({});
            let _ = wire::MAX_FRAME;
            let _ = Duration::from_secs(1);
            let _: Option<Value> = None;
            Err("agent_linux_required".into())
        }
    }
}
