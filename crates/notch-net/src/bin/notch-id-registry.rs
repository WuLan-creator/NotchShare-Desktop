//! Optional independent registry. Start only by explicit operator request.
#[path = "../short_id_server.rs"]
mod server;
use iroh::{endpoint::presets, Endpoint};
use notch_net::short_id::{Result, ALPN};
use std::path::PathBuf;

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        // Never print input frames, authorization data, paths or peer identifiers on errors.
        let _ = e;
        eprintln!("registry_command_failed");
        std::process::exit(1);
    }
}

async fn run() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let op = args.next().ok_or("usage")?;
    let root = PathBuf::from(args.next().ok_or("usage")?);
    if !root.is_absolute() {
        return Err("absolute_state_directory_required".into());
    }
    let arg = args.next();
    if args.next().is_some() {
        return Err("usage".into());
    }
    match (op.as_str(), arg) {
        ("init", None) => println!("{}", server::initialize(&root)?),
        ("revoke", Some(key)) => server::Store::open(&root)?.admin_revoke(key.parse()?)?,
        ("serve", None) => {
            let store = server::Store::open(&root)?;
            let ep = Endpoint::builder(presets::N0)
                .secret_key(server::identity(&root)?)
                .alpns(vec![ALPN.to_vec()])
                .bind()
                .await?;
            server::serve(ep, store, tokio::signal::ctrl_c()).await?;
        }
        _ => return Err("usage".into()),
    }
    Ok(())
}
