//! Bounded, read-only host telemetry. No desktop-supplied paths or commands.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const SAFE: u64 = 9_007_199_254_740_991;
const LIMIT: usize = 128 * 1024;
pub const INTERVAL: Duration = Duration::from_secs(10);

#[derive(Default, Deserialize)]
struct Config {
    version: Option<u32>,
    #[serde(default)]
    projects: Vec<Project>,
}
#[derive(Deserialize)]
struct Project {
    id: String,
    name: String,
    systemd_unit: Option<String>,
    #[serde(default = "system_scope")]
    scope: String,
    health_url: Option<String>,
}
fn system_scope() -> String {
    "system".into()
}
fn text(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control)
}
fn unit_valid(s: &str) -> bool {
    text(s, 128)
        && !s.starts_with('-')
        && s.ends_with(".service")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.@:".contains(&b))
}
fn health_target(url: &str) -> Option<(SocketAddr, &str)> {
    let rest = url.strip_prefix("http://")?;
    let (host, path) = rest.split_once('/')?;
    let (ip, port) = if let Some(p) = host.strip_prefix("127.0.0.1:") {
        (IpAddr::V4(Ipv4Addr::LOCALHOST), p)
    } else {
        (
            IpAddr::V6(Ipv6Addr::LOCALHOST),
            host.strip_prefix("[::1]:")?,
        )
    };
    if path.len() > 512
        || !path.is_ascii()
        || path
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b"?#\\".contains(&b))
        || port.is_empty()
        || !port.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let port: u16 = port.parse().ok()?;
    (port != 0).then_some((SocketAddr::new(ip, port), &rest[host.len()..]))
}
impl Config {
    fn parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > 64 * 1024 {
            return None;
        }
        let config: Self = serde_json::from_slice(bytes).ok()?;
        if config.version != Some(1) || config.projects.len() > 16 {
            return None;
        }
        let mut ids = BTreeSet::new();
        for p in &config.projects {
            if !text(&p.id, 64)
                || !p
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                || !text(&p.name, 128)
                || !ids.insert(&p.id)
            {
                return None;
            }
            match (&p.systemd_unit, &p.health_url) {
                (Some(u), None)
                    if unit_valid(u) && ["system", "user"].contains(&p.scope.as_str()) => {}
                (None, Some(u)) if health_target(u).is_some() => {}
                _ => return None,
            }
        }
        Some(config)
    }
    fn load(root: &Path) -> (Self, Option<&'static str>) {
        let path = root.join("telemetry.json");
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Self::default(), None),
            Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if meta.permissions().mode() & 0o022 != 0 {
                        return (Self::default(), Some("config_invalid"));
                    }
                }
            }
            _ => return (Self::default(), Some("config_invalid")),
        }
        match read_bound(&path, 64 * 1024).and_then(|b| Self::parse(b.as_bytes())) {
            Some(c) => (c, None),
            None => (Self::default(), Some("config_invalid")),
        }
    }
}
fn read_bound(path: &Path, max: usize) -> Option<String> {
    let mut bytes = vec![];
    File::open(path)
        .ok()?
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > max {
        return None;
    }
    String::from_utf8(bytes).ok()
}
fn number(s: &str) -> Option<u64> {
    s.parse::<u64>().ok().filter(|v| *v <= SAFE)
}
fn percent(used: u64, total: u64) -> Option<f64> {
    (total > 0 && used <= total).then(|| used as f64 / total as f64 * 100.0)
}
fn memory(input: &str) -> Option<(Value, Value)> {
    let mut fields = BTreeMap::new();
    for line in input.lines() {
        let (key, rest) = line.split_once(':')?;
        if !["MemTotal", "MemAvailable", "SwapTotal", "SwapFree"].contains(&key) {
            continue;
        }
        let mut parts = rest.split_whitespace();
        let value = number(parts.next()?)?
            .checked_mul(1024)
            .filter(|v| *v <= SAFE)?;
        if parts.next()? != "kB" || parts.next().is_some() || fields.insert(key, value).is_some() {
            return None;
        }
    }
    let total = *fields.get("MemTotal")?;
    let available = *fields.get("MemAvailable")?;
    let used = total.checked_sub(available)?;
    let swtotal = *fields.get("SwapTotal")?;
    let free = *fields.get("SwapFree")?;
    let swused = swtotal.checked_sub(free)?;
    Some((
        json!({"total_bytes":total,"available_bytes":available,"used_bytes":used,"used_percent":percent(used,total)?}),
        json!({"total_bytes":swtotal,"free_bytes":free,"used_bytes":swused,"used_percent":percent(swused,swtotal)}),
    ))
}
#[derive(Clone, Copy)]
struct Cpu {
    counters: [u64; 8],
}
fn cpu(input: &str) -> Option<Cpu> {
    let mut parts = input.lines().next()?.split_whitespace();
    if parts.next()? != "cpu" {
        return None;
    }
    let mut counters = [0; 8];
    for (i, counter) in counters.iter_mut().enumerate() {
        match parts.next() {
            Some(v) => *counter = number(v)?,
            None if i >= 4 => break,
            None => return None,
        }
    }
    Some(Cpu { counters }) // guest/guest_nice are already included in user/nice.
}
fn cpu_usage(old: Cpu, new: Cpu) -> Option<f64> {
    let mut total = 0u64;
    let mut idle = 0u64;
    for (i, (before, after)) in old.counters.iter().zip(new.counters).enumerate() {
        let delta = after.checked_sub(*before)?;
        total = total.checked_add(delta)?;
        if [3, 4].contains(&i) {
            idle = idle.checked_add(delta)?;
        }
    }
    percent(total.checked_sub(idle)?, total)
}
fn load(input: &str) -> Option<[f64; 3]> {
    let mut parts = input.split_whitespace();
    let mut result = [0.0; 3];
    for v in &mut result {
        *v = parts.next()?.parse::<f64>().ok()?;
        if !v.is_finite() || *v < 0.0 || *v > 1_000_000.0 {
            return None;
        }
    }
    Some(result)
}
fn uptime(input: &str) -> Option<u64> {
    let v = input.split_whitespace().next()?.parse::<f64>().ok()?;
    (v.is_finite() && (0.0..=SAFE as f64).contains(&v)).then_some(v as u64)
}
type Net = BTreeMap<String, (u64, u64)>;
fn network(input: &str) -> Option<Net> {
    let mut map = BTreeMap::new();
    for line in input.lines().skip(2) {
        let (interface, rest) = line.split_once(':')?;
        let interface = interface.trim();
        if interface == "lo" {
            continue;
        }
        if !text(interface, 64) || map.len() >= 32 {
            return None;
        }
        let fields: Vec<_> = rest.split_whitespace().collect();
        if fields.len() != 16 {
            return None;
        }
        if map
            .insert(
                interface.to_string(),
                (number(fields[0])?, number(fields[8])?),
            )
            .is_some()
        {
            return None;
        }
    }
    Some(map)
}
fn network_view(current: &Net, previous: Option<(&Net, f64)>) -> Vec<Value> {
    current
        .iter()
        .map(|(name, (rx, tx))| {
            let rates = previous.and_then(|(old, secs)| {
                let (prx, ptx) = old.get(name)?;
                if secs <= 0.0 || !secs.is_finite() {
                    return None;
                }
                Some((
                    rx.checked_sub(*prx)? as f64 / secs,
                    tx.checked_sub(*ptx)? as f64 / secs,
                ))
            });
            json!({"interface":name,"rx_bytes":rx,"tx_bytes":tx,
            "rx_bytes_per_second":rates.map(|r|r.0),"tx_bytes_per_second":rates.map(|r|r.1)})
        })
        .collect()
}
fn disks(input: &str) -> Option<Vec<Value>> {
    let mut result = vec![];
    let mut mounts = BTreeSet::new();
    for line in input.lines().skip(1) {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.len() < 4 || result.len() >= 32 {
            return None;
        }
        let n = fields.len();
        let mount = fields[..n - 3].join(" ");
        let total = number(fields[n - 3])?;
        let used = number(fields[n - 2])?;
        let available = number(fields[n - 1])?;
        if !text(&mount, 256)
            || !mount.starts_with('/')
            || !mounts.insert(mount.clone())
            || total == 0
            || used > total
            || available > total
            || used.checked_add(available)? > total
        {
            return None;
        }
        result.push(json!({"mount":mount,"total_bytes":total,"used_bytes":used,
            "available_bytes":available,"used_percent":percent(used,used+available)?}));
    }
    (!result.is_empty()).then_some(result)
}

// Never invoke a shell; executables/arguments are fixed here except validated local unit names.
fn command(program: &str, args: &[&str], budget: Duration) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .env_clear()
        .env("LC_ALL", "C")
        .env("SYSTEMD_PAGER", "")
        .env("SYSTEMD_COLORS", "0");
    // Needed by systemctl --user inside a user service. These are socket
    // locations, never copied into the telemetry view or any error output.
    for key in ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = vec![];
        stdout.take(LIMIT as u64 + 1).read_to_end(&mut bytes).ok()?;
        (bytes.len() <= LIMIT).then_some(bytes)
    });
    let start = Instant::now();
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if start.elapsed() < budget => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader.join().ok().flatten()?;
    if !success {
        return None;
    }
    String::from_utf8(bytes).ok()
}
fn systemd_state(output: &str) -> Option<(&'static str, Option<u64>)> {
    let mut active = None;
    let mut substate = None;
    let mut restarts = None;
    let mut loaded = None;
    for line in output.lines() {
        let (key, value) = line.split_once('=')?;
        match key {
            "LoadState" => loaded = Some(value),
            "ActiveState" => active = Some(value),
            "SubState" => substate = Some(value),
            "NRestarts" => restarts = number(value),
            _ => {}
        }
    }
    if loaded != Some("loaded") {
        return Some(("unknown", restarts));
    }
    Some((
        match (active?, substate) {
            ("active", Some("running")) => "running",
            ("inactive", _) => "stopped",
            ("failed", _) => "failed",
            _ => "unknown",
        },
        restarts,
    ))
}
fn health(url: &str) -> Option<(u16, u64)> {
    let (target, path) = health_target(url)?;
    let start = Instant::now();
    let budget = Duration::from_millis(350);
    let mut stream = TcpStream::connect_timeout(&target, budget).ok()?;
    let remaining = budget
        .checked_sub(start.elapsed())
        .filter(|d| !d.is_zero())?;
    stream.set_read_timeout(Some(remaining)).ok()?;
    stream.set_write_timeout(Some(remaining)).ok()?;
    // Numeric loopback Host; no redirects, authentication, cookies, or response bodies.
    write!(
        stream,
        "GET {path} HTTP/1.0\r\nHost: {target}\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    let mut bytes = vec![];
    while bytes.len() < 256 && start.elapsed() < budget {
        stream
            .set_read_timeout(Some(
                budget
                    .saturating_sub(start.elapsed())
                    .max(Duration::from_millis(1)),
            ))
            .ok()?;
        let mut byte = [0];
        stream.read_exact(&mut byte).ok()?;
        bytes.push(byte[0]);
        if bytes.ends_with(b"\r\n") {
            break;
        }
    }
    if !bytes.ends_with(b"\r\n") {
        return None;
    }
    let line = std::str::from_utf8(&bytes).ok()?;
    let mut fields = line.split_whitespace();
    if !["HTTP/1.0", "HTTP/1.1"].contains(&fields.next()?) {
        return None;
    }
    let code = fields.next()?;
    if code.len() != 3 {
        return None;
    }
    let code: u16 = code.parse().ok()?;
    (100..=599)
        .contains(&code)
        .then_some((code, start.elapsed().as_millis() as u64))
}
fn project(p: &Project, now: u64) -> Value {
    let mut result = json!({"id":p.id,"name":p.name,"source":if p.systemd_unit.is_some(){"systemd"}else{"http"},
        "state":"unknown","checked_at":now,"restart_count":null,"http_status":null,"latency_ms":null});
    if let Some(unit) = &p.systemd_unit {
        let executable = if Path::new("/usr/bin/systemctl").exists() {
            "/usr/bin/systemctl"
        } else {
            "/bin/systemctl"
        };
        if let Some((state, restarts)) = command(
            executable,
            &[
                if p.scope == "user" {
                    "--user"
                } else {
                    "--system"
                },
                "--no-pager",
                "show",
                "--property=LoadState,ActiveState,SubState,NRestarts",
                "--",
                unit,
            ],
            Duration::from_millis(350),
        )
        .and_then(|v| systemd_state(&v))
        {
            result["state"] = json!(state);
            result["restart_count"] = json!(restarts);
        }
    } else if let Some(url) = &p.health_url {
        if let Some((code, latency)) = health(url) {
            result["state"] = json!(if (200..300).contains(&code) {
                "healthy"
            } else {
                "unhealthy"
            });
            result["http_status"] = json!(code);
            result["latency_ms"] = json!(latency);
        }
    }
    result
}

pub struct Sampler {
    config: Config,
    config_error: Option<&'static str>,
    previous_cpu: Option<Cpu>,
    previous_net: Option<(Net, Instant)>,
}
impl Sampler {
    pub fn new(root: &Path) -> Self {
        let (config, config_error) = Config::load(root);
        Self {
            config,
            config_error,
            previous_cpu: None,
            previous_net: None,
        }
    }
    pub fn sample(&mut self) -> Value {
        let now = notch_modules::captcha::now();
        let mut errors = vec![];
        if let Some(e) = self.config_error {
            errors.push(e);
        }
        let mut result = json!({"version":1,"sampled_at":now,"interval_seconds":10,
            "cpu_percent":null,"load_average":null,"memory":null,"swap":null,"disks":[],"network":[],
            "uptime_seconds":null,"projects_configured":!self.config.projects.is_empty(),"projects":[],"errors":[]});
        #[cfg(target_os = "linux")]
        {
            let read = |p: &str| read_bound(Path::new(p), LIMIT);
            let at = Instant::now();
            let current_cpu = read("/proc/stat").and_then(|v| cpu(&v));
            result["cpu_percent"] =
                json!(current_cpu
                    .and_then(|new| self.previous_cpu.and_then(|old| cpu_usage(old, new))));
            if result["cpu_percent"].is_null() {
                errors.push(if current_cpu.is_some() {
                    "cpu_warming_up"
                } else {
                    "cpu_unavailable"
                });
            }
            self.previous_cpu = current_cpu;
            if let Some((mem, swap)) = read("/proc/meminfo").and_then(|v| memory(&v)) {
                result["memory"] = mem;
                result["swap"] = swap;
            } else {
                errors.push("memory_unavailable");
            }
            result["load_average"] = json!(read("/proc/loadavg").and_then(|v| load(&v)));
            if result["load_average"].is_null() {
                errors.push("load_unavailable");
            }
            result["uptime_seconds"] = json!(read("/proc/uptime").and_then(|v| uptime(&v)));
            if result["uptime_seconds"].is_null() {
                errors.push("uptime_unavailable");
            }
            if let Some(net) = read("/proc/net/dev").and_then(|v| network(&v)) {
                result["network"] = json!(network_view(
                    &net,
                    self.previous_net
                        .as_ref()
                        .map(|(n, t)| (n, at.duration_since(*t).as_secs_f64()))
                ));
                self.previous_net = Some((net, at));
            } else {
                self.previous_net = None;
                errors.push("network_unavailable");
            }
            let executable = if Path::new("/usr/bin/df").exists() {
                "/usr/bin/df"
            } else {
                "/bin/df"
            };
            if let Some(ds) = command(
                executable,
                &[
                    "-l",
                    "-B1",
                    "--output=target,size,used,avail",
                    "-x",
                    "tmpfs",
                    "-x",
                    "devtmpfs",
                    "-x",
                    "squashfs",
                ],
                Duration::from_secs(1),
            )
            .and_then(|v| disks(&v))
            {
                result["disks"] = json!(ds);
            } else {
                errors.push("disks_unavailable");
            }
            let projects: Vec<_> = self
                .config
                .projects
                .iter()
                .map(|p| project(p, notch_modules::captcha::now()))
                .collect();
            if projects.iter().any(|p| p["state"] == "unknown") {
                errors.push("project_check_unavailable");
            }
            result["projects"] = json!(projects);
        }
        #[cfg(not(target_os = "linux"))]
        {
            errors.push("platform_unsupported");
        }
        result["errors"] = json!(errors);
        result
    }
}

#[cfg(test)]
#[path = "telemetry_tests.rs"]
mod tests;
