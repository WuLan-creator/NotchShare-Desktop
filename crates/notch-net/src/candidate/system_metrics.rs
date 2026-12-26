use super::*;

/// Only bounded numeric monitoring data crosses the authenticated peer channel.
pub fn validate(value: &Value) -> Result<Value> {
    let platform = value["platform"].as_str().ok_or("system_metrics_invalid")?;
    if !matches!(platform, "win32" | "linux" | "darwin") {
        return Err("system_metrics_invalid".into());
    }
    let total = value["memory_total"]
        .as_u64()
        .ok_or("system_metrics_invalid")?;
    let used = value["memory_used"]
        .as_u64()
        .ok_or("system_metrics_invalid")?;
    if total == 0 || total > (1u64 << 50) || used > total {
        return Err("system_metrics_invalid".into());
    }
    let cpu = value["cpu_percent"].as_f64();
    if !value["cpu_percent"].is_null() && !cpu.is_some_and(|v| (0.0..=100.0).contains(&v)) {
        return Err("system_metrics_invalid".into());
    }
    Ok(json!({"platform":platform,"memory_total":total,"memory_used":used,"cpu_percent":cpu}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_numbers_and_excludes_other_data() {
        let valid = json!({"platform":"win32","memory_total":1024,"memory_used":512,"cpu_percent":12.5,"secret":"discard"});
        assert!(validate(&valid).is_ok_and(|v| v.get("secret").is_none()));
        assert!(validate(
            &json!({"platform":"linux","memory_total":1,"memory_used":2,"cpu_percent":0})
        )
        .is_err());
        let mut mac = valid.clone();
        mac["platform"] = json!("darwin");
        assert!(validate(&mac).is_ok());
        mac["platform"] = json!("unknown");
        assert!(validate(&mac).is_err());
        let mut invalid = valid;
        invalid["cpu_percent"] = json!(101);
        assert!(validate(&invalid).is_err());
    }
}
