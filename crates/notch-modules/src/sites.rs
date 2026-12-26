//! Bounded website observations and authenticated relay. The website owns repair leases.
use crate::{
    captcha::{id, text},
    Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
pub const THREAD: &str = "01a18141-5081-7902-bc09-fbab43998cf5";
pub const SITE_LIMIT: usize = 512;
pub const HISTORY_LIMIT: usize = 128;
pub const SITE_STATES: &[&str] = &[
    "healthy",
    "degraded",
    "failed",
    "waiting_verification",
    "paused",
    "unknown",
    "scheduled",
    "backoff",
];
pub const REPAIR_STATES: &[&str] = &[
    "queued",
    "claimed",
    "dispatched",
    "running",
    "validating",
    "succeeded",
    "failed",
    "blocked",
    "not_started",
    "timed_out",
    "cancelled",
];
const COMPONENTS: &[&str] = &[
    "access",
    "fetch",
    "parse",
    "ingest",
    "attachment",
    "scheduler",
    "platform",
];
pub fn terminal(state: &str) -> bool {
    [
        "succeeded",
        "failed",
        "blocked",
        "not_started",
        "timed_out",
        "cancelled",
    ]
    .contains(&state)
}
fn number(v: &Value, key: &str, min: u64, max: u64) -> Result<u64> {
    v[key]
        .as_u64()
        .filter(|n| *n >= min && *n <= max)
        .ok_or_else(|| "server_ops_invalid".into())
}
fn choice(v: &Value, key: &str, allowed: &[&str]) -> Result<String> {
    let s = text(v, key, 64)?;
    if !allowed.contains(&s.as_str()) {
        return Err("server_ops_invalid".into());
    }
    Ok(s)
}
fn date(v: &Value, key: &str, optional: bool) -> Result<Value> {
    if optional && v[key].is_null() {
        return Ok(Value::Null);
    }
    let s = text(v, key, 20)?;
    let Ok(mut timestamp) = <[u8; 20]>::try_from(s.as_bytes()) else {
        return Err("server_ops_invalid".into());
    };
    if !matches!(timestamp[10], b'T' | b't' | b' ') || timestamp[19] != b'Z' {
        return Err("server_ops_invalid".into());
    }
    // Preserve legacy second-60 timestamps. We validate the clock and date and store the source text.
    if &timestamp[17..19] == b"60" {
        timestamp[17..19].copy_from_slice(b"59");
    }
    let timestamp = std::str::from_utf8(&timestamp)?;
    if OffsetDateTime::parse(timestamp, &Rfc3339).is_err() {
        return Err("server_ops_invalid".into());
    }
    Ok(json!(s))
}
fn nullable_number(v: &Value, key: &str, min: u64, max: u64) -> Result<Value> {
    if v[key].is_null() {
        Ok(Value::Null)
    } else {
        Ok(json!(number(v, key, min, max)?))
    }
}
fn optional_text(v: &Value, key: &str, max: usize) -> Result<Value> {
    if v[key].is_null() || v[key] == "" {
        Ok(Value::Null)
    } else {
        Ok(json!(text(v, key, max)?))
    }
}
fn identity(v: &Value) -> Result<Value> {
    Ok(
        json!({"site_id":id(v,"site_id")?,"name":text(v,"name",128)?,"kind":choice(v,"kind",&["platform","source"] )?,"enabled":v["enabled"].as_bool().ok_or("server_ops_invalid")?}),
    )
}
fn status(v: &Value) -> Result<Value> {
    let mut r = json!({"site_id":id(v,"site_id")?,"sequence":number(v,"sequence",1,9_007_199_254_740_991)?,"status":choice(v,"status",SITE_STATES)?,"component":choice(v,"component",COMPONENTS)?,"reason_code":id(v,"reason_code")?,"reason_text":text(v,"reason_text",512)?,"stale_after_seconds":number(v,"stale_after_seconds",30,604800)?,"consecutive_failures":number(v,"consecutive_failures",0,1_000_000)?});
    for key in [
        "observed_at",
        "last_success_at",
        "next_expected_at",
        "last_data_change_at",
    ] {
        r[key] = date(v, key, key != "observed_at")?;
    }
    for (key, min, max) in [
        ("http_status", 100, 599),
        ("latency_ms", 0, 86_400_000),
        ("item_count", 0, 9_007_199_254_740_991),
    ] {
        r[key] = nullable_number(v, key, min, max)?;
    }
    Ok(r)
}
fn incident(v: &Value) -> Result<Value> {
    Ok(
        json!({"incident_id":id(v,"incident_id")?,"revision":number(v,"revision",1,9_007_199_254_740_991)?,"site_id":id(v,"site_id")?,"component":choice(v,"component",COMPONENTS)?,"severity":choice(v,"severity",&["warning","error","critical"] )?,"event":choice(v,"event",&["open","update","resolved"] )?,"reason_code":id(v,"reason_code")?,"reason_text":text(v,"reason_text",512)?,"opened_at":date(v,"opened_at",false)?,"updated_at":date(v,"updated_at",false)?}),
    )
}
fn repair(v: &Value) -> Result<Value> {
    let mut r = json!({"attempt_id":id(v,"attempt_id")?,"incident_id":id(v,"incident_id")?,"revision":number(v,"revision",1,9_007_199_254_740_991)?,"state":choice(v,"state",REPAIR_STATES)?,"updated_at":date(v,"updated_at",false)?,"reason_code":id(v,"reason_code")?,"summary":text(v,"summary",512)?,"mail_status":choice(v,"mail_status",&["none","pending","provider_accepted","delivered","failed"] )?});
    for key in ["executor_id", "message_id", "turn_id"] {
        r[key] = optional_text(v, key, 128)?;
    }
    Ok(r)
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct SiteBoard {
    pub sequence: u64,
    pub inventory_revision: u64,
    pub sites: BTreeMap<String, Value>,
    pub incidents: BTreeMap<String, Value>,
    pub repairs: BTreeMap<String, Value>,
    pub relay: BTreeMap<String, Relay>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Relay {
    actor: String,
    action: String,
    data: Value,
    created: u64,
    expires: u64,
    result: Option<Value>,
}
fn monotonic(old: Option<&Value>, next: &Value, key: &str) -> Result<bool> {
    if let Some(old) = old {
        if next[key] == old[key] && next == old {
            return Ok(false);
        }
        if next[key].as_u64() <= old[key].as_u64() {
            return Err("server_ops_revision".into());
        }
    }
    Ok(true)
}
impl SiteBoard {
    pub fn snapshot(&self) -> Value {
        if self.inventory_revision == 0 {
            return Value::Null;
        }
        json!({"schema_version":1,"inventory_revision":self.inventory_revision,"inventory_total":self.sites.len(),"sites":self.sites.values().collect::<Vec<_>>(),"incidents":self.incidents.values().collect::<Vec<_>>(),"repairs":self.repairs.values().collect::<Vec<_>>()})
    }
    pub fn publish(&mut self, action: &str, v: &Value) -> Result<Value> {
        if v["schema_version"] != 1 {
            return Err("server_ops_protocol".into());
        }
        match action {
            "site.inventory" => {
                let rev = number(v, "revision", 1, 9_007_199_254_740_991)?;
                let list = v["sites"].as_array().ok_or("server_ops_invalid")?;
                if list.len() > SITE_LIMIT {
                    return Err("server_ops_queue_limit".into());
                }
                let mut next = BTreeMap::new();
                for item in list {
                    let r = identity(item)?;
                    let key = id(&r, "site_id")?;
                    if next.insert(key, r).is_some() {
                        return Err("server_ops_invalid".into());
                    }
                }
                if rev <= self.inventory_revision {
                    let old: BTreeMap<_, _> = self
                        .sites
                        .iter()
                        .map(|(k, v)| Ok((k.clone(), identity(v)?)))
                        .collect::<Result<_>>()?;
                    if rev == self.inventory_revision && old == next {
                        return Ok(json!({"ok":true}));
                    }
                    return Err("server_ops_revision".into());
                }
                for (key, row) in &mut next {
                    if let Some(old) = self.sites.get(key) {
                        for (k, v) in old.as_object().ok_or("server_ops_invalid")? {
                            if !["site_id", "name", "kind", "enabled"].contains(&k.as_str()) {
                                row[k] = v.clone();
                            }
                        }
                    } else {
                        row["status"] = json!("unknown");
                    }
                }
                if self.incidents.values().any(|r| {
                    r["event"] != "resolved"
                        && !next.contains_key(r["site_id"].as_str().unwrap_or(""))
                }) {
                    return Err("server_ops_handled".into());
                }
                self.incidents
                    .retain(|_, r| next.contains_key(r["site_id"].as_str().unwrap_or("")));
                self.repairs.retain(|_, r| {
                    self.incidents
                        .contains_key(r["incident_id"].as_str().unwrap_or(""))
                });
                self.sites = next;
                self.inventory_revision = rev;
            }
            "site.status" => {
                let row = status(v)?;
                let key = id(&row, "site_id")?;
                let current = self.sites.get_mut(&key).ok_or("server_ops_missing")?;
                if current.get("sequence").is_some() {
                    let old = status(current)?;
                    if !monotonic(Some(&old), &row, "sequence")? {
                        return Ok(json!({"ok":true}));
                    }
                }
                for (k, v) in row.as_object().ok_or("server_ops_invalid")? {
                    current[k] = v.clone();
                }
            }
            "incident.report" => {
                let row = incident(v)?;
                let key = id(&row, "incident_id")?;
                if !self.sites.contains_key(&id(&row, "site_id")?) {
                    return Err("server_ops_missing".into());
                }
                if !monotonic(self.incidents.get(&key), &row, "revision")? {
                    return Ok(json!({"ok":true}));
                }
                if !self.incidents.contains_key(&key) && self.incidents.len() >= HISTORY_LIMIT {
                    let remove = self
                        .incidents
                        .iter()
                        .filter(|(_, v)| v["event"] == "resolved")
                        .min_by_key(|(_, v)| v["updated_at"].as_str().unwrap_or(""))
                        .map(|(k, _)| k.clone())
                        .ok_or("server_ops_queue_limit")?;
                    self.incidents.remove(&remove);
                    self.repairs.retain(|_, r| r["incident_id"] != remove);
                }
                self.incidents.insert(key, row);
            }
            "repair.status" => {
                let row = repair(v)?;
                let key = id(&row, "attempt_id")?;
                if !self.incidents.contains_key(&id(&row, "incident_id")?) {
                    return Err("server_ops_missing".into());
                }
                if !monotonic(self.repairs.get(&key), &row, "revision")? {
                    return Ok(json!({"ok":true}));
                }
                if !self.repairs.contains_key(&key) && self.repairs.len() >= HISTORY_LIMIT {
                    let remove = self
                        .repairs
                        .iter()
                        .filter(|(_, v)| terminal(v["state"].as_str().unwrap_or("")))
                        .min_by_key(|(_, v)| v["updated_at"].as_str().unwrap_or(""))
                        .map(|(k, _)| k.clone())
                        .ok_or("server_ops_queue_limit")?;
                    self.repairs.remove(&remove);
                }
                self.repairs.insert(key, row);
            }
            _ => return Err("module_action".into()),
        }
        self.sequence += 1;
        Ok(json!({"ok":true}))
    }
    pub fn enqueue(&mut self, actor: &str, action: &str, v: &Value, now: u64) -> Result<String> {
        let request = id(v, "request_id")?;
        let mut data = json!({"incident_id":id(v,"incident_id")?});
        if !self.incidents.contains_key(&id(v, "incident_id")?) {
            return Err("server_ops_missing".into());
        }
        if action != "repair_request" {
            data["attempt_id"] = json!(id(v, "attempt_id")?);
        }
        if ["repair_heartbeat", "repair_result"].contains(&action) {
            data["lease_id"] = json!(id(v, "lease_id")?);
        }
        match action {
            "repair_request" | "repair_claim" => {}
            "repair_heartbeat" | "repair_result" => {
                data["state"] = json!(choice(
                    v,
                    "state",
                    &[
                        "dispatched",
                        "running",
                        "validating",
                        "not_started",
                        "blocked",
                        "failed",
                        "timed_out",
                        "cancelled"
                    ]
                )?);
                data["reason_code"] = json!(id(v, "reason_code")?);
                data["summary"] = json!(text(v, "summary", 512)?);
                for key in ["message_id", "turn_id"] {
                    data[key] = optional_text(v, key, 128)?;
                }
            }
            _ => return Err("module_action".into()),
        }
        if let Some(old) = self.relay.get(&request) {
            if old.actor == actor && old.action == action && old.data == data {
                return Ok(request);
            }
            return Err("server_ops_revision".into());
        }
        self.relay
            .retain(|_, r| r.expires.saturating_add(120) > now);
        if self.relay.len() >= 64 {
            return Err("server_ops_queue_limit".into());
        }
        self.relay.insert(
            request.clone(),
            Relay {
                actor: actor.into(),
                action: action.into(),
                data,
                created: now,
                expires: now + 30,
                result: None,
            },
        );
        self.sequence += 1;
        Ok(request)
    }
    pub fn wait_request(&self, now: u64) -> Value {
        self.relay.iter().filter(|(_,r)|r.expires>now&&r.result.is_none()).min_by_key(|(_,r)|r.created).map(|(id,r)|json!({"event":"request","request_id":id,"actor":r.actor,"action":r.action,"data":r.data,"expires":r.expires})).unwrap_or_else(||json!({"event":"waiting"}))
    }
    pub fn reply(&mut self, v: &Value, now: u64) -> Result<Value> {
        let key = id(v, "request_id")?;
        let r = self.relay.get_mut(&key).ok_or("server_ops_missing")?;
        if r.expires <= now {
            return Err("server_ops_expired".into());
        }
        let input = &v["result"];
        let accepted = input["accepted"].as_bool().ok_or("server_ops_invalid")?;
        let mut result = json!({"accepted":accepted,"incident_id":id(input,"incident_id")?,"state":choice(input,"state",REPAIR_STATES)?,"reason_code":id(input,"reason_code")?});
        if result["incident_id"] != r.data["incident_id"] {
            return Err("server_ops_invalid".into());
        }
        for key in ["attempt_id", "executor_id"] {
            result[key] = optional_text(input, key, 128)?;
        }
        if accepted
            && (r.action == "repair_claim"
                || (r.action == "repair_heartbeat" && !input["lease_expires"].is_null()))
        {
            if result["executor_id"] != r.actor || result["attempt_id"] != r.data["attempt_id"] {
                return Err("server_ops_not_authorized".into());
            }
            let lease = id(input, "lease_id")?;
            if r.action == "repair_heartbeat" && r.data["lease_id"] != lease {
                return Err("server_ops_not_authorized".into());
            }
            result["lease_id"] = json!(lease);
            result["lease_expires"] = json!(number(input, "lease_expires", now + 1, now + 1200)?);
        }
        if let Some(old) = &r.result {
            if old != &result {
                return Err("server_ops_handled".into());
            }
            return Ok(json!({"ok":true}));
        }
        r.result = Some(result);
        self.sequence += 1;
        Ok(json!({"ok":true}))
    }
    pub fn response(&self, request: &str, actor: &str, now: u64) -> Result<Option<Value>> {
        let r = self.relay.get(request).ok_or("server_ops_missing")?;
        if r.actor != actor {
            return Err("server_ops_not_authorized".into());
        }
        if let Some(v) = &r.result {
            return Ok(Some(v.clone()));
        }
        if r.expires <= now {
            return Err("server_ops_expired".into());
        }
        Ok(None)
    }
}
/// Rebuild the public view through the same allowlist; ignore all unknown/sensitive keys.
pub fn validate_snapshot(v: &Value) -> Result<Value> {
    if v.is_null() {
        return Ok(Value::Null);
    }
    let mut board = SiteBoard::default();
    let sites = v["sites"].as_array().ok_or("server_ops_invalid")?;
    if v["schema_version"] != 1 || v["inventory_total"].as_u64() != Some(sites.len() as u64) {
        return Err("server_ops_invalid".into());
    }
    board.publish(
        "site.inventory",
        &json!({"schema_version":1,"revision":v["inventory_revision"],"sites":sites}),
    )?;
    for row in sites {
        if row.get("sequence").is_some() {
            let mut r = row.clone();
            r["schema_version"] = json!(1);
            board.publish("site.status", &r)?;
        }
    }
    for (key, action) in [
        ("incidents", "incident.report"),
        ("repairs", "repair.status"),
    ] {
        let rows = v[key].as_array().ok_or("server_ops_invalid")?;
        if rows.len() > HISTORY_LIMIT {
            return Err("server_ops_queue_limit".into());
        }
        for row in rows {
            let mut r = row.clone();
            r["schema_version"] = json!(1);
            board.publish(action, &r)?;
        }
    }
    Ok(board.snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn inventory(rev: u64) -> Value {
        json!({"schema_version":1,"revision":rev,"sites":[{"site_id":"site-a","name":"测试站点","kind":"source","enabled":true}]})
    }
    fn sample(seq: u64) -> Value {
        json!({"schema_version":1,"site_id":"site-a","sequence":seq,"status":"scheduled","component":"scheduler","reason_code":"not_due","reason_text":"等待调度","observed_at":"2026-11-10T01:00:00Z","stale_after_seconds":60,"consecutive_failures":0})
    }
    fn event(id: &str) -> Value {
        json!({"schema_version":1,"incident_id":id,"revision":1,"site_id":"site-a","component":"fetch","severity":"error","event":"open","reason_code":"fetch_failed","reason_text":"测试故障","opened_at":"2026-11-10T01:00:00Z","updated_at":"2026-11-10T01:00:00Z"})
    }
    #[test]
    fn inventory_is_complete_atomic_and_monotonic() -> Result<()> {
        let mut b = SiteBoard::default();
        b.publish("site.inventory", &inventory(1))?;
        b.publish("site.status", &sample(1))?;
        let snap = b.snapshot();
        b.publish("site.status", &sample(1))?;
        assert_eq!(b.snapshot(), snap);
        let mut bad = sample(1);
        bad["status"] = json!("failed");
        assert!(b.publish("site.status", &bad).is_err());
        assert_eq!(b.snapshot(), snap);
        let mut too_many = inventory(2);
        too_many["sites"] = json!((0..513)
            .map(|i| json!({"site_id":format!("s-{i}"),"name":"站","kind":"source","enabled":true}))
            .collect::<Vec<_>>());
        assert!(b.publish("site.inventory", &too_many).is_err());
        assert_eq!(b.snapshot(), snap);
        let mut duplicate = inventory(2);
        duplicate["sites"] = json!([inventory(1)["sites"][0], inventory(1)["sites"][0]]);
        assert!(b.publish("site.inventory", &duplicate).is_err());
        assert_eq!(validate_snapshot(&snap)?, snap);
        Ok(())
    }
    #[test]
    fn active_events_cannot_be_silently_dropped() -> Result<()> {
        let mut b = SiteBoard::default();
        b.publish("site.inventory", &inventory(1))?;
        for n in 0..128 {
            b.publish("incident.report", &event(&format!("incident-{n}")))?;
        }
        assert!(b.publish("incident.report", &event("overflow")).is_err());
        assert!(b
            .publish(
                "site.inventory",
                &json!({"schema_version":1,"revision":2,"sites":[]})
            )
            .is_err());
        let mut resolved = event("incident-0");
        resolved["revision"] = json!(2);
        resolved["event"] = json!("resolved");
        b.publish("incident.report", &resolved)?;
        b.publish("incident.report", &event("overflow"))?;
        assert_eq!(b.incidents.len(), 128);
        assert!(!b.incidents.contains_key("incident-0"));
        Ok(())
    }
    #[test]
    fn relay_binds_actor_and_lease_and_never_exposes_commands() -> Result<()> {
        let mut b = SiteBoard::default();
        b.publish("site.inventory", &inventory(1))?;
        b.publish("incident.report", &event("incident-1"))?;
        let data = json!({"request_id":"req-1","incident_id":"incident-1","attempt_id":"attempt-1","actor":"SPOOF","command":"SECRET"});
        b.enqueue("trusted-device", "repair_claim", &data, 100)?;
        assert_eq!(
            b.enqueue("trusted-device", "repair_claim", &data, 101)?,
            "req-1"
        );
        assert!(b.enqueue("other", "repair_claim", &data, 101).is_err());
        let q = b.wait_request(101);
        assert_eq!(q["actor"], "trusted-device");
        assert!(!q.to_string().contains("SECRET"));
        let mut reply = json!({"request_id":"req-1","result":{"accepted":true,"incident_id":"incident-1","attempt_id":"attempt-1","state":"claimed","executor_id":"other","lease_id":"SECRET-LEASE","lease_expires":150,"reason_code":"claimed"}});
        assert!(b.reply(&reply, 102).is_err());
        reply["result"]["executor_id"] = json!("trusted-device");
        b.reply(&reply, 102)?;
        assert!(b.response("req-1", "other", 103).is_err());
        assert_eq!(
            b.response("req-1", "trusted-device", 103)?
                .ok_or("missing")?["lease_id"],
            "SECRET-LEASE"
        );
        assert!(!b.snapshot().to_string().contains("SECRET"));
        let restored: SiteBoard = serde_json::from_value(serde_json::to_value(&b)?)?;
        assert!(restored.response("req-1", "trusted-device", 104)?.is_some());
        assert!(b.enqueue("trusted-device","repair_result",&json!({"request_id":"r2","incident_id":"incident-1","attempt_id":"attempt-1","lease_id":"SECRET-LEASE","state":"succeeded","reason_code":"ok","summary":"fake"}),104).is_err());
        Ok(())
    }
    #[test]
    fn dates_states_and_unknown_fields_are_checked() -> Result<()> {
        let mut b = SiteBoard::default();
        b.publish("site.inventory", &inventory(1))?;
        let mut s = sample(1);
        s["observed_at"] = json!("2026-02-31T01:00:00Z");
        assert!(b.publish("site.status", &s).is_err());
        s["observed_at"] = json!("2026-02-28X01:00:00Z");
        assert!(b.publish("site.status", &s).is_err());
        s["observed_at"] = json!("2026-02-28T01:00:00.001Z");
        assert!(b.publish("site.status", &s).is_err());
        s = sample(1);
        s["observed_at"] = json!("2026-02-28 01:00:60Z");
        s["cookie"] = json!("SECRET");
        b.publish("site.status", &s)?;
        assert_eq!(b.sites["site-a"]["observed_at"], s["observed_at"]);
        assert!(!b.snapshot().to_string().contains("SECRET"));
        let mut raw = b.snapshot();
        raw["inventory_total"] = json!(10);
        assert!(validate_snapshot(&raw).is_err());
        Ok(())
    }
}
