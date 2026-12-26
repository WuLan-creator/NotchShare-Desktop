//! M0 engine contract. An unknown measurement is never equivalent to support.
use std::{future::Future, pin::Pin};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Platform {
    Windows,
    Linux,
    Macos,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DeviceRole {
    Host,
    Controller,
    Full,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AuthMode {
    CertificatePairing,
    TemporaryPassword,
    PersistentSecret,
    ManualOnly,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Observation<T> {
    NotMeasured,
    Measured { value: T, evidence_id: String },
}
impl<T> Observation<T> {
    pub fn measured(value: T, evidence_id: String) -> Result<Self, ContractError> {
        if evidence_id.trim().is_empty() {
            return Err(ContractError::EvidenceRequired);
        }
        Ok(Self::Measured { value, evidence_id })
    }
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContractError {
    EvidenceRequired,
    Unsupported,
    EngineFailure(String),
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevokeSemantics {
    pub per_device_credentials: Observation<bool>,
    pub single_device_revoke: Observation<bool>,
    pub revoke_affects_others: Observation<bool>,
    pub revoke_ends_active_session: Observation<bool>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EngineCapabilities {
    pub platform: Platform,
    pub host: Observation<bool>,
    pub controller: Observation<bool>,
    pub auth_modes: Observation<Vec<AuthMode>>,
    pub revoke: RevokeSemantics,
    pub unattended: Observation<bool>,
    pub login_screen: Observation<bool>,
    pub after_reboot: Observation<bool>,
    pub hw_encode: Observation<Vec<String>>,
    pub hw_decode: Observation<Vec<String>>,
    pub cli_connect: Observation<bool>,
}
impl EngineCapabilities {
    pub fn unmeasured(platform: Platform) -> Self {
        Self {
            platform,
            host: Observation::NotMeasured,
            controller: Observation::NotMeasured,
            auth_modes: Observation::NotMeasured,
            revoke: RevokeSemantics {
                per_device_credentials: Observation::NotMeasured,
                single_device_revoke: Observation::NotMeasured,
                revoke_affects_others: Observation::NotMeasured,
                revoke_ends_active_session: Observation::NotMeasured,
            },
            unattended: Observation::NotMeasured,
            login_screen: Observation::NotMeasured,
            after_reboot: Observation::NotMeasured,
            hw_encode: Observation::NotMeasured,
            hw_decode: Observation::NotMeasured,
            cli_connect: Observation::NotMeasured,
        }
    }
    pub fn permits(&self, auth: &AuthMode) -> bool {
        matches!(&self.auth_modes, Observation::Measured { value, evidence_id }
            if !evidence_id.trim().is_empty() && value.contains(auth))
    }
}
pub type EngineResult<'a, T> = Pin<Box<dyn Future<Output = Result<T, ContractError>> + Send + 'a>>;

/// M0 only specifies probing; installation/authorization methods require M0 data.
pub trait RemoteEngine: Send + Sync {
    fn id(&self) -> &'static str;
    fn probe(&self) -> EngineResult<'_, EngineCapabilities>;
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unmeasured_engine_cannot_authorize() {
        let caps = EngineCapabilities::unmeasured(Platform::Linux);
        assert!(!caps.permits(&AuthMode::PersistentSecret));
        assert_eq!(caps.host, Observation::NotMeasured);
        assert_eq!(caps.revoke.single_device_revoke, Observation::NotMeasured);
    }
    #[test]
    fn evidence_is_required() {
        assert_eq!(
            Observation::measured(true, "  ".into()),
            Err(ContractError::EvidenceRequired)
        );
    }
    #[test]
    fn only_observed_auth_modes_are_permitted() {
        let mut caps = EngineCapabilities::unmeasured(Platform::Windows);
        caps.auth_modes = Observation::Measured {
            value: vec![AuthMode::PersistentSecret],
            evidence_id: "m0-c-01".into(),
        };
        assert!(caps.permits(&AuthMode::PersistentSecret));
        assert!(!caps.permits(&AuthMode::TemporaryPassword));
    }
}
