//! Captcha content is deliberately not Serialize/Debug. Only explicit UI views
//! expose images, and only the authenticated local producer can consume answers.
use crate::{identifier, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub const WINDOW_SECONDS: u64 = 120;
pub const REFRESH_WAIT_SECONDS: u64 = 120;
pub const REFRESH_OUTCOMES: [&str; 5] = [
    "verified",
    "confirmation_required",
    "no_new_code",
    "request_failed",
    "timed_out",
];
pub const MAX_IMAGE: usize = 256 * 1024;
pub const MAX_PENDING: usize = 8;
pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}
pub fn text(v: &Value, key: &str, max: usize) -> Result<String> {
    let s = v[key].as_str().ok_or("server_ops_invalid")?;
    if s.is_empty() || s.len() > max || s.chars().any(char::is_control) {
        return Err("server_ops_invalid".into());
    }
    Ok(s.to_owned())
}
pub(crate) fn id(v: &Value, key: &str) -> Result<String> {
    let s = text(v, key, 96)?;
    if !identifier(&s) {
        return Err("server_ops_invalid".into());
    }
    Ok(s)
}
pub fn valid_image(mime: &str, encoded: &str) -> Result<()> {
    if encoded.len() > MAX_IMAGE * 4 / 3 + 8 {
        return Err("server_ops_image_limit".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "server_ops_image_invalid")?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE {
        return Err("server_ops_image_limit".into());
    }
    let dimensions = if mime == "image/png"
        && bytes.len() >= 45
        && bytes[..8] == [137, 80, 78, 71, 13, 10, 26, 10]
        && &bytes[12..16] == b"IHDR"
        && &bytes[bytes.len() - 8..bytes.len() - 4] == b"IEND"
    {
        Some((
            u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]),
            u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]),
        ))
    } else if mime == "image/jpeg" && bytes.starts_with(&[0xff, 0xd8]) {
        let mut i = 2;
        let mut size = None;
        while i + 4 <= bytes.len() {
            if bytes[i] != 0xff {
                break;
            }
            let mark = bytes[i + 1];
            if mark == 0xd9 || mark == 0xda {
                break;
            }
            let n = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if n < 2 || i + 2 + n > bytes.len() {
                break;
            }
            if [0xc0, 0xc1, 0xc2].contains(&mark) && n >= 7 {
                size = Some((
                    u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32,
                    u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32,
                ));
                break;
            }
            i += n + 2;
        }
        size
    } else {
        None
    };
    match dimensions {
        Some((w, h))
            if w > 0 && h > 0 && w <= 4096 && h <= 4096 && (w as u64 * h as u64) <= 4_194_304 =>
        {
            Ok(())
        }
        _ => Err("server_ops_image_invalid".into()),
    }
}
#[derive(Clone)]
pub struct Challenge {
    pub id: String,
    pub revision: u64,
    pub job_id: String,
    pub job_name: String,
    pub state: String,
    pub expires: u64,
    pub failures: u8,
    pub auto_allowed: bool,
    pub auto_attempts: u8,
    pub owner: String,
    pub owner_name: String,
    pub updated: u64,
    window_id: Option<String>,
    opened_at: Option<u64>,
    command_until: Option<u64>,
    refresh_outcome: Option<String>,
    refresh_outcome_until: Option<u64>,
    automatic_refresh: bool,
    last_answer_automatic: bool,
    recovering: bool,
    image: Option<(String, String)>,
    answer: Option<String>,
    command: Option<&'static str>,
}
impl Challenge {
    fn active(&self) -> bool {
        !["accepted", "cancelled", "expired"].contains(&self.state.as_str())
    }
    fn clear(&mut self) {
        self.image = None;
        self.answer = None;
        self.command = None;
        self.command_until = None;
    }
    fn view(&self, peer: &str) -> Value {
        let elsewhere = !self.owner.is_empty()
            && self.owner != peer
            && ["submitted", "verifying", "recognizing"].contains(&self.state.as_str());
        let mut v = json!({"id":self.id,"revision":self.revision,"job_id":self.job_id,"job_name":self.job_name,"state":if elsewhere{"handled_elsewhere"}else{&self.state},"expires":self.expires,"failures":self.failures,"handled_by":self.owner_name,"auto_allowed":self.auto_allowed,"auto_attempts":self.auto_attempts});
        v["window_id"] = json!(self.window_id);
        v["opened_at"] = json!(self.opened_at);
        v["window_expires"] = json!(self.expires);
        v["auto_refresh_allowed"] = json!(self.window_id.is_some() && self.last_answer_automatic);
        if let Some(outcome) = &self.refresh_outcome {
            v["refresh_outcome"] = json!(outcome);
            v["refresh_command_until"] = json!(self.refresh_outcome_until);
        }
        if self.state == "refreshed" {
            v["expires"] = json!(self.command_until.unwrap_or(self.expires));
            if !self.automatic_refresh {
                v["refresh_command_until"] = json!(self.command_until);
            }
        }
        if !elsewhere {
            if let Some((mime, image)) = &self.image {
                v["image_mime"] = json!(mime);
                v["image_base64"] = json!(image);
            }
        }
        v
    }
}
#[derive(Clone)]
pub struct Board {
    pub jobs: BTreeMap<String, Value>,
    pub auto_attempts: BTreeMap<String, u8>,
    pub requests: BTreeMap<String, Challenge>,
    pub sequence: u64,
    pub recovery: Value,
    pub failures: BTreeMap<String, u8>,
    pub terminal_jobs: BTreeMap<String, FinishedJob>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct FinishedJob {
    pub updated_at: u64,
    pub state: String,
}
impl Default for Board {
    fn default() -> Self {
        Self {
            jobs: BTreeMap::new(),
            auto_attempts: BTreeMap::new(),
            requests: BTreeMap::new(),
            sequence: 0,
            recovery: json!([]),
            failures: BTreeMap::new(),
            terminal_jobs: BTreeMap::new(),
        }
    }
}
impl Board {
    /// Producer-only progress. Never forwards attachment paths, URLs or credentials.
    pub fn job_status(&mut self, v: &Value, time: u64) -> Result<Value> {
        let job = id(v, "job_id")?;
        let name = text(v, "job_name", 256)?;
        let state = text(v, "state", 32)?;
        if ![
            "queued",
            "running",
            "waiting_verification",
            "expired",
            "completed",
            "failed",
        ]
        .contains(&state.as_str())
        {
            return Err("server_ops_invalid".into());
        }
        if let Some(closed) = self.terminal_jobs.get(&job) {
            if closed.state == state {
                return Ok(json!({"ok":true}));
            }
            return Err("server_ops_job_closed".into());
        }
        if ["completed", "failed"].contains(&state.as_str()) {
            if self.terminal_jobs.len() >= 4096 {
                return Err("server_ops_queue_limit".into());
            }
            self.terminal_jobs.insert(
                job.clone(),
                FinishedJob {
                    updated_at: time,
                    state: state.clone(),
                },
            );
            for r in self.requests.values_mut().filter(|r| r.job_id == job) {
                if r.active() || r.state == "expired" {
                    r.state = "cancelled".into();
                    r.updated = time;
                }
                r.clear();
            }
        }
        if !self.jobs.contains_key(&job) && self.jobs.len() >= 32 {
            let oldest = self
                .jobs
                .iter()
                .min_by_key(|(_, v)| v["updated_at"].as_u64().unwrap_or(0))
                .map(|(id, _)| id.clone());
            if let Some(id) = oldest {
                self.jobs.remove(&id);
            }
        }
        self.jobs.insert(
            job.clone(),
            json!({"job_id":job,"job_name":name,"state":state,"updated_at":time}),
        );
        self.sequence += 1;
        Ok(json!({"ok":true}))
    }

    pub fn create(&mut self, v: &Value, time: u64) -> Result<Value> {
        self.expire(time);
        let key = id(v, "id")?;
        let revision = v["revision"]
            .as_u64()
            .filter(|r| *r > 0)
            .ok_or("server_ops_revision")?;
        let job_id = id(v, "job_id")?;
        let job_name = text(v, "job_name", 256)?;
        let latest = time.saturating_add(WINDOW_SECONDS);
        let expires = v["expires"].as_u64().unwrap_or(latest).min(latest);
        if expires <= time {
            return Err("server_ops_expired".into());
        }
        if self.terminal_jobs.contains_key(&job_id) {
            return Err("server_ops_job_closed".into());
        }
        let (window_id, opened_at) = if v.get("window_id").is_some() || v.get("opened_at").is_some()
        {
            let window = id(v, "window_id")?;
            let opened = v["opened_at"].as_u64().ok_or("server_ops_invalid")?;
            if opened > time.saturating_add(2)
                || expires <= opened
                || expires > opened.saturating_add(WINDOW_SECONDS)
            {
                return Err("server_ops_expired".into());
            }
            (Some(window), Some(opened))
        } else {
            (None, None)
        };
        if self.failures.get(&job_id).copied().unwrap_or(0) >= 3 {
            return Err("server_ops_attempt_limit".into());
        }
        if (!self.failures.contains_key(&job_id) && self.failures.len() >= 4096)
            || (!self.auto_attempts.contains_key(&job_id) && self.auto_attempts.len() >= 4096)
        {
            // Never evict an unfinished attachment's budget just because its image expired.
            return Err("server_ops_queue_limit".into());
        }
        let mime = text(v, "image_mime", 32)?;
        let image = text(v, "image_base64", MAX_IMAGE * 4 / 3 + 8)?;
        valid_image(&mime, &image)?;
        let failures = if let Some(old) = self.requests.get(&key) {
            if old.job_id != job_id {
                return Err("server_ops_revision".into());
            }
            let restoring = old.recovering && revision == old.revision && old.state == "pending";
            if old.revision == revision && old.active() && !restoring {
                return Ok(json!({"id":key,"state":old.state,"revision":revision}));
            }
            if !restoring
                && (revision <= old.revision
                    || !["rejected", "refreshed"].contains(&old.state.as_str())
                    || old.failures >= 3)
            {
                return Err("server_ops_revision".into());
            }
            if (restoring || old.automatic_refresh)
                && (expires > old.expires
                    || window_id != old.window_id
                    || opened_at != old.opened_at)
            {
                return Err("server_ops_expired".into());
            }
            if old.state == "refreshed" && old.command_until.is_none_or(|until| until <= time) {
                return Err("server_ops_expired".into());
            }
            if old.window_id.is_some()
                && window_id != old.window_id
                && !(old.state == "refreshed" && !old.automatic_refresh)
            {
                return Err("server_ops_expired".into());
            }
            if window_id.is_some()
                && old.window_id == window_id
                && (opened_at != old.opened_at || expires > old.expires)
            {
                return Err("server_ops_expired".into());
            }
            old.failures
                .max(self.failures.get(&job_id).copied().unwrap_or(0))
        } else {
            if self.requests.values().filter(|r| r.active()).count() >= MAX_PENDING {
                return Err("server_ops_queue_limit".into());
            }
            self.failures.get(&job_id).copied().unwrap_or(0)
        };
        if self.requests.len() >= 64 && !self.requests.contains_key(&key) {
            let evict = self
                .requests
                .iter()
                .filter(|(_, r)| !r.active())
                .min_by_key(|(_, r)| r.updated)
                .map(|(id, _)| id.clone())
                .ok_or("server_ops_queue_limit")?;
            self.requests.remove(&evict);
        }
        let auto_allowed = v["auto_solve_allowed"] == true
            && self
                .requests
                .get(&key)
                .is_none_or(|old| !old.recovering || old.auto_allowed);
        self.requests.insert(
            key.clone(),
            Challenge {
                id: key.clone(),
                revision,
                auto_allowed,
                auto_attempts: self.auto_attempts.get(&job_id).copied().unwrap_or(0),
                job_id,
                job_name,
                state: "pending".into(),
                expires,
                failures,
                owner: String::new(),
                owner_name: String::new(),
                updated: time,
                window_id,
                opened_at,
                command_until: None,
                refresh_outcome: None,
                refresh_outcome_until: None,
                automatic_refresh: false,
                last_answer_automatic: false,
                recovering: false,
                image: Some((mime, image)),
                answer: None,
                command: None,
            },
        );
        if let Some(items) = self.recovery.as_array_mut() {
            items.retain(|r| r["id"] != key);
        }
        self.sequence += 1;
        Ok(json!({"id":key,"revision":revision,"state":"pending"}))
    }
    pub fn action(
        &mut self,
        peer: &str,
        name: &str,
        v: &Value,
        time: u64,
        owner_name: &str,
    ) -> Result<Value> {
        self.expire(time);
        let key = id(v, "id")?;
        let revision = v["revision"].as_u64().ok_or("server_ops_revision")?;
        let r = self.requests.get_mut(&key).ok_or("server_ops_missing")?;
        if r.expires <= time && name != "refresh" {
            return Err("server_ops_expired".into());
        }
        if r.revision != revision {
            return Err("server_ops_revision".into());
        }
        match name {
            "auto_claim" => {
                if !r.auto_allowed
                    || !["pending", "shown"].contains(&r.state.as_str())
                    || r.image.is_none()
                {
                    return Err("server_ops_handled".into());
                }
                let count = self.auto_attempts.entry(r.job_id.clone()).or_insert(0);
                if *count >= 2 {
                    return Err("server_ops_attempt_limit".into());
                }
                *count += 1;
                r.auto_attempts = *count;
                r.owner = peer.to_owned();
                r.owner_name = owner_name.to_owned();
                r.state = "recognizing".into();
            }
            "auto_release" => {
                if r.state != "recognizing" || r.owner != peer {
                    return Err("server_ops_handled".into());
                }
                r.state = "pending".into();
                // A failed model call must not be retried by this or the other desktop.
                r.auto_allowed = false;
                r.owner.clear();
                r.owner_name.clear();
            }
            "shown" => {
                if !["pending", "shown"].contains(&r.state.as_str()) {
                    return Err("server_ops_handled".into());
                }
                r.state = "shown".into();
            }
            "submit" => {
                if !["pending", "shown", "recognizing"].contains(&r.state.as_str())
                    || (r.state == "recognizing" && r.owner != peer)
                {
                    return Err("server_ops_handled".into());
                }
                let answer = text(v, "answer", 512)?;
                if answer.chars().count() > 128 || answer.trim().is_empty() {
                    return Err("server_ops_invalid".into());
                }
                r.last_answer_automatic = r.state == "recognizing";
                r.answer = Some(answer);
                r.image = None;
                r.owner = peer.to_owned();
                r.owner_name = owner_name.to_owned();
                r.state = "submitted".into();
            }
            "refresh" | "auto_refresh" => {
                let automatic = name == "auto_refresh";
                if !["pending", "shown", "rejected", "expired"].contains(&r.state.as_str())
                    || r.failures >= 3
                {
                    return Err("server_ops_handled".into());
                }
                if automatic
                    && (r.state != "rejected"
                        || !r.auto_allowed
                        || !r.last_answer_automatic
                        || r.window_id.is_none()
                        || self.auto_attempts.get(&r.job_id).copied().unwrap_or(0) != 1
                        || r.expires <= time)
                {
                    return Err("server_ops_handled".into());
                }
                if !automatic && r.refresh_outcome.is_some() && r.updated >= time {
                    return Err("server_ops_handled".into());
                }
                r.clear();
                r.refresh_outcome = None;
                r.refresh_outcome_until = None;
                r.command = Some("refresh");
                // A bounded command lease, not a new image or answer validity.
                r.command_until = Some(if automatic {
                    r.expires
                } else {
                    time.saturating_add(REFRESH_WAIT_SECONDS)
                });
                r.automatic_refresh = automatic;
                r.state = "refreshed".into();
            }
            _ => return Err("module_action".into()),
        }
        r.updated = time;
        self.sequence += 1;
        let mut result = json!({"state":r.state,"revision":r.revision});
        if name == "refresh" {
            result["refresh_wait_seconds"] = json!(REFRESH_WAIT_SECONDS);
            result["refresh_command_until"] = json!(r.command_until);
        }
        Ok(result)
    }
    pub fn take_answer(&mut self, v: &Value, time: u64) -> Result<Value> {
        self.expire(time);
        let key = id(v, "id")?;
        let revision = v["revision"].as_u64().ok_or("server_ops_revision")?;
        let r = self.requests.get_mut(&key).ok_or("server_ops_missing")?;
        if r.revision != revision {
            return Err("server_ops_revision".into());
        }
        if let Some(answer) = r.answer.take() {
            r.state = "verifying".into();
            r.updated = time;
            self.sequence += 1;
            return Ok(
                json!({"event":"answer","id":key,"revision":revision,"answer":answer,
                "automatic":r.last_answer_automatic,"auto_attempts":self.auto_attempts.get(&r.job_id).copied().unwrap_or(0)}),
            );
        }
        if let Some(command) = r.command.take() {
            self.sequence += 1;
            return Ok(
                json!({"event":command,"id":key,"revision":revision,"automatic":r.automatic_refresh,
                "window_id":r.window_id,"opened_at":r.opened_at,"expires":r.expires,"command_until":r.command_until}),
            );
        }
        Ok(
            json!({"event":if r.active(){"waiting"}else{r.state.as_str()},"id":key,"revision":revision}),
        )
    }
    pub fn refresh_result(&mut self, v: &Value, time: u64) -> Result<Value> {
        self.expire(time);
        let key = id(v, "id")?;
        let outcome = v["outcome"]
            .as_str()
            .filter(|outcome| *outcome != "timed_out" && REFRESH_OUTCOMES.contains(outcome))
            .ok_or("server_ops_invalid")?;
        let r = self.requests.get_mut(&key).ok_or("server_ops_missing")?;
        if v["revision"].as_u64() != Some(r.revision) {
            return Err("server_ops_revision".into());
        }
        if r.state != "refreshed"
            || r.automatic_refresh
            || r.command.is_some()
            || !r
                .command_until
                .is_some_and(|until| until > time && Some(until) == v["command_until"].as_u64())
        {
            return Err("server_ops_handled".into());
        }
        r.state = if outcome == "verified" {
            "accepted"
        } else {
            "expired"
        }
        .into();
        r.refresh_outcome_until = r.command_until;
        r.clear();
        r.updated = time;
        r.refresh_outcome = Some(outcome.into());
        self.sequence += 1;
        Ok(json!({"state":r.state,"revision":r.revision,"refresh_outcome":outcome}))
    }

    pub fn result(&mut self, v: &Value, time: u64) -> Result<Value> {
        self.expire(time);
        let key = id(v, "id")?;
        let revision = v["revision"].as_u64().ok_or("server_ops_revision")?;
        let r = self.requests.get_mut(&key).ok_or("server_ops_missing")?;
        if r.revision != revision {
            return Err("server_ops_revision".into());
        }
        if r.state != "verifying" {
            return Err("server_ops_handled".into());
        }
        let accepted = v["accepted"].as_bool().ok_or("server_ops_invalid")?;
        if accepted {
            r.state = "accepted".into();
            // Only this challenge succeeded. The enclosing attachment keeps its budget.
        } else {
            r.failures = self
                .failures
                .get(&r.job_id)
                .copied()
                .unwrap_or(0)
                .max(r.failures)
                .saturating_add(1);
            self.failures.insert(r.job_id.clone(), r.failures);
            r.state = if r.failures >= 3 {
                "cancelled"
            } else {
                "rejected"
            }
            .into();
        }
        r.clear();
        r.updated = time;
        let state = r.state.clone();
        let failures = r.failures;
        let job = r.job_id.clone();
        if !accepted {
            for other in self
                .requests
                .values_mut()
                .filter(|other| other.job_id == job)
            {
                other.failures = failures;
                if failures >= 3 && other.active() {
                    other.state = "cancelled".into();
                    other.clear();
                    other.updated = time;
                }
            }
        }
        self.sequence += 1;
        Ok(json!({"state":state,"failures":failures}))
    }
    pub fn cancel(&mut self, v: &Value, time: u64) -> Result<Value> {
        let key = id(v, "id")?;
        let revision = v["revision"].as_u64().ok_or("server_ops_revision")?;
        let r = self.requests.get_mut(&key).ok_or("server_ops_missing")?;
        if r.revision != revision {
            return Err("server_ops_revision".into());
        }
        if r.state == "accepted" && r.refresh_outcome.as_deref() == Some("verified") {
            return Ok(json!({"state":"accepted"}));
        }
        r.state = "cancelled".into();
        r.refresh_outcome = None;
        r.refresh_outcome_until = None;
        r.clear();
        r.updated = time;
        self.sequence += 1;
        Ok(json!({"state":"cancelled"}))
    }
    pub fn expire(&mut self, time: u64) -> bool {
        let mut changed = false;
        for r in self.requests.values_mut() {
            if r.active() && r.command_until.unwrap_or(r.expires) <= time {
                if r.state == "refreshed" && !r.automatic_refresh {
                    r.refresh_outcome = Some("timed_out".into());
                    r.refresh_outcome_until = r.command_until;
                }
                r.state = "expired".into();
                r.recovering = false;
                r.clear();
                r.updated = time;
                changed = true;
            }
        }
        let count = self.requests.len();
        self.requests.retain(|_, r| {
            r.active() || r.updated + if r.state == "expired" { 86400 } else { 60 } > time
        });
        changed |= count != self.requests.len();
        if let Some(rows) = self.recovery.as_array_mut() {
            let count = rows.len();
            rows.retain(|row| {
                row["id"]
                    .as_str()
                    .and_then(|id| self.requests.get(id))
                    .is_some_and(|r| r.recovering && r.expires > time)
            });
            changed |= count != rows.len();
        }
        let old: Vec<_> = self
            .terminal_jobs
            .iter()
            .filter(|(_, value)| value.updated_at.saturating_add(7 * 86400) <= time)
            .map(|(id, _)| id.clone())
            .collect();
        for job in old {
            self.terminal_jobs.remove(&job);
            self.auto_attempts.remove(&job);
            self.failures.remove(&job);
            changed = true;
        }
        if changed {
            self.sequence += 1;
        }
        changed
    }
    pub fn snapshot(&self, peer: &str) -> Value {
        json!({"sequence":self.sequence,"jobs":self.jobs.values().collect::<Vec<_>>(),"requests":self.requests.values().map(|r|{let mut v=r.view(peer);v["auto_attempts"]=json!(self.auto_attempts.get(&r.job_id).copied().unwrap_or(r.auto_attempts));v}).collect::<Vec<_>>()})
    }
    pub fn summary(&self) -> Value {
        json!({"capabilities":["captcha.window.v1"],"pending":self.requests.values().filter(|r|r.active()).count(),"sequence":self.sequence,"recovery_required":self.recovery})
    }
}

#[path = "captcha_recovery.rs"]
mod recovery;

#[cfg(test)]
mod tests {
    use super::*;
    fn request(rev: u64) -> Value {
        json!({"id":"challenge","revision":rev,"job_id":"job","job_name":"登录","image_mime":"image/png","image_base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6TKwAAAAASUVORK5CYII=","expires":700})
    }
    #[test]
    fn first_answer_wins_and_never_enters_views_or_metadata() {
        let mut b = Board::default();
        assert!(b.create(&request(1), 100).is_ok());
        let a = json!({"id":"challenge","revision":1,"answer":"CANARY-ANSWER"});
        assert!(b.action("a", "submit", &a, 101, "设备A").is_ok());
        assert!(b.action("b", "submit", &a, 101, "设备B").is_err());
        assert!(!b.snapshot("a").to_string().contains("CANARY"));
        assert_eq!(b.snapshot("b")["requests"][0]["state"], "handled_elsewhere");
        assert!(!b.recovery_metadata().to_string().contains("image"));
        assert_eq!(
            b.take_answer(&a, 102)
                .ok()
                .and_then(|v| v["answer"].as_str().map(str::to_owned)),
            Some("CANARY-ANSWER".into())
        );
        assert_eq!(
            b.take_answer(&a, 102).ok().map(|v| v["event"].clone()),
            Some(json!("waiting"))
        );
    }
    #[test]
    fn three_failures_cancel_and_old_revisions_cannot_submit() {
        let mut b = Board::default();
        for rev in 1..=3 {
            assert!(b.create(&request(rev), 100).is_ok());
            assert!(b
                .action(
                    "a",
                    "submit",
                    &json!({"id":"challenge","revision":rev,"answer":"wrong"}),
                    101,
                    "a"
                )
                .is_ok());
            assert!(b
                .take_answer(&json!({"id":"challenge","revision":rev}), 102)
                .is_ok());
            assert!(b
                .result(
                    &json!({"id":"challenge","revision":rev,"accepted":false}),
                    103
                )
                .is_ok());
        }
        assert_eq!(b.snapshot("a")["requests"][0]["state"], "cancelled");
        assert!(b.create(&request(4), 104).is_err());
    }
    #[test]
    fn expiry_and_refresh_remove_sensitive_content() {
        let mut b = Board::default();
        assert!(b.create(&request(1), 100).is_ok());
        assert!(b
            .action(
                "a",
                "refresh",
                &json!({"id":"challenge","revision":1}),
                101,
                "a"
            )
            .is_ok());
        assert!(!b.snapshot("a").to_string().contains("image_base64"));
        assert!(b.create(&request(2), 102).is_ok());
        assert!(b
            .action(
                "a",
                "submit",
                &json!({"id":"challenge","revision":1,"answer":"old"}),
                103,
                "a"
            )
            .is_err());
        b.expire(701);
        assert!(!b.snapshot("a").to_string().contains("image_base64"));
    }
    #[test]
    fn active_content_is_bounded_and_external_images_are_rejected() {
        assert!(valid_image("image/svg+xml", "PHN2Zz4=").is_err());
        let mut b = Board::default();
        for n in 0..MAX_PENDING {
            let mut r = request(1);
            r["id"] = json!(format!("c{n}"));
            assert!(b.create(&r, 100).is_ok());
        }
        let mut extra = request(1);
        extra["id"] = json!("extra");
        assert!(b.create(&extra, 100).is_err());
    }

    #[test]
    fn sixty_seconds_expired_reissue_and_two_global_auto_attempts() -> Result<()> {
        let mut b = Board::default();
        let mut r = request(1);
        r["expires"] = json!(160);
        r["auto_solve_allowed"] = json!(true);
        b.create(&r, 100)?;
        assert_eq!(b.snapshot("a")["requests"][0]["expires"], 160);
        let data = json!({"id":"challenge","revision":1});
        b.action("a", "auto_claim", &data, 101, "a")?;
        assert!(b.action("b", "auto_claim", &data, 102, "b").is_err());
        assert!(b.snapshot("b")["requests"][0].get("image_base64").is_none());
        b.action("a", "auto_release", &data, 103, "a")?;
        assert!(b.action("b", "auto_claim", &data, 104, "b").is_err());
        assert!(b.action("a", "auto_claim", &data, 106, "a").is_err());
        b.expire(160);
        assert!(b
            .action(
                "a",
                "submit",
                &json!({"id":"challenge","revision":1,"answer":"1234"}),
                160,
                "a"
            )
            .is_err());
        b.action("a", "refresh", &data, 500, "a")?;
        assert_eq!(b.take_answer(&data, 501)?["event"], "refresh");
        r["revision"] = json!(2);
        r["expires"] = json!(532);
        b.create(&r, 502)?;
        b.action(
            "b",
            "auto_claim",
            &json!({"id":"challenge","revision":2}),
            502,
            "b",
        )?;
        b.action(
            "b",
            "auto_release",
            &json!({"id":"challenge","revision":2}),
            502,
            "b",
        )?;
        assert!(b
            .action(
                "a",
                "auto_claim",
                &json!({"id":"challenge","revision":2}),
                503,
                "a"
            )
            .is_err());
        b.action(
            "a",
            "submit",
            &json!({"id":"challenge","revision":2,"answer":"1234"}),
            504,
            "a",
        )?;
        assert_eq!(
            b.take_answer(&json!({"id":"challenge","revision":2}), 505)?["event"],
            "answer"
        );
        b.job_status(
            &json!({"job_id":"job","job_name":"fixture","state":"running","secret":"CANARY"}),
            505,
        )?;
        assert!(!b.snapshot("a").to_string().contains("CANARY"));
        Ok(())
    }

    fn fail(b: &mut Board, id: &str, revision: u64, time: u64) -> Result<()> {
        let msg = json!({"id":id,"revision":revision,"answer":"isolated-wrong"});
        b.action("fixture", "submit", &msg, time, "fixture")?;
        b.take_answer(&msg, time)?;
        b.result(&json!({"id":id,"revision":revision,"accepted":false}), time)?;
        Ok(())
    }
    #[test]
    fn cancelled_challenges_keep_attachment_counters_until_task_completion() -> Result<()> {
        let mut b = Board::default();
        for n in 0..60 {
            let mut r = request(1);
            let id = format!("challenge-{n}");
            r["id"] = json!(id);
            r["job_id"] = json!(format!("job-{n}"));
            b.create(&r, 100 + n)?;
            fail(&mut b, &id, 1, 100 + n)?;
            b.cancel(&json!({"id":id,"revision":1}), 100 + n)?;
        }
        assert_eq!(b.failures.len(), 60);
        Ok(())
    }
    #[test]
    fn stale_or_missing_revision_cancel_cannot_clear_a_refreshed_image() -> Result<()> {
        let mut b = Board::default();
        b.create(&request(1), 100)?;
        b.action(
            "fixture",
            "refresh",
            &json!({"id":"challenge","revision":1}),
            101,
            "fixture",
        )?;
        b.create(&request(2), 102)?;
        assert!(b
            .cancel(&json!({"id":"challenge","revision":1}), 103)
            .is_err());
        assert!(b.cancel(&json!({"id":"challenge"}), 103).is_err());
        assert_eq!(b.snapshot("fixture")["requests"][0]["state"], "pending");
        assert!(b.snapshot("fixture")["requests"][0]["image_base64"].is_string());
        b.cancel(&json!({"id":"challenge","revision":2}), 104)?;
        Ok(())
    }
    #[test]
    fn concurrent_challenges_share_monotonic_job_failure_limit() -> Result<()> {
        let mut b = Board::default();
        let mut second = request(1);
        second["id"] = json!("second");
        b.create(&request(1), 100)?;
        b.create(&second, 100)?;
        fail(&mut b, "challenge", 1, 101)?;
        b.create(&request(2), 102)?;
        fail(&mut b, "challenge", 2, 103)?;
        fail(&mut b, "second", 1, 104)?;
        assert_eq!(b.failures.get("job"), Some(&3));
        for r in b.snapshot("fixture")["requests"]
            .as_array()
            .ok_or("fixture")?
        {
            assert_eq!(r["state"], "cancelled");
            assert_eq!(r["failures"], 3);
            assert!(r.get("image_base64").is_none());
        }
        let mut third = request(1);
        third["id"] = json!("third");
        assert!(b.create(&third, 105).is_err());
        Ok(())
    }
}
