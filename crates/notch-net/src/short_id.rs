//! Optional peer discovery. Nothing here authenticates or pairs users.
use iroh::{Endpoint, EndpointAddr, EndpointId};
use std::{error::Error, time::Duration};
use tokio::time::timeout;

pub type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
pub const ALPN: &[u8] = b"notchshare/short-id/1";
const REGISTER: u8 = 1;
const PUBLISH: u8 = 2;
const HIDE: u8 = 3;
const LOOKUP: u8 = 4;
const REVOKE: u8 = 5;
const OK: u8 = 0;
const DENIED: u8 = 1;
const BUSY: u8 = 2;

fn number(data: &[u8]) -> Result<&str> {
    if data.len() != 9 || !data.iter().all(u8::is_ascii_digit) {
        return Err("registry_invalid_id".into());
    }
    Ok(std::str::from_utf8(data)?)
}

#[derive(Clone)]
pub struct RegistryClient {
    addr: EndpointAddr,
}

impl RegistryClient {
    /// No built-in service. Never read a URL, invitation or arbitrary relay from this setting.
    pub fn from_env() -> Result<Option<Self>> {
        match std::env::var("NOTCH_SHORT_ID_REGISTRY") {
            Ok(s) => {
                let id: EndpointId = s.parse().map_err(|_| "registry_invalid_config")?;
                Ok(Some(Self::pinned(EndpointAddr::new(id))))
            }
            Err(std::env::VarError::NotPresent) => Ok(None),
            _ => Err("registry_invalid_config".into()),
        }
    }

    /// Address hints must come from trusted local configuration.
    pub fn pinned(addr: EndpointAddr) -> Self {
        Self { addr }
    }

    async fn call(&self, ep: &Endpoint, verb: u8, id: Option<&str>) -> Result<Vec<u8>> {
        let mut query = vec![verb];
        if let Some(s) = id {
            query.extend_from_slice(number(s.as_bytes())?.as_bytes());
        }
        timeout(Duration::from_secs(8), async {
            let conn = ep
                .connect(self.addr.clone(), ALPN)
                .await
                .map_err(|_| "registry_offline")?;
            if conn.remote_id() != self.addr.id || conn.alpn() != ALPN {
                return Err("registry_identity".into());
            }
            let (mut tx, mut rx) = conn.open_bi().await?;
            tx.write_all(&query).await?;
            tx.finish()?;
            let result = rx.read_to_end(33).await?;
            match result.split_first() {
                Some((&OK, body)) => Ok(body.to_vec()),
                Some((&BUSY, [])) => Err("registry_busy".into()),
                Some((&DENIED, [])) => Err("registry_unavailable".into()),
                _ => Err("registry_invalid_reply".into()),
            }
        })
        .await
        .map_err(|_| "registry_timeout")?
    }

    pub async fn register(&self, ep: &Endpoint, preferred: &str) -> Result<String> {
        Ok(number(&self.call(ep, REGISTER, Some(preferred)).await?)?.to_owned())
    }
    pub async fn lookup(&self, ep: &Endpoint, id: &str) -> Result<EndpointAddr> {
        let key: [u8; 32] = self
            .call(ep, LOOKUP, Some(id))
            .await?
            .try_into()
            .map_err(|_| "registry_invalid_reply")?;
        Ok(EndpointAddr::new(
            EndpointId::from_bytes(&key).map_err(|_| "registry_invalid_reply")?,
        ))
    }
    async fn empty(&self, ep: &Endpoint, op: u8) -> Result<()> {
        if !self.call(ep, op, None).await?.is_empty() {
            return Err("registry_invalid_reply".into());
        }
        Ok(())
    }
    pub async fn publish(&self, ep: &Endpoint) -> Result<()> {
        self.empty(ep, PUBLISH).await
    }
    pub async fn hide(&self, ep: &Endpoint) -> Result<()> {
        self.empty(ep, HIDE).await
    }
    pub async fn revoke(&self, ep: &Endpoint) -> Result<()> {
        self.empty(ep, REVOKE).await
    }
}
