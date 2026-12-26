//! Content-free recovery: attachment budgets and expired cards survive process restarts.
use super::*;

impl Board {
    pub fn recovery_metadata(&self) -> Value {
        json!(self
            .requests
            .values()
            .map(|r| json!({
                "id":r.id,"revision":r.revision,"job_id":r.job_id,"job_name":r.job_name,
                "state":r.state,"expires":r.expires,"updated":r.updated,
                "window_id":r.window_id,"opened_at":r.opened_at,"auto_allowed":r.auto_allowed,
                "owner":r.owner,"owner_name":r.owner_name,"last_answer_automatic":r.last_answer_automatic,
                "refresh_outcome":r.refresh_outcome,"refresh_outcome_until":r.refresh_outcome_until
            }))
            .collect::<Vec<_>>())
    }

    pub fn persistent(&self) -> Value {
        json!({"schema":2,"requests":self.recovery_metadata(),"auto_attempts":self.auto_attempts,
            "failures":self.failures,"terminal_jobs":self.terminal_jobs,"jobs":self.jobs.values().collect::<Vec<_>>()})
    }

    pub fn restore(value: &Value, time: u64) -> Result<Self> {
        let mut b = Self::default();
        for (key, limit) in [("auto_attempts", 2), ("failures", 3)] {
            let counts: BTreeMap<String, u8> =
                serde_json::from_value(value.get(key).cloned().unwrap_or_else(|| json!({})))
                    .map_err(|_| "agent_storage")?;
            if counts.len() > 4096
                || counts
                    .iter()
                    .any(|(k, n)| k.len() > 96 || !identifier(k) || *n > limit)
            {
                return Err("agent_storage".into());
            }
            if key == "auto_attempts" {
                b.auto_attempts = counts;
            } else {
                b.failures = counts;
            }
        }
        b.terminal_jobs = serde_json::from_value(
            value
                .get("terminal_jobs")
                .cloned()
                .unwrap_or_else(|| json!({})),
        )
        .map_err(|_| "agent_storage")?;
        if b.terminal_jobs.len() > 4096
            || b.terminal_jobs.iter().any(|(k, v)| {
                k.len() > 96
                    || !identifier(k)
                    || !["completed", "failed"].contains(&v.state.as_str())
            })
        {
            return Err("agent_storage".into());
        }
        let jobs = value.get("jobs").cloned().unwrap_or_else(|| json!([]));
        let jobs = jobs.as_array().ok_or("agent_storage")?;
        if jobs.len() > 32 {
            return Err("agent_storage".into());
        }
        for job in jobs {
            let mut validated = Self::default();
            validated.job_status(job, job["updated_at"].as_u64().ok_or("agent_storage")?)?;
            b.jobs.extend(validated.jobs);
            b.terminal_jobs.extend(validated.terminal_jobs);
        }
        let rows = value["requests"].as_array().ok_or("agent_storage")?;
        if rows.len() > 64 {
            return Err("agent_storage".into());
        }
        for row in rows {
            let key = id(row, "id")?;
            let job_id = id(row, "job_id")?;
            let revision = row["revision"]
                .as_u64()
                .filter(|n| *n > 0)
                .ok_or("agent_storage")?;
            let expires = row["expires"].as_u64().ok_or("agent_storage")?;
            let mut updated = row["updated"].as_u64().unwrap_or(expires);
            let mut state = row["state"].as_str().unwrap_or("pending").to_owned();
            if ![
                "pending",
                "shown",
                "recognizing",
                "submitted",
                "verifying",
                "accepted",
                "rejected",
                "refreshed",
                "expired",
                "cancelled",
            ]
            .contains(&state.as_str())
            {
                return Err("agent_storage".into());
            }
            if b.terminal_jobs.contains_key(&job_id) {
                state = "cancelled".into();
            }
            let recovering =
                ["pending", "shown", "recognizing"].contains(&state.as_str()) && expires > time;
            if recovering {
                state = "pending".into();
            } else if state == "submitted" {
                state = "verifying".into();
            }
            if state == "refreshed"
                || (!["accepted", "cancelled"].contains(&state.as_str()) && expires <= time)
            {
                state = "expired".into();
                updated = updated.max(expires);
            }
            let (window_id, opened_at) = if row["window_id"].is_null() {
                (None, None)
            } else {
                let window = id(row, "window_id")?;
                let opened = row["opened_at"].as_u64().ok_or("agent_storage")?;
                if expires <= opened
                    || expires > opened.saturating_add(crate::captcha::WINDOW_SECONDS)
                {
                    return Err("agent_storage".into());
                }
                (Some(window), Some(opened))
            };
            let job_name = if row.get("job_name").is_some() {
                text(row, "job_name", 256)?
            } else {
                "Attachment verification".into()
            };
            let owner = row["owner"].as_str().unwrap_or("");
            let owner_name = row["owner_name"].as_str().unwrap_or("");
            if owner.len() > 128 || owner_name.len() > 128 {
                return Err("agent_storage".into());
            }
            if b.requests.contains_key(&key) {
                return Err("agent_storage".into());
            }
            b.requests.insert(
                key.clone(),
                Challenge {
                    id: key,
                    revision,
                    auto_attempts: b.auto_attempts.get(&job_id).copied().unwrap_or(0),
                    failures: b.failures.get(&job_id).copied().unwrap_or(0),
                    job_id,
                    job_name,
                    state,
                    expires,
                    updated,
                    window_id,
                    opened_at,
                    command_until: None,
                    refresh_outcome: row["refresh_outcome"]
                        .as_str()
                        .filter(|value| crate::captcha::REFRESH_OUTCOMES.contains(value))
                        .map(str::to_owned),
                    refresh_outcome_until: row["refresh_outcome_until"].as_u64(),
                    automatic_refresh: false,
                    last_answer_automatic: row["last_answer_automatic"] == true,
                    recovering,
                    auto_allowed: row["auto_allowed"] == true,
                    owner: owner.to_owned(),
                    owner_name: owner_name.to_owned(),
                    image: None,
                    answer: None,
                    command: None,
                },
            );
        }
        b.expire(time);
        b.recovery = json!(b
            .requests
            .values()
            .filter(|r| r.recovering)
            .map(|r| json!({"id":r.id,"revision":r.revision,"job_id":r.job_id,"expires":r.expires}))
            .collect::<Vec<_>>());
        Ok(b)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn challenge(id: &str, revision: u64, opened: u64) -> Value {
        json!({"id":id,"revision":revision,"job_id":"attachment","job_name":"Test attachment",
            "window_id":format!("window-{opened}"),"opened_at":opened,"expires":opened+30,"auto_solve_allowed":true,
            "image_mime":"image/png","image_base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6TKwAAAAASUVORK5CYII="})
    }
    fn answer(b: &mut Board, id: &str, rev: u64, at: u64, accepted: bool) -> Result<()> {
        let v = json!({"id":id,"revision":rev,"answer":"PRIVATE-ANSWER"});
        let owner = b.requests[id].owner.clone();
        b.action(&owner, "submit", &v, at, "Fixture")?;
        b.take_answer(&v, at)?;
        b.result(&json!({"id":id,"revision":rev,"accepted":accepted}), at)?;
        Ok(())
    }
    #[test]
    fn accepted_challenge_does_not_reset_budget_and_closed_attachment_rejects_replays() -> Result<()>
    {
        let mut b = Board::default();
        b.create(&challenge("first", 1, 100), 100)?;
        b.action(
            "windows",
            "auto_claim",
            &json!({"id":"first","revision":1}),
            101,
            "Windows",
        )?;
        answer(&mut b, "first", 1, 102, true)?;
        let disk = b.persistent();
        assert!(!disk.to_string().contains("PRIVATE-ANSWER"));
        assert!(!disk.to_string().contains("image_base64"));
        let mut b = Board::restore(&disk, 103)?;
        assert_eq!(b.auto_attempts.get("attachment"), Some(&1));
        b.create(&challenge("second", 1, 104), 104)?;
        b.action(
            "uos",
            "auto_claim",
            &json!({"id":"second","revision":1}),
            105,
            "UOS",
        )?;
        answer(&mut b, "second", 1, 106, true)?;
        b.create(&challenge("third", 1, 107), 107)?;
        assert!(b
            .action(
                "windows",
                "auto_claim",
                &json!({"id":"third","revision":1}),
                108,
                "Windows"
            )
            .is_err());
        let done = json!({"job_id":"attachment","job_name":"Test attachment","state":"completed"});
        b.job_status(&done, 109)?;
        let mut b = Board::restore(&b.persistent(), 110)?;
        assert!(b.create(&challenge("replay", 1, 110), 110).is_err());
        assert!(b
            .job_status(
                &json!({"job_id":"attachment","job_name":"Test attachment","state":"running"}),
                110
            )
            .is_err());
        b.job_status(&done, 110)?;
        Ok(())
    }
    #[test]
    fn expired_card_survives_restart_but_only_manual_refresh_opens_another_window() -> Result<()> {
        let mut b = Board::default();
        b.create(&challenge("one", 1, 100), 100)?;
        let data = json!({"id":"one","revision":1});
        b.action("windows", "auto_claim", &data, 101, "Windows")?;
        b.expire(130);
        let mut b = Board::restore(&b.persistent(), 135)?;
        assert_eq!(b.snapshot("uos")["requests"][0]["state"], "expired");
        assert!(b.recovery.as_array().is_some_and(Vec::is_empty));
        assert!(!b.snapshot("uos").to_string().contains("image_base64"));
        assert!(b.action("uos", "auto_refresh", &data, 135, "UOS").is_err());
        b.action("uos", "refresh", &data, 135, "UOS")?;
        assert_eq!(b.take_answer(&data, 136)?["automatic"], false);
        b.create(&challenge("one", 2, 137), 137)?;
        assert_eq!(b.snapshot("uos")["requests"][0]["auto_attempts"], 1);
        Ok(())
    }
    #[test]
    fn manual_window_and_fetch_each_last_two_minutes_and_report_a_matching_outcome() -> Result<()> {
        let mut b = Board::default();
        let mut original = challenge("one", 1, 100);
        original["expires"] = json!(220);
        b.create(&original, 100)?;
        b.expire(219);
        assert_eq!(b.snapshot("desk")["requests"][0]["state"], "pending");
        b.expire(220);
        let data = json!({"id":"one","revision":1});
        let ack = b.action("desk", "refresh", &data, 221, "Windows")?;
        assert_eq!(ack["refresh_wait_seconds"], 120);
        assert_eq!(ack["refresh_command_until"], 341);
        assert_eq!(b.take_answer(&data, 222)?["command_until"], 341);
        b.expire(340);
        assert_eq!(b.snapshot("desk")["requests"][0]["state"], "refreshed");
        let mut outcome =
            json!({"id":"one","revision":1,"command_until":340,"outcome":"confirmation_required"});
        assert!(b.refresh_result(&outcome, 340).is_err());
        outcome["command_until"] = json!(341);
        b.refresh_result(&outcome, 340)?;
        let mut b = Board::restore(&b.persistent(), 340)?;
        assert_eq!(
            b.snapshot("desk")["requests"][0]["refresh_outcome"],
            "confirmation_required"
        );
        b.action("desk", "refresh", &data, 341, "Windows")?;
        b.take_answer(&data, 342)?;
        assert!(b.refresh_result(&outcome, 342).is_err());
        b.expire(461);
        assert_eq!(
            b.snapshot("desk")["requests"][0]["refresh_outcome"],
            "timed_out"
        );
        Ok(())
    }
    #[test]
    fn failed_model_and_manual_rejection_cannot_trigger_automatic_refresh() -> Result<()> {
        let mut b = Board::default();
        b.create(&challenge("one", 1, 100), 100)?;
        let data = json!({"id":"one","revision":1});
        b.action("windows", "auto_claim", &data, 101, "Windows")?;
        b.action("windows", "auto_release", &data, 102, "Windows")?;
        let mut b = Board::restore(&b.persistent(), 103)?;
        // Recovery must preserve the manual-only decision, even if the producer republishes its original flag.
        b.create(&challenge("one", 1, 100), 103)?;
        assert!(b.action("uos", "auto_claim", &data, 104, "UOS").is_err());
        b.action(
            "uos",
            "submit",
            &json!({"id":"one","revision":1,"answer":"manual","automatic":true}),
            104,
            "UOS",
        )?;
        let result = b.take_answer(&data, 105)?;
        assert_eq!(result["automatic"], false);
        assert_eq!(result["auto_attempts"], 1);
        b.result(&json!({"id":"one","revision":1,"accepted":false}), 106)?;
        assert!(b.action("uos", "auto_refresh", &data, 107, "UOS").is_err());
        Ok(())
    }
    #[test]
    fn automatic_refresh_is_atomic_and_cannot_extend_or_change_original_window() -> Result<()> {
        let mut b = Board::default();
        b.create(&challenge("one", 1, 100), 100)?;
        let data = json!({"id":"one","revision":1});
        b.action("windows", "auto_claim", &data, 101, "Windows")?;
        answer(&mut b, "one", 1, 105, false)?;
        b.action("windows", "auto_refresh", &data, 106, "Windows")?;
        assert!(b.action("uos", "auto_refresh", &data, 106, "UOS").is_err());
        let command = b.take_answer(&data, 107)?;
        assert_eq!(command["automatic"], true);
        assert_eq!(command["expires"], 130);
        assert_eq!(command["command_until"], 130);
        assert!(b.create(&challenge("one", 2, 110), 110).is_err());
        b.create(&challenge("one", 2, 100), 110)?;
        let data = json!({"id":"one","revision":2});
        b.action("windows", "auto_claim", &data, 111, "Windows")?;
        answer(&mut b, "one", 2, 112, false)?;
        assert!(b.action("uos", "auto_refresh", &data, 113, "UOS").is_err());
        b.expire(130);
        assert_eq!(b.snapshot("uos")["requests"][0]["state"], "expired");
        Ok(())
    }
    #[test]
    fn legacy_recovery_is_supported_without_allowing_deadline_extension() -> Result<()> {
        let old = json!({"requests":[{"id":"one","revision":1,"job_id":"attachment","expires":130}],"auto_attempts":{"attachment":1},"failures":{}});
        let mut b = Board::restore(&old, 110)?;
        let mut msg = challenge("one", 1, 100);
        msg.as_object_mut().ok_or("test")?.remove("window_id");
        msg.as_object_mut().ok_or("test")?.remove("opened_at");
        msg["expires"] = json!(140);
        assert!(b.create(&msg, 110).is_err());
        msg["expires"] = json!(130);
        b.create(&msg, 110)?;
        assert!(b.recovery.as_array().is_some_and(Vec::is_empty));
        assert_eq!(b.auto_attempts.get("attachment"), Some(&1));
        assert!(
            !b.snapshot("windows")["requests"][0]["auto_refresh_allowed"]
                .as_bool()
                .unwrap_or(true)
        );
        Ok(())
    }
}
