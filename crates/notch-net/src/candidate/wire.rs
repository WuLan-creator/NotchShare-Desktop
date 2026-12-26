use super::*;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
pub const MAX_JSON: usize = 4 * 1024 * 1024;
pub async fn read<R: AsyncRead + Unpin>(r: &mut R) -> Result<Value> {
    read_limit(r, MAX_JSON).await
}
pub async fn read_limit<R: AsyncRead + Unpin>(r: &mut R, limit: usize) -> Result<Value> {
    let n = r.read_u32().await? as usize;
    if n == 0 || n > limit {
        return Err("message_limit".into());
    }
    let mut b = vec![0; n];
    r.read_exact(&mut b).await?;
    Ok(serde_json::from_slice(&b)?)
}
pub async fn write<W: AsyncWrite + Unpin>(w: &mut W, v: &Value) -> Result<()> {
    let b = serde_json::to_vec(v)?;
    if b.len() > MAX_JSON {
        return Err("message_limit".into());
    }
    w.write_u32(b.len() as u32).await?;
    w.write_all(&b).await?;
    w.flush().await?;
    Ok(())
}
