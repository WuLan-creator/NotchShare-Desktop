//! Service-owned network worker. Bootstrap secrets only arrive over private stdin.
use notch_net::{candidate::Result, host::Host};
use serde_json::{json, Value};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
};
fn main() {
    if run().is_err() {
        eprintln!("host_core_failed");
        std::process::exit(1);
    }
}
fn run() -> Result<()> {
    let stdin = std::io::stdin();
    let mut lines = stdin.lock().lines();
    let raw = lines.next().ok_or("host_bootstrap_missing")??;
    if raw.len() > 8192 {
        return Err("host_bootstrap_invalid".into());
    }
    let boot: Value = serde_json::from_str(&raw)?;
    let key: Vec<u8> = serde_json::from_value(boot["key"].clone())?;
    let key: [u8; 32] = key.try_into().map_err(|_| "host_identity_invalid")?;
    let root = PathBuf::from(
        boot["state_directory"]
            .as_str()
            .ok_or("host_policy_failed")?,
    );
    let runtime = tokio::runtime::Runtime::new()?;
    let host = runtime.block_on(Host::start(
        root,
        key,
        boot["certificate"]
            .as_str()
            .ok_or("host_identity_invalid")?
            .into(),
        boot["username"].as_str().unwrap_or("").into(),
        false,
    ))?;
    println!(
        "{}",
        json!({"event":"ready","status":runtime.block_on(host.status())})
    );
    std::io::stdout().flush()?;
    for line in lines {
        let raw = line?;
        if raw.len() > 8192 {
            return Err("host_request_invalid".into());
        }
        let msg: Value = serde_json::from_str(&raw)?;
        let id = msg["nonce"].as_str().unwrap_or("").to_owned();
        let console = msg["console_verified"] == true;
        let reply = runtime.block_on(host.rpc(msg, console));
        println!("{}", json!({"event":"reply","nonce":id,"reply":reply}));
        std::io::stdout().flush()?;
    }
    runtime.block_on(host.ep.close());
    Ok(())
}
