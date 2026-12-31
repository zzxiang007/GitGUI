use crate::types::{UpdateCheckResult, UpdateState};
use crate::util::{temp_dir, unix_ms};
use regex::Regex;
use sha2::{Digest, Sha512};
use std::fs;
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const MIRROR_FEED: &str = "https://ghproxy.net/https://github.com/zzxiang007/GitGUI/releases/latest/download";
const DIRECT_FEED: &str = "https://github.com/zzxiang007/GitGUI/releases/latest/download";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone)]
struct PendingInfo {
    feed: String,
    version: String,
    path: String,
    sha512: Option<String>,
}

struct Inner {
    state: UpdateState,
    feeds: Vec<String>,
    feed_index: usize,
    ready_file: Option<String>,
    pending: Option<PendingInfo>,
}

static INNER: LazyLock<Mutex<Inner>> = LazyLock::new(|| {
    Mutex::new(Inner {
        state: UpdateState { status: "idle".into(), version: String::new(), percent: 0 },
        feeds: Vec::new(),
        feed_index: 0,
        ready_file: None,
        pending: None,
    })
});

static CHECK_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn current_state() -> UpdateState {
    INNER.lock().unwrap().state.clone()
}

fn emit_state(app: Option<&AppHandle>, state: UpdateState) {
    INNER.lock().unwrap().state = state.clone();
    if let Some(app) = app {
        let _ = app.emit("updater:state", &state);
    }
}

pub fn state() -> UpdateState {
    current_state()
}

fn resolve_feeds() -> Vec<String> {
    if let Ok(custom) = std::env::var("GITGUI_UPDATE_FEED") {
        let list: Vec<String> = custom.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        if !list.is_empty() {
            return list;
        }
    }
    vec![MIRROR_FEED.to_string(), DIRECT_FEED.to_string()]
}

fn curl_exe() -> &'static str {
    if cfg!(windows) { "curl.exe" } else { "curl" }
}

fn short_error(msg: &str) -> String {
    let low = msg.to_lowercase();
    let not_found = Regex::new(r"404|cannot find channel|channel_file_not_found").unwrap();
    if not_found.is_match(&low) {
        return "更新源尚未发布最新版本".into();
    }
    let net = Regex::new(r"enotfound|econnrefused|econnreset|etimedout|eai_again|net::err|socket hang up|err_internet_disconnected|could not resolve|failed to connect|timeout").unwrap();
    if net.is_match(&low) {
        return "无法连接更新服务器".into();
    }
    let first = msg.split('\n').next().unwrap_or("").trim();
    if first.is_empty() {
        "未知错误".into()
    } else {
        first.chars().take(120).collect()
    }
}

struct LatestInfo {
    version: String,
    path: String,
    sha512: Option<String>,
}

fn parse_latest(yml: &str) -> Option<LatestInfo> {
    let mut version = String::new();
    let mut path = String::new();
    let mut sha512: Option<String> = None;
    let re_version = Regex::new(r#"^version:\s*['"]?([^'"\s#]+)"#).ok()?;
    let re_path = Regex::new(r#"^path:\s*['"]?([^'"\s#]+)"#).ok()?;
    let re_sha = Regex::new(r#"^\s*sha512:\s*['"]?([A-Za-z0-9+/=]+)"#).ok()?;
    for line in yml.lines() {
        let line = line.trim_end();
        if version.is_empty() {
            if let Some(c) = re_version.captures(line) {
                version = c[1].to_string();
            }
        }
        if path.is_empty() {
            if let Some(c) = re_path.captures(line) {
                path = c[1].to_string();
            }
        }
        if sha512.is_none() {
            if let Some(c) = re_sha.captures(line) {
                sha512 = Some(c[1].to_string());
            }
        }
    }
    if version.is_empty() {
        return None;
    }
    if path.is_empty() {
        path = format!("GitGUI-{}-win-x64-setup.exe", version);
    }
    Some(LatestInfo { version, path, sha512 })
}

fn semver_parts(v: &str) -> (Vec<u64>, Option<String>) {
    let s = v.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match s.split_once('-') {
        Some((a, b)) => (a, Some(b.to_string())),
        None => (s, None),
    };
    let nums = core
        .split('.')
        .map(|p| p.split('+').next().unwrap_or("").parse::<u64>().unwrap_or(0))
        .collect();
    (nums, pre)
}

fn semver_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (pa, prea) = semver_parts(a);
    let (pb, preb) = semver_parts(b);
    let max_len = pa.len().max(pb.len()).max(3);
    for i in 0..max_len {
        let x = pa.get(i).copied().unwrap_or(0);
        let y = pb.get(i).copied().unwrap_or(0);
        if x != y {
            return x.cmp(&y);
        }
    }
    match (prea, preb) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(x), Some(y)) => x.cmp(&y),
    }
}

fn fetch_latest(feed: &str) -> Result<LatestInfo, String> {
    let url = format!("{}/latest.yml", feed.trim_end_matches('/'));
    let r = crate::util::run_program(
        curl_exe(),
        &[
            "-fsSL".into(),
            "--connect-timeout".into(),
            "8".into(),
            "--max-time".into(),
            "20".into(),
            "-H".into(),
            "Cache-Control: no-cache".into(),
            url.into(),
        ],
        None,
        &[],
        None,
        Some(25000),
        None,
    );
    if r.code != 0 {
        let raw = if !r.stderr.trim().is_empty() { r.stderr.trim().to_string() } else { "curl failed".into() };
        return Err(raw);
    }
    let text = String::from_utf8_lossy(&r.stdout).into_owned();
    parse_latest(&text).ok_or_else(|| "更新清单格式错误".into())
}

fn check_now_locked(app: Option<&AppHandle>) -> UpdateCheckResult {
    let (status, version) = {
        let inner = INNER.lock().unwrap();
        (inner.state.status.clone(), inner.state.version.clone())
    };
    if status == "ready" {
        return UpdateCheckResult { status: "ready".into(), version: Some(version), message: None };
    }
    if status == "downloading" {
        return UpdateCheckResult { status: "downloading".into(), version: Some(version), message: None };
    }
    if status == "available" {
        return UpdateCheckResult { status: "available".into(), version: Some(version), message: None };
    }
    {
        let mut inner = INNER.lock().unwrap();
        if inner.feeds.is_empty() {
            inner.feeds = resolve_feeds();
        }
        if inner.feeds.is_empty() {
            drop(inner);
            return UpdateCheckResult { status: "error".into(), version: None, message: Some("未配置更新源".into()) };
        }
        if inner.feed_index >= inner.feeds.len() {
            inner.feed_index = 0;
        }
    }
    let current_version = env!("CARGO_PKG_VERSION");
    let mut last_error: Option<String> = None;
    loop {
        let (feed, index, total) = {
            let inner = INNER.lock().unwrap();
            if inner.feed_index >= inner.feeds.len() {
                break;
            }
            (inner.feeds[inner.feed_index].clone(), inner.feed_index, inner.feeds.len())
        };
        let _ = index;
        let _ = total;
        emit_state(app, UpdateState { status: "checking".into(), version: String::new(), percent: 0 });
        match fetch_latest(&feed) {
            Err(e) => {
                last_error = Some(e);
                let mut inner = INNER.lock().unwrap();
                inner.feed_index += 1;
                continue;
            }
            Ok(info) => {
                if semver_cmp(&info.version, current_version) != std::cmp::Ordering::Greater {
                    let mut inner = INNER.lock().unwrap();
                    inner.feed_index = 0;
                    inner.pending = None;
                    let idle = UpdateState { status: "idle".into(), version: String::new(), percent: 0 };
                    inner.state = idle.clone();
                    drop(inner);
                    emit_state(app, idle);
                    return UpdateCheckResult { status: "latest".into(), version: Some(info.version), message: None };
                }
                {
                    let mut inner = INNER.lock().unwrap();
                    inner.feed_index = 0;
                    inner.ready_file = None;
                    inner.pending = Some(PendingInfo {
                        feed: feed.clone(),
                        version: info.version.clone(),
                        path: info.path.clone(),
                        sha512: info.sha512.clone(),
                    });
                    let available = UpdateState { status: "available".into(), version: info.version.clone(), percent: 0 };
                    inner.state = available.clone();
                    drop(inner);
                    emit_state(app, available);
                }
                return UpdateCheckResult {
                    status: "available".into(),
                    version: Some(info.version),
                    message: None,
                };
            }
        }
    }
    let message = last_error.map(|e| short_error(&e)).unwrap_or_else(|| "无法连接更新服务器".into());
    {
        let mut inner = INNER.lock().unwrap();
        inner.feed_index = 0;
    }
    emit_state(app, UpdateState { status: "idle".into(), version: String::new(), percent: 0 });
    UpdateCheckResult { status: "error".into(), version: None, message: Some(message) }
}

pub fn check_now(app: &AppHandle) -> UpdateCheckResult {
    let _guard = CHECK_LOCK.lock().unwrap();
    check_now_locked(Some(app))
}

pub fn download(app: &AppHandle) {
    let (info, state) = {
        let mut inner = INNER.lock().unwrap();
        if inner.state.status == "downloading" || inner.state.status == "ready" {
            return;
        }
        let Some(info) = inner.pending.clone() else { return };
        inner.ready_file = None;
        let state = UpdateState { status: "downloading".into(), version: info.version.clone(), percent: 0 };
        inner.state = state.clone();
        (info, state)
    };
    emit_state(Some(app), state);
    let app_clone = app.clone();
    thread::spawn(move || {
        download_update(Some(app_clone), &info.feed, &info.version, &info.path, info.sha512.as_deref());
    });
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for ch in s.bytes() {
        let val = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\r' | b'\n' | b' ' => continue,
            _ => return None,
        };
        buf = (buf << 6) | val as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn verify_sha512(path: &str, expected_b64: &str) -> bool {
    let Some(expected) = base64_decode(expected_b64) else { return false };
    let Ok(data) = fs::read(path) else { return false };
    let mut hasher = Sha512::new();
    hasher.update(&data);
    let digest = hasher.finalize();
    digest.as_slice() == expected.as_slice()
}

fn fetch_content_length(url: &str) -> Option<u64> {
    let r = crate::util::run_program(
        curl_exe(),
        &[
            "-fsSLI".into(),
            "--connect-timeout".into(),
            "8".into(),
            "--max-time".into(),
            "15".into(),
            url.into(),
        ],
        None,
        &[],
        None,
        Some(20000),
        None,
    );
    if r.code != 0 {
        return None;
    }
    let text = String::from_utf8_lossy(&r.stdout).into_owned();
    let re = Regex::new(r"(?i)^content-length:\s*(\d+)").ok()?;
    let mut len: Option<u64> = None;
    for line in text.lines() {
        let line = line.trim();
        if let Some(c) = re.captures(line) {
            len = c[1].parse::<u64>().ok();
        }
    }
    len
}

fn download_update(app: Option<AppHandle>, feed: &str, version: &str, filename: &str, expected_sha: Option<&str>) {
    let url = format!("{}/{}", feed.trim_end_matches('/'), filename);
    let target = temp_dir().join(format!("GitGUI-{}-win-x64-setup-{}.exe", version, std::process::id()));
    let target_s = target.to_string_lossy().to_string();
    let _ = fs::remove_file(&target);
    let total = fetch_content_length(&url).unwrap_or(0);
    let mut cmd = Command::new(curl_exe());
    cmd.args([
        "-fsSL",
        "--retry",
        "2",
        "--connect-timeout",
        "10",
        "--max-time",
        "600",
        "-o",
        &target_s,
        &url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => {
            download_failed(app, version);
            return;
        }
    };
    let mut last_percent = 0i64;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    if let Some(sha) = expected_sha {
                        if !verify_sha512(&target_s, sha) {
                            let _ = fs::remove_file(&target);
                            download_failed(app, version);
                            return;
                        }
                    }
                    {
                        let mut inner = INNER.lock().unwrap();
                        inner.ready_file = Some(target_s.clone());
                        inner.feed_index = 0;
                        inner.pending = None;
                    }
                    emit_state(
                        app.as_ref(),
                        UpdateState { status: "ready".into(), version: version.to_string(), percent: 100 },
                    );
                    return;
                }
                let _ = fs::remove_file(&target);
                download_failed(app, version);
                return;
            }
            Ok(None) => {
                if total > 0 {
                    if let Ok(meta) = fs::metadata(&target) {
                        let pct = ((meta.len() as f64 / total as f64) * 100.0).round() as i64;
                        let pct = pct.min(99);
                        if pct != last_percent && pct > 0 {
                            last_percent = pct;
                            let cur = current_state();
                            if cur.status == "downloading" {
                                emit_state(
                                    app.as_ref(),
                                    UpdateState { status: "downloading".into(), version: version.to_string(), percent: pct },
                                );
                            }
                        }
                    }
                }
                thread::sleep(Duration::from_millis(200));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = fs::remove_file(&target);
                download_failed(app, version);
                return;
            }
        }
    }
}

fn download_failed(app: Option<AppHandle>, version: &str) {
    let state = {
        let mut inner = INNER.lock().unwrap();
        if inner.state.status != "downloading" {
            return;
        }
        let next_feed = if inner.feeds.len() > 1 {
            inner.feed_index = (inner.feed_index + 1) % inner.feeds.len();
            Some(inner.feeds[inner.feed_index].clone())
        } else {
            None
        };
        if let Some(p) = inner.pending.as_mut() {
            if let Some(feed) = next_feed {
                p.feed = feed;
            }
        }
        let available = inner.pending.is_some();
        let state = UpdateState {
            status: if available { "available".into() } else { "idle".into() },
            version: if available { version.to_string() } else { String::new() },
            percent: 0,
        };
        inner.state = state.clone();
        state
    };
    emit_state(app.as_ref(), state);
}

pub fn install(app: &AppHandle) {
    let (status, file) = {
        let inner = INNER.lock().unwrap();
        (inner.state.status.clone(), inner.ready_file.clone())
    };
    if status != "ready" {
        return;
    }
    let Some(file) = file else { return };
    let app_clone = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(50));
        let _ = Command::new(&file).args(["/S", "--updated", "--force-run"]).spawn();
        let _ = unix_ms();
        app_clone.exit(0);
    });
}

pub fn init(app: &AppHandle) {
    {
        let mut inner = INNER.lock().unwrap();
        inner.feeds = resolve_feeds();
        inner.feed_index = 0;
    }
    let packaged = !cfg!(debug_assertions);
    let dev_update = std::env::var("GITGUI_DEV_UPDATE").map(|v| v == "1").unwrap_or(false);
    if !packaged && !dev_update {
        return;
    }
    let app_clone = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(6000));
        loop {
            let st = current_state().status;
            if st == "idle" {
                let _ = check_now(&app_clone);
            }
            thread::sleep(Duration::from_millis(4 * 60 * 60 * 1000));
        }
    });
}