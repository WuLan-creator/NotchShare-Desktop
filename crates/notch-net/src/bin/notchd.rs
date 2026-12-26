//! User-level candidate core; bootstrap secrets arrive only on private stdin.
use notch_net::candidate::{Core, Result};
use serde_json::Value;
use std::{
    io::{BufRead, Read},
    path::PathBuf,
};
#[tokio::main]
async fn main() {
    if run().await.is_err() {
        eprintln!("candidate_core_start_failed");
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let get = |flag: &str| -> Result<String> {
        let i = args
            .iter()
            .position(|x| x == flag)
            .ok_or("missing_argument")?;
        Ok(args.get(i + 1).ok_or("missing_argument")?.clone())
    };
    let root = PathBuf::from(get("--data-dir")?);
    let ipc = get("--ipc-path")?;
    let name = get("--name")?;
    if !root.is_absolute() {
        return Err("absolute_data_dir_required".into());
    }
    let mut boot = String::new();
    std::io::stdin().lock().take(4096).read_line(&mut boot)?;
    let boot: Value = serde_json::from_str(&boot)?;
    let key: Vec<u8> = serde_json::from_value(boot["key"].clone())?;
    let key: [u8; 32] = key.try_into().map_err(|_| "invalid_key_length")?;
    let token = boot["ipc_token"]
        .as_str()
        .ok_or("missing_token")?
        .to_owned();
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid_token".into());
    }
    let direct = std::env::var("NOTCH_TEST_MODE").as_deref() == Ok("1") && boot["direct"] == true;
    let core = Core::start(root, name, key, token, direct).await?;
    println!("{{\"event\":\"core_started\",\"version\":1}}");
    core.serve(ipc).await
}
