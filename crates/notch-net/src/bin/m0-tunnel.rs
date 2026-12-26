//! Explicitly started M0 evaluation tool, not a production service.
use iroh::{
    endpoint::{presets, Connection, QuicTransportConfig},
    Endpoint, EndpointAddr, RelayMap, RelayMode, SecretKey,
};
use notch_net::{header, target, ALPN, HEADER_SIZE};
use serde::Deserialize;
use std::{error::Error, fs, io::Write, net::Ipv4Addr, path::Path, sync::Arc, time::Duration};
use tokio::{
    io::AsyncWriteExt,
    net::{TcpListener, TcpStream, UdpSocket},
    task::JoinSet,
    time::timeout,
};

type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
#[derive(Deserialize)]
struct Config {
    key_file: String,
    peer_id: String,
    ready_file: String,
    mode: String,
    duration_seconds: u64,
    tcp_port: u16,
    udp_port: u16,
    remote_addr_file: Option<String>,
    #[serde(default)]
    disable_gso: bool,
    relay_region: Option<String>,
}

fn key(path: &str) -> Result<SecretKey> {
    let bytes: [u8; 32] = fs::read(path)?
        .try_into()
        .map_err(|_| "invalid_key_length")?;
    Ok(SecretKey::from_bytes(&bytes))
}
fn keygen(path: &str) -> Result<()> {
    let secret = SecretKey::from_bytes(&rand::random());
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(&secret.to_bytes())?;
    f.sync_all()?;
    fs::write(format!("{path}.pub"), secret.public().to_string())?;
    println!("key_created");
    Ok(())
}
async fn endpoint(cfg: &Config) -> Result<Endpoint> {
    let builder = if cfg.mode == "direct" {
        Endpoint::builder(presets::Minimal)
    } else if cfg.mode == "auto" || cfg.mode == "relay" {
        Endpoint::builder(presets::N0)
    } else {
        return Err("mode_must_be_direct_auto_or_relay".into());
    };
    let mut builder = builder
        .secret_key(key(&cfg.key_file)?)
        .alpns(vec![ALPN.to_vec()]);
    if let Some(region) = &cfg.relay_region {
        if cfg.mode == "direct" {
            return Err("relay_region_requires_auto_or_relay_mode".into());
        }
        let relay = match region.as_str() {
            "apac" => iroh::defaults::prod::default_ap_relay(),
            "eu" => iroh::defaults::prod::default_eu_relay(),
            "us-east" => iroh::defaults::prod::default_na_east_relay(),
            "us-west" => iroh::defaults::prod::default_na_west_relay(),
            _ => return Err("unknown_official_relay_region".into()),
        };
        builder = builder.relay_mode(RelayMode::Custom(RelayMap::from_iter([relay])));
    }
    if cfg.disable_gso {
        builder = builder.transport_config(
            QuicTransportConfig::builder()
                .enable_segmentation_offload(false)
                .build(),
        );
        eprintln!("diagnostic_transport_mode:gso_disabled");
    }
    if cfg.mode == "relay" {
        builder = builder.clear_ip_transports();
    }
    Ok(builder.bind().await?)
}
fn save(cfg: &Config, value: serde_json::Value) -> Result<()> {
    let p = Path::new(&cfg.ready_file);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = p.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&value)?)?;
    // Ready files are replaced only within this probe's private directory.
    if p.exists() {
        fs::remove_file(p)?;
    }
    fs::rename(tmp, p)?;
    Ok(())
}
async fn bridge(
    socket: TcpStream,
    mut send: iroh::endpoint::SendStream,
    mut recv: iroh::endpoint::RecvStream,
) -> Result<()> {
    socket.set_nodelay(true)?;
    let (mut rd, mut wr) = socket.into_split();
    let up = async {
        let bytes = tokio::io::copy(&mut rd, &mut send).await?;
        eprintln!("tcp_to_quic_eof bytes={bytes}");
        send.finish()?;
        Ok::<(), Box<dyn Error + Send + Sync>>(())
    };
    let down = async {
        let bytes = tokio::io::copy(&mut recv, &mut wr).await?;
        eprintln!("quic_to_tcp_eof bytes={bytes}");
        wr.shutdown().await?;
        Ok::<(), Box<dyn Error + Send + Sync>>(())
    };
    tokio::try_join!(up, down)?;
    Ok(())
}
fn report_path(conn: &Connection) {
    for p in conn.paths().iter().filter(|p| p.is_selected()) {
        println!(
            "{{\"event\":\"path\",\"kind\":\"{}\",\"rtt_us\":{}}}",
            if p.is_ip() {
                "direct"
            } else if p.is_relay() {
                "relay"
            } else {
                "other"
            },
            p.rtt().as_micros()
        );
    }
}
async fn host_connection(conn: Connection, cfg: Arc<Config>) -> Result<()> {
    if conn.remote_id().to_string() != cfg.peer_id {
        conn.close(1u32.into(), b"unauthorized");
        return Err("peer_not_authorized".into());
    }
    conn.set_max_concurrent_bi_streams(32u32.into());
    let udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    if cfg.udp_port != 0 {
        udp.connect((Ipv4Addr::LOCALHOST, cfg.udp_port)).await?;
    }
    let mut buf = vec![0u8; 65536];
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
            stream=conn.accept_bi()=>{
                let (send,mut recv)=stream?; let port=cfg.tcp_port;
                if tasks.len()>=32 { return Err("stream_limit".into()); }
                tasks.spawn(async move {
                    let mut bytes=[0u8;HEADER_SIZE]; timeout(Duration::from_secs(5),recv.read_exact(&mut bytes)).await??;
                    let dest=target(&bytes,&[port])?;
                    let socket=timeout(Duration::from_secs(5),TcpStream::connect(dest)).await??;
                    eprintln!("host_tcp_target_connected");
                    bridge(socket,send,recv).await
                });
            }
            packet=conn.read_datagram()=>{
                let packet=packet?;
                let dest=target(&packet,&[cfg.udp_port])?;
                if dest.port()!=cfg.udp_port {return Err("udp_port_not_authorized".into());}
                udp.send(&packet[HEADER_SIZE..]).await?;
            }
            packet=udp.recv(&mut buf),if cfg.udp_port!=0=>{
                let n=packet?;
                if conn.send_datagram(buf[..n].to_vec().into()).is_err(){eprintln!("udp_datagram_rejected_or_too_large");}
            }
            done=tasks.join_next(),if !tasks.is_empty()=>{
                match done { Some(Ok(Ok(())))=>{},Some(Ok(Err(e)))=>eprintln!("stream_error:{e}"),Some(Err(e))=>eprintln!("stream_task_error:{e}"),None=>{} }
            }
        }
    }
}
async fn host(cfg: Arc<Config>, ep: Endpoint) -> Result<()> {
    if cfg.mode != "direct" {
        timeout(Duration::from_secs(30), ep.online()).await?;
    }
    save(
        &cfg,
        serde_json::json!({"status":"ready","addr":ep.addr(),"mode":cfg.mode}),
    )?;
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
            incoming=ep.accept()=>{
                let incoming=incoming.ok_or("endpoint_closed")?;
                if tasks.len()>=4 {incoming.refuse();continue;}
                let cfg=cfg.clone();tasks.spawn(async move {let conn=timeout(Duration::from_secs(10),incoming).await??;host_connection(conn,cfg).await});
            }
            done=tasks.join_next(),if !tasks.is_empty()=>{
                match done {Some(Ok(Ok(())))=>{},Some(Ok(Err(e)))=>eprintln!("connection_error:{e}"),Some(Err(e))=>eprintln!("connection_task_error:{e}"),None=>{}}
            }
        }
    }
}
async fn client(cfg: Arc<Config>, ep: Endpoint) -> Result<()> {
    let file = cfg
        .remote_addr_file
        .as_ref()
        .ok_or("remote_addr_file_required")?;
    let v: serde_json::Value = serde_json::from_slice(&fs::read(file)?)?;
    let addr: EndpointAddr = serde_json::from_value(v["addr"].clone())?;
    let conn = timeout(Duration::from_secs(30), ep.connect(addr, ALPN)).await??;
    if conn.remote_id().to_string() != cfg.peer_id {
        return Err("peer_not_authorized".into());
    }
    let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    save(
        &cfg,
        serde_json::json!({"status":"ready","tcp":tcp.local_addr()?,"udp":udp.local_addr()?}),
    )?;
    let mut buf = vec![0u8; 65536];
    let mut udp_peer = None;
    let mut tasks = JoinSet::new();
    let mut path_timer = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            socket=tcp.accept()=>{
                let (socket,_)=socket?; let conn=conn.clone();let port=cfg.tcp_port;
                if tasks.len()>=32 {drop(socket);continue;}
                eprintln!("client_tcp_forward_accepted");
                tasks.spawn(async move {let (mut send,recv)=conn.open_bi().await?;send.write_all(&header(port)).await?;eprintln!("client_quic_stream_opened");bridge(socket,send,recv).await});
            }
            packet=udp.recv_from(&mut buf)=>{
                let (n,peer)=packet?;
                if let Some(existing)=udp_peer {if existing!=peer{continue;}}
                udp_peer=Some(peer);
                let mut bytes=header(cfg.udp_port).to_vec();bytes.extend_from_slice(&buf[..n]);
                if conn.send_datagram(bytes.into()).is_err(){eprintln!("udp_datagram_rejected_or_too_large");}
            }
            packet=conn.read_datagram()=>{let packet=packet?;if let Some(peer)=udp_peer{udp.send_to(&packet,peer).await?;}}
            _=path_timer.tick()=>{report_path(&conn);}
            done=tasks.join_next(),if !tasks.is_empty()=>{
                match done {Some(Ok(Ok(())))=>{},Some(Ok(Err(e)))=>eprintln!("stream_error:{e}"),Some(Err(e))=>eprintln!("stream_task_error:{e}"),None=>{}}
            }
        }
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 3 {
        return Err("usage: m0-tunnel keygen|host|client <key-file|config-file>".into());
    }
    if args[1] == "keygen" {
        return keygen(&args[2]);
    }
    let cfg: Arc<Config> = Arc::new(serde_json::from_slice(&fs::read(&args[2])?)?);
    if cfg.duration_seconds == 0 || cfg.duration_seconds > 3600 {
        return Err("duration_must_be_1_to_3600_seconds".into());
    }
    let ep = endpoint(&cfg).await?;
    let keep = ep.clone();
    let work = async {
        if args[1] == "host" {
            host(cfg.clone(), ep).await
        } else if args[1] == "client" {
            client(cfg.clone(), ep).await
        } else {
            Err("unknown_command".into())
        }
    };
    tokio::select! {r=work=>{keep.close().await;r},_=tokio::time::sleep(Duration::from_secs(cfg.duration_seconds))=>{keep.close().await;Ok(())},r=tokio::signal::ctrl_c()=>{r?;keep.close().await;Ok(())}}
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn repeated_server_first_bulk_preserves_client_reply_after_half_close() -> Result<()> {
        let server = Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")?
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        let client = Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")?
            .bind()
            .await?;
        let work = async {
            let (server_conn, client_conn) = tokio::try_join!(
                async {
                    let incoming = server.accept().await.ok_or("missing_incoming")?;
                    Ok::<_, Box<dyn Error + Send + Sync>>(incoming.await?)
                },
                async {
                    Ok::<_, Box<dyn Error + Send + Sync>>(
                        client.connect(server.addr(), ALPN).await?,
                    )
                }
            )?;
            for _ in 0..3 {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
                let mut app = TcpStream::connect(listener.local_addr()?).await?;
                let (socket, _) = listener.accept().await?;
                let (mut send, recv) = client_conn.open_bi().await?;
                send.write_all(&header(12345)).await?;
                let forward = tokio::spawn(bridge(socket, send, recv));
                let conn = server_conn.clone();
                let responder = tokio::spawn(async move {
                    let (mut send, mut recv) = conn.accept_bi().await?;
                    let mut bytes = [0u8; HEADER_SIZE];
                    recv.read_exact(&mut bytes).await?;
                    assert_eq!(target(&bytes, &[12345])?.port(), 12345);
                    send.write_all(&vec![0x5a; 4 * 1024 * 1024]).await?;
                    let mut reply = [0u8; 3];
                    recv.read_exact(&mut reply).await?;
                    assert_eq!(&reply, b"ack");
                    let remaining = recv.read_to_end(16).await?;
                    assert!(remaining.is_empty());
                    send.finish()?;
                    Ok::<_, Box<dyn Error + Send + Sync>>(())
                });
                let mut received = vec![0; 4 * 1024 * 1024];
                app.read_exact(&mut received).await?;
                assert!(received.iter().all(|byte| *byte == 0x5a));
                app.write_all(b"ack").await?;
                app.shutdown().await?;
                let mut eof = [0; 1];
                assert_eq!(app.read(&mut eof).await?, 0);
                responder.await??;
                forward.await??;
            }
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        };
        let result = timeout(Duration::from_secs(15), work).await?;
        client.close().await;
        server.close().await;
        result
    }
}
