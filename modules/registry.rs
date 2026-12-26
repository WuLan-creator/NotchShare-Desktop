//! Builtin factories live beside the manifests, not in core RPC routing.
use iroh::Endpoint;
use notch_modules::{Registry, Result};
use std::sync::Arc;
pub fn register(registry: &mut Registry, endpoint: Endpoint, name: String) -> Result<()> {
    registry.register(Arc::new(crate::server_ops_client::ServerOps::new(
        endpoint, name,
    )?))
}
