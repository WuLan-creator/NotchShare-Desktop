//! M0 tunnel framing and permission checks, shared with the embedded iroh probe.
use std::net::{Ipv4Addr, SocketAddr};
pub mod candidate;
pub mod host;
pub mod host_bridge;
#[path = "../../../modules/registry.rs"]
pub(crate) mod module_registry;
#[path = "../../../modules/server-ops/src/lib.rs"]
pub mod server_ops_client;
pub mod short_id;
pub const ALPN: &[u8] = b"notchshare/1/tunnel";
pub const HEADER_SIZE: usize = 6;

pub fn header(port: u16) -> [u8; HEADER_SIZE] {
    let [a, b] = port.to_be_bytes();
    [b'N', b'S', 1, 0, a, b]
}
pub fn target(bytes: &[u8], allowed: &[u16]) -> Result<SocketAddr, &'static str> {
    if bytes.len() < HEADER_SIZE || bytes[..4] != [b'N', b'S', 1, 0] {
        return Err("invalid_tunnel_header");
    }
    let port = u16::from_be_bytes([bytes[4], bytes[5]]);
    if port == 0 || !allowed.contains(&port) {
        return Err("engine_port_not_authorized");
    }
    Ok((Ipv4Addr::LOCALHOST, port).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_configured_engine_port_is_accepted() {
        assert!(target(&header(22), &[9001]).is_err());
        assert_eq!(
            target(&header(9001), &[9001]),
            Ok(([127, 0, 0, 1], 9001).into())
        );
    }
    #[test]
    fn malformed_and_zero_headers_are_rejected() {
        assert!(target(&[], &[9001]).is_err());
        assert!(target(&[0; HEADER_SIZE], &[9001]).is_err());
        assert!(target(&header(0), &[0]).is_err());
    }
}
