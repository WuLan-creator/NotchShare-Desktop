#![allow(clippy::expect_used)] // Fixture setup only; production has no expect/unwrap.
use super::*;

#[test]
fn linux_memory_uses_available_and_distinguishes_real_zero_swap() {
    let input = "MemTotal: 8192 kB\nMemFree: 100 kB\nMemAvailable: 2048 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n";
    let (mem, swap) = memory(input).expect("fixture");
    assert_eq!(mem["used_bytes"], 6144 * 1024);
    assert_eq!(mem["used_percent"], 75.0);
    assert_eq!(swap["total_bytes"], 0);
    assert!(swap["used_percent"].is_null());
    assert!(memory(&input.replace("MemAvailable: 2048 kB", "MemAvailable: 9000 kB")).is_none());
    assert!(
        memory(&input.replace("MemTotal: 8192 kB", "MemTotal: 18446744073709551615 kB")).is_none()
    );
    assert!(memory(&input.replace("MemAvailable: 2048 kB\n", "")).is_none());
    assert!(memory(&format!("{input}MemTotal: 1 kB\n")).is_none());
}

#[test]
fn linux_cpu_deltas_do_not_double_count_guests_or_hide_resets() {
    let a = cpu("cpu 100 0 100 800 0 0 0 0 20 0\ncpu0 1 1 1 1").expect("fixture");
    let b = cpu("cpu 125 0 125 850 0 0 0 0 40 0").expect("fixture");
    assert_eq!(cpu_usage(a, b), Some(50.0));
    assert!(cpu_usage(a, a).is_none());
    assert!(cpu_usage(b, a).is_none());
    assert!(cpu("cpu0 1 2 3 4").is_none());
    assert!(cpu("cpu 1 2 -3 4").is_none());
    assert!(load("NaN 0 0").is_none());
    assert!(load("0 -1 0").is_none());
    assert_eq!(load("0.5 1.5 2.5 1/40 1"), Some([0.5, 1.5, 2.5]));
    assert_eq!(uptime("123.99 456.0"), Some(123));
    assert!(uptime("-1 0").is_none());
    assert!(uptime("inf 0").is_none());
}

#[test]
fn linux_network_and_df_are_bounded_and_preserve_unknown_first_rates() {
    let text = "Inter-|Receive|Transmit\n face |bytes\n lo: 10 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0\n eth0: 100 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n";
    let before = network(text).expect("fixture");
    let after = network(
        &text
            .replace("eth0: 100", "eth0: 300")
            .replace(" 200 0", " 600 0"),
    )
    .expect("fixture");
    assert_eq!(before.len(), 1);
    assert!(network_view(&before, None)[0]["rx_bytes_per_second"].is_null());
    let view = network_view(&after, Some((&before, 10.0)));
    assert_eq!(view[0]["rx_bytes_per_second"], 20.0);
    assert_eq!(view[0]["tx_bytes_per_second"], 40.0);
    assert!(network_view(&before, Some((&after, 10.0)))[0]["rx_bytes_per_second"].is_null());
    assert!(network(&text.replace("eth0: 100", "eth0: -1")).is_none());
    let ds =
        disks("Mounted on 1B-blocks Used Available\n/ 1000 400 500\n/data mount 2000 1000 900\n")
            .expect("fixture");
    assert_eq!(ds[0]["total_bytes"], 1000);
    assert_eq!(ds[1]["mount"], "/data mount");
    assert!((ds[0]["used_percent"].as_f64().expect("fixture") - 44.44444444).abs() < 0.0001);
    assert!(disks("header\n/ 100 90 90\n").is_none());
    assert!(disks("header\n/ 0 0 0\n").is_none());
    assert!(disks(&format!(
        "header\n{}",
        (0..33)
            .map(|i| format!("/disk{i} 100 50 40\n"))
            .collect::<String>()
    ))
    .is_none());
}

#[test]
fn local_project_allowlist_rejects_remote_urls_commands_paths_and_duplicate_ids() {
    let good = json!({"version":1,"future":true,"projects":[
        {"id":"web","name":"网站","systemd_unit":"example@one.service","scope":"user"},
        {"id":"health","name":"本机健康","health_url":"http://127.0.0.1:8080/health"}
    ]});
    assert!(Config::parse(good.to_string().as_bytes()).is_some());
    for bad in [
        "--help.service",
        "/tmp/web.service",
        "web.service;touch",
        "a\nb.service",
        "web.socket",
    ] {
        let mut v = good.clone();
        v["projects"][0]["systemd_unit"] = json!(bad);
        assert!(Config::parse(v.to_string().as_bytes()).is_none());
    }
    for url in [
        "https://127.0.0.1:8080/",
        "http://example.com:8080/",
        "http://localhost:8080/",
        "http://127.0.0.1.evil:8080/",
        "http://127.0.0.2:8080/",
        "http://127.0.0.1:0/",
        "http://127.0.0.1:8080/health?token=CANARY",
        "http://user:pass@127.0.0.1:8080/",
        "http://127.0.0.1:8080/ HTTP/1.0\r\nAuthorization: CANARY",
    ] {
        assert!(health_target(url).is_none());
    }
    assert!(health_target("http://[::1]:8080/").is_some());
    let mut both = good.clone();
    both["projects"][0]["health_url"] = json!("http://127.0.0.1:8080/");
    assert!(Config::parse(both.to_string().as_bytes()).is_none());
    let mut duplicate = good.clone();
    duplicate["projects"][1]["id"] = json!("web");
    assert!(Config::parse(duplicate.to_string().as_bytes()).is_none());
    assert!(Config::parse(
        json!({"version":1,"projects":vec![good["projects"][0].clone();17]})
            .to_string()
            .as_bytes()
    )
    .is_none());
}

#[test]
fn systemd_results_do_not_guess_missing_or_transitioning_services_are_running() {
    assert_eq!(
        systemd_state("LoadState=loaded\nActiveState=active\nSubState=running\nNRestarts=3\n"),
        Some(("running", Some(3)))
    );
    assert_eq!(
        systemd_state("LoadState=loaded\nActiveState=failed\nNRestarts=4\n"),
        Some(("failed", Some(4)))
    );
    assert_eq!(
        systemd_state("LoadState=not-found\nActiveState=inactive\nNRestarts=0\n"),
        Some(("unknown", Some(0)))
    );
    assert_eq!(
        systemd_state("LoadState=loaded\nActiveState=activating\nNRestarts=0\n"),
        Some(("unknown", Some(0)))
    );
    assert_eq!(
        systemd_state("LoadState=loaded\nActiveState=active\nSubState=exited\nNRestarts=0\n"),
        Some(("unknown", Some(0)))
    );
    assert_eq!(systemd_state("CANARY-secret-error"), None);
}

#[test]
fn loopback_health_does_not_follow_redirects_or_forward_response_bodies() {
    use std::net::TcpListener;
    let listener = TcpListener::bind("127.0.0.1:0").expect("fixture");
    let port = listener.local_addr().expect("fixture").port();
    let worker = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().expect("fixture");
        socket
            .set_read_timeout(Some(Duration::from_secs(1)))
            .expect("fixture");
        let mut bytes = vec![];
        while bytes.len() < 1024 && !bytes.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            socket.read_exact(&mut byte).expect("fixture request");
            bytes.push(byte[0]);
        }
        let _ = socket.write_all(
            b"HTTP/1.1 302 Found\r\nLocation: https://external.invalid/\r\n\r\nCANARY-BODY-SECRET",
        );
    });
    let p = Project {
        id: "test".into(),
        name: "fixture".into(),
        systemd_unit: None,
        scope: system_scope(),
        health_url: Some(format!("http://127.0.0.1:{port}/health")),
    };
    let value = project(&p, 123);
    worker.join().expect("fixture");
    assert_eq!(value["state"], "unhealthy");
    assert_eq!(value["http_status"], 302);
    let output = value.to_string();
    for forbidden in [
        "CANARY",
        "Location",
        "http://",
        "health_url",
        "systemd_unit",
    ] {
        assert!(!output.contains(forbidden));
    }
}

#[cfg(target_os = "linux")]
#[test]
fn live_linux_sample_reads_proc_disk_and_preserves_real_measurements() {
    let mut sampler = Sampler {
        config: Config::default(),
        config_error: None,
        previous_cpu: None,
        previous_net: None,
    };
    let first = sampler.sample();
    assert!(first["memory"]["total_bytes"]
        .as_u64()
        .is_some_and(|v| v > 0));
    assert!(first["uptime_seconds"].is_u64());
    assert!(first["disks"].as_array().is_some_and(|v| !v.is_empty()));
    assert!(first["cpu_percent"].is_null());
    std::thread::sleep(Duration::from_millis(25));
    let second = sampler.sample();
    assert!(second["cpu_percent"]
        .as_f64()
        .is_some_and(|v| (0.0..=100.0).contains(&v)));
    assert_eq!(second["projects_configured"], false);
    assert_eq!(second["projects"], json!([]));
}

#[cfg(target_os = "linux")]
#[test]
fn linux_read_only_helpers_bound_output_and_reap_timed_out_children() {
    let start = Instant::now();
    assert!(command("/usr/bin/sleep", &["2"], Duration::from_millis(40)).is_none());
    assert!(start.elapsed() < Duration::from_secs(1));
    assert!(command(
        "/usr/bin/head",
        &["-c", "131073", "/dev/zero"],
        Duration::from_secs(1)
    )
    .is_none());
}
