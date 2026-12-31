use crate::store;
use crate::types::*;
use crate::util::*;
use regex::Regex;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::Duration;
use url::Url;

const KNOWN_TYPES: &[&str] = &[
    "feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert",
];
const MAX_PREVIEW_BYTES: usize = 24 * 1024 * 1024;
const FILE_BRANCH_MAX_BYTES: usize = 8 * 1024 * 1024;
const BLAME_MAX_LINES: usize = 5000;

#[derive(Clone, Debug)]
pub struct GitResult {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub overflow: bool,
}

impl GitResult {
    pub fn out(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
    pub fn err(&self) -> String {
        self.stderr.clone()
    }
}

pub struct GitOpts<'a> {
    pub input: Option<&'a str>,
    pub timeout_ms: Option<u64>,
    pub literal: bool,
    pub max_bytes: Option<usize>,
}

impl<'a> Default for GitOpts<'a> {
    fn default() -> Self {
        Self { input: None, timeout_ms: None, literal: false, max_bytes: None }
    }
}

fn make_git_args(args: &[&str], literal: bool) -> Vec<String> {
    let mut full = vec!["-c".to_string(), "core.quotepath=false".to_string()];
    if literal {
        full.push("--literal-pathspecs".to_string());
    }
    full.extend(args.iter().map(|s| s.to_string()));
    full
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn url_host_port(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    match url.port() {
        Some(port) => Some(format!("{}:{}", host, port)),
        None => Some(host.to_string()),
    }
}

fn credential_fill(repo: &str, url: &Url) -> Option<(String, String)> {
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url_host_port(url)?;
    let mut input = format!("protocol={}\nhost={}\n", url.scheme(), host);
    let path = url.path().trim_start_matches('/');
    if !path.is_empty() {
        input.push_str(&format!("path={}\n", path));
    }
    if !url.username().is_empty() {
        input.push_str(&format!("username={}\n", url.username()));
    }
    input.push('\n');
    let mut cmd = Command::new("git");
    cmd.args(["-c", "core.quotepath=false", "credential", "fill"]);
    cmd.current_dir(repo);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GCM_INTERACTIVE", "never");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    let r = run_process(cmd, Some(input.into_bytes()), Some(10000), Some(64 * 1024));
    if r.timed_out || r.code != 0 {
        return None;
    }
    let out = String::from_utf8_lossy(&r.stdout);
    let mut username = None;
    let mut password = None;
    for line in out.lines() {
        if let Some(v) = line.strip_prefix("username=") {
            username = Some(v.to_string());
        } else if let Some(v) = line.strip_prefix("password=") {
            password = Some(v.to_string());
        }
    }
    match (username, password) {
        (Some(u), Some(p)) if !u.is_empty() && !p.is_empty() => Some((u, p)),
        _ => None,
    }
}

fn default_remote(cwd: &str) -> String {
    let b = run_git(cwd, &["symbolic-ref", "--short", "HEAD"], GitOpts { timeout_ms: Some(3000), ..Default::default() });
    let branch = b.out().trim().to_string();
    if !branch.is_empty() {
        let key = format!("branch.{}.remote", branch);
        let r = run_git(cwd, &["config", "--get", &key], GitOpts { timeout_ms: Some(3000), ..Default::default() });
        let remote = r.out().trim().to_string();
        if !remote.is_empty() {
            return remote;
        }
    }
    "origin".into()
}

fn remote_from_args(cwd: &str, sub: &str, args: &[&str]) -> String {
    let r = run_git(cwd, &["remote"], GitOpts { timeout_ms: Some(3000), ..Default::default() });
    let remotes: Vec<String> = r
        .out()
        .lines()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let mut skip_next = false;
    for tok in args.iter().skip(1) {
        if skip_next {
            skip_next = false;
            continue;
        }
        if *tok == "--" {
            continue;
        }
        if tok.starts_with('-') {
            if matches!(
                *tok,
                "--repo" | "--receive-pack" | "--exec" | "-o" | "--push-option" | "--recurse-submodules" | "--depth" | "--shallow-since" | "--shallow-exclude" | "--jobs" | "--filter"
            ) {
                skip_next = true;
            }
            continue;
        }
        if remotes.iter().any(|x| x == tok) {
            return (*tok).to_string();
        }
        if sub == "push" {
            return default_remote(cwd);
        }
        return default_remote(cwd);
    }
    default_remote(cwd)
}

/// 远端 URL 被 insteadOf 改写后，把原主机的已存凭据通过子进程环境注入到实际主机，避免反复弹授权窗口
fn resolve_rewritten_auth(cwd: &str, args: &[&str]) -> Option<(String, String)> {
    let sub = *args.first()?;
    if !matches!(sub, "push" | "fetch" | "pull") {
        return None;
    }
    let remote = remote_from_args(cwd, sub, args);
    if remote.is_empty() {
        return None;
    }
    let original = if sub == "push" {
        let push_key = format!("remote.{}.pushurl", remote);
        let r = run_git(cwd, &["config", "--get", &push_key], GitOpts { timeout_ms: Some(3000), ..Default::default() });
        let v = r.out().trim().to_string();
        if !v.is_empty() {
            v
        } else {
            let key = format!("remote.{}.url", remote);
            let r = run_git(cwd, &["config", "--get", &key], GitOpts { timeout_ms: Some(3000), ..Default::default() });
            let v = r.out().trim().to_string();
            if v.is_empty() {
                return None;
            }
            v
        }
    } else {
        let key = format!("remote.{}.url", remote);
        let r = run_git(cwd, &["config", "--get", &key], GitOpts { timeout_ms: Some(3000), ..Default::default() });
        let v = r.out().trim().to_string();
        if v.is_empty() {
            return None;
        }
        v
    };
    let actual_args: Vec<&str> = if sub == "push" {
        vec!["remote", "get-url", "--push", &remote]
    } else {
        vec!["remote", "get-url", &remote]
    };
    let actual_r = run_git(cwd, &actual_args, GitOpts { timeout_ms: Some(3000), ..Default::default() });
    let actual = actual_r.out().trim().to_string();
    if actual.is_empty() || actual == original {
        return None;
    }
    let orig_url = Url::parse(&original).ok()?;
    let act_url = Url::parse(&actual).ok()?;
    if !matches!(orig_url.scheme(), "http" | "https") || !matches!(act_url.scheme(), "http" | "https") {
        return None;
    }
    let orig_host = url_host_port(&orig_url)?;
    let act_host = url_host_port(&act_url)?;
    if orig_host == act_host && orig_url.scheme() == act_url.scheme() {
        return None;
    }
    if credential_fill(cwd, &act_url).is_some() {
        return None;
    }
    let (username, password) = credential_fill(cwd, &orig_url)?;
    let token = base64_encode(format!("{}:{}", username, password).as_bytes());
    let base = format!("{}://{}/", act_url.scheme(), act_host);
    Some((format!("http.{}.extraHeader", base), format!("Authorization: Basic {}", token)))
}

fn apply_config_env(cmd: &mut Command, key: &str, value: &str) {
    let count: usize = std::env::var("GIT_CONFIG_COUNT")
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    cmd.env("GIT_CONFIG_COUNT", (count + 1).to_string());
    cmd.env(format!("GIT_CONFIG_KEY_{}", count), key);
    cmd.env(format!("GIT_CONFIG_VALUE_{}", count), value);
}

fn git_command(cwd: &str, args: &[&str], literal: bool) -> Command {
    let mut cmd = Command::new("git");
    cmd.args(make_git_args(args, literal));
    cmd.current_dir(cwd);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    if let Some((key, value)) = resolve_rewritten_auth(cwd, args) {
        apply_config_env(&mut cmd, &key, &value);
    }
    cmd
}

pub fn run_git(cwd: &str, args: &[&str], opts: GitOpts) -> GitResult {
    let cmd = git_command(cwd, args, opts.literal);
    let r = run_process(cmd, opts.input.map(|s| s.as_bytes().to_vec()), opts.timeout_ms, opts.max_bytes);
    GitResult { code: r.code, stdout: r.stdout, stderr: r.stderr, overflow: r.overflow }
}

fn run_git_buf(cwd: &str, args: &[&str], timeout_ms: Option<u64>, max_bytes: Option<usize>) -> GitResult {
    run_git(cwd, args, GitOpts { timeout_ms, max_bytes: Some(max_bytes.unwrap_or(MAX_PREVIEW_BYTES)), ..Default::default() })
}

pub fn err_line(r: &GitResult, fallback: &str) -> String {
    let raw = if !r.stderr.is_empty() { r.stderr.trim().to_string() } else { r.out().trim().to_string() };
    if raw.is_empty() {
        return fallback.to_string();
    }
    let lines: Vec<&str> = raw
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with("hint:"))
        .take(3)
        .collect();
    if lines.is_empty() {
        fallback.to_string()
    } else {
        lines.join("\n")
    }
}

fn to_result(r: &GitResult) -> ActionResult {
    if r.code == 0 {
        ActionResult::ok()
    } else {
        ActionResult::err(err_line(r, "Git 命令执行失败"))
    }
}

fn normalize_status(c: &str) -> String {
    match c.chars().next() {
        Some('A') => "A".into(),
        Some('D') => "D".into(),
        Some('R') => "R".into(),
        Some('C') => "C".into(),
        Some('U') => "U".into(),
        _ => "M".into(),
    }
}

fn is_binary(buf: &[u8]) -> bool {
    buf.iter().take(8000).any(|b| *b == 0)
}

fn contains_regex(text: &str, pattern: &str) -> bool {
    Regex::new(pattern).map(|re| re.is_match(text)).unwrap_or(false)
}

fn read_git_blob(repo: &str, spec: &str) -> Option<Vec<u8>> {
    let r = run_git_buf(repo, &["cat-file", "blob", spec], Some(15000), Some(MAX_PREVIEW_BYTES));
    if r.code == 0 {
        Some(r.stdout)
    } else {
        None
    }
}

pub fn read_preview_file(repo: &str, rel_path: &str, staged: bool, hash: Option<&str>) -> Option<Vec<u8>> {
    if let Some(h) = hash {
        if let Some(b) = read_git_blob(repo, &format!("{}:{}", h, rel_path)) {
            return Some(b);
        }
        return read_git_blob(repo, &format!("{}^:{}", h, rel_path));
    }
    if staged {
        if let Some(b) = read_git_blob(repo, &format!(":{}", rel_path)) {
            return Some(b);
        }
        return read_git_blob(repo, &format!("HEAD:{}", rel_path));
    }
    let root = normalize_path(repo);
    let rel = rel_path.replace('\\', "/");
    let full = normalize_path(&format!("{}/{}", root.replace('\\', "/"), rel));
    let root_cmp = root.replace('/', "\\");
    let full_cmp = full.replace('/', "\\");
    let prefix = if root_cmp.ends_with('\\') { root_cmp.clone() } else { format!("{}\\", root_cmp) };
    if full_cmp == root_cmp || full_cmp.starts_with(&prefix) {
        if let Ok(meta) = fs::metadata(&full) {
            if meta.is_file() {
                if meta.len() as usize > MAX_PREVIEW_BYTES {
                    return None;
                }
                if let Ok(buf) = fs::read(&full) {
                    return Some(buf);
                }
            }
        }
    }
    read_git_blob(repo, &format!("HEAD:{}", rel))
}

pub fn top_level(raw_path: &str) -> Result<String, String> {
    let p = normalize_path(raw_path);
    let r = run_git(&p, &["rev-parse", "--show-toplevel"], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    if r.code != 0 {
        return Err("不是 Git 仓库".into());
    }
    Ok(normalize_path(r.out().trim()))
}

pub fn get_pending_state(repo_path: &str) -> String {
    let mut dir = Path::new(repo_path).join(".git");
    let meta = fs::metadata(&dir);
    match meta {
        Ok(m) if m.is_dir() => {}
        _ => {
            let g = run_git(repo_path, &["rev-parse", "--absolute-git-dir"], GitOpts { timeout_ms: Some(5000), ..Default::default() });
            if g.code != 0 {
                return String::new();
            }
            let p = g.out().trim().to_string();
            if p.is_empty() {
                return String::new();
            }
            dir = PathBuf::from(p);
        }
    }
    if dir.as_os_str().is_empty() {
        return String::new();
    }
    for name in ["rebase-merge", "rebase-apply"] {
        if dir.join(name).exists() {
            return "rebase".into();
        }
    }
    for (file, state) in [("MERGE_HEAD", "merge"), ("REVERT_HEAD", "revert"), ("CHERRY_PICK_HEAD", "cherry-pick")] {
        if dir.join(file).exists() {
            return state.into();
        }
    }
    String::new()
}

fn parse_numstat(out: &str) -> HashMap<String, (i64, i64)> {
    let mut map = HashMap::new();
    let tokens: Vec<&str> = out.split('\0').collect();
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = tokens[i];
        if tok.is_empty() {
            i += 1;
            continue;
        }
        let parts: Vec<&str> = tok.split('\t').collect();
        if parts.len() < 3 {
            i += 1;
            continue;
        }
        let mut p = parts[2].to_string();
        if p.is_empty() {
            let old_p = tokens.get(i + 1).copied();
            let new_p = tokens.get(i + 2).copied();
            i += 2;
            p = new_p.or(old_p).unwrap_or("").to_string();
        }
        let a = if parts[0] == "-" { 0 } else { parts[0].parse::<i64>().unwrap_or(0) };
        let d = if parts[1] == "-" { 0 } else { parts[1].parse::<i64>().unwrap_or(0) };
        if !p.is_empty() {
            map.insert(p, (a, d));
        }
        i += 1;
    }
    map
}

pub fn get_status(repo_path: &str) -> Result<RepoStatus, String> {
    let (r, pending) = std::thread::scope(|s| {
        let h1 = s.spawn(|| {
            run_git(
                repo_path,
                &["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"],
                GitOpts { timeout_ms: Some(20000), ..Default::default() },
            )
        });
        let h2 = s.spawn(|| get_pending_state(repo_path));
        (
            h1.join().unwrap_or(GitResult { code: -1, stdout: vec![], stderr: "status failed".into(), overflow: false }),
            h2.join().unwrap_or_default(),
        )
    });
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let out = r.out();
    let tokens: Vec<&str> = out.split('\0').collect();
    let mut head = String::new();
    let mut branch = String::new();
    let mut detached = false;
    let mut unborn = false;
    let mut upstream: Option<String> = None;
    let mut ahead = 0i64;
    let mut behind = 0i64;
    let mut staged: Vec<FileEntry> = Vec::new();
    let mut unstaged: Vec<FileEntry> = Vec::new();

    let mut i = 0usize;
    while i < tokens.len() {
        let t = tokens[i];
        if t.is_empty() {
            i += 1;
            continue;
        }
        if let Some(oid) = t.strip_prefix("# branch.oid ") {
            if oid == "(initial)" {
                unborn = true;
            } else {
                head = oid.to_string();
            }
            i += 1;
            continue;
        }
        if let Some(h) = t.strip_prefix("# branch.head ") {
            if h == "(detached)" {
                detached = true;
            } else {
                branch = h.to_string();
            }
            i += 1;
            continue;
        }
        if let Some(u) = t.strip_prefix("# branch.upstream ") {
            upstream = Some(u.to_string());
            i += 1;
            continue;
        }
        if t.starts_with("# branch.ab ") {
            if let Ok(re) = Regex::new(r"\+(\d+)\s+-(\d+)") {
                if let Some(c) = re.captures(t) {
                    ahead = c.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
                    behind = c.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
                }
            }
            i += 1;
            continue;
        }
        let type_ch = t.chars().next().unwrap_or('\0');
        if (type_ch == '1' || type_ch == '2' || type_ch == 'u') && t.chars().nth(1) == Some(' ') {
            let parts: Vec<&str> = t.split(' ').collect();
            let xy = parts.get(1).copied().unwrap_or("..");
            let mut path = String::new();
            let mut old_path: Option<String> = None;
            if type_ch == '1' {
                if parts.len() > 8 {
                    path = parts[8..].join(" ");
                }
            } else if type_ch == '2' {
                if parts.len() > 9 {
                    path = parts[9..].join(" ");
                }
                i += 1;
                old_path = tokens.get(i).map(|s| s.to_string());
            } else if parts.len() > 10 {
                path = parts[10..].join(" ");
            }
            if !path.is_empty() {
                if type_ch == 'u' {
                    unstaged.push(FileEntry { path, old_path: None, status: "U".into(), additions: 0, deletions: 0 });
                } else {
                    let x = xy.chars().next().unwrap_or('.');
                    let y = xy.chars().nth(1).unwrap_or('.');
                    if x != '.' {
                        staged.push(FileEntry {
                            path: path.clone(),
                            old_path: old_path.clone(),
                            status: normalize_status(&x.to_string()),
                            additions: 0,
                            deletions: 0,
                        });
                    }
                    if y != '.' {
                        unstaged.push(FileEntry {
                            path,
                            old_path,
                            status: normalize_status(&y.to_string()),
                            additions: 0,
                            deletions: 0,
                        });
                    }
                }
            }
            i += 1;
            continue;
        }
        if let Some(rest) = t.strip_prefix("? ") {
            if !rest.is_empty() {
                unstaged.push(FileEntry { path: rest.to_string(), old_path: None, status: "?".into(), additions: 0, deletions: 0 });
            }
            i += 1;
            continue;
        }
        i += 1;
    }

    if detached {
        let short: String = head.chars().take(7).collect();
        branch = if short.is_empty() { "HEAD".into() } else { short };
    }
    let name = basename(repo_path);
    Ok(RepoStatus {
        path: repo_path.to_string(),
        name: if name.is_empty() { repo_path.to_string() } else { name },
        head,
        branch: if branch.is_empty() { "HEAD".into() } else { branch },
        detached,
        unborn,
        upstream,
        ahead,
        behind,
        pending,
        staged,
        unstaged,
    })
}

fn new_file_diff(repo_path: &str, file_path: &str) -> Result<DiffResult, String> {
    let full = Path::new(repo_path).join(file_path);
    let meta = fs::metadata(&full).map_err(|e| e.to_string())?;
    if meta.len() > 1_500_000 {
        return Ok(DiffResult::note("文件过大，无法内联预览"));
    }
    let buf = fs::read(&full).map_err(|e| e.to_string())?;
    if buf.contains(&0) {
        return Ok(DiffResult::binary());
    }
    let raw = String::from_utf8_lossy(&buf);
    let mut all_lines = split_lines_crlf(&raw);
    if all_lines.last().map(|s| s.is_empty()).unwrap_or(false) {
        all_lines.pop();
    }
    let total = all_lines.len();
    let mut shown: Vec<String> = all_lines
        .iter()
        .take(4000)
        .map(|l| {
            if l.chars().count() > 800 {
                format!("{}…", l.chars().take(800).collect::<String>())
            } else {
                l.clone()
            }
        })
        .collect();
    if total > 4000 {
        shown.push(format!("… 已截断，共 {} 行", total));
    }
    let header = format!(
        "diff --git a/{p} b/{p}\nnew file mode 100644\n--- /dev/null\n+++ b/{p}\n@@ -0,0 +1,{n} @@\n",
        p = file_path,
        n = total
    );
    let body = shown.iter().map(|l| format!("+{}", l)).collect::<Vec<_>>().join("\n");
    let mut result = DiffResult::text(format!("{}{}", header, body));
    result.additions = total as i64;
    result.deletions = 0;
    Ok(result)
}

pub fn diff_file(repo_path: &str, file_path: &str, staged: bool, untracked: bool) -> Result<DiffResult, String> {
    if !staged && untracked {
        return new_file_diff(repo_path, file_path);
    }
    let r = if staged {
        run_git(
            repo_path,
            &["diff", "--cached", "--no-color", "--no-ext-diff", "-U3", "--", file_path],
            GitOpts { timeout_ms: Some(20000), literal: true, ..Default::default() },
        )
    } else {
        run_git(
            repo_path,
            &["diff", "--no-color", "--no-ext-diff", "-U3", "--", file_path],
            GitOpts { timeout_ms: Some(20000), literal: true, ..Default::default() },
        )
    };
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let out = r.out();
    if !staged && out.is_empty() {
        let chk = run_git(
            repo_path,
            &["ls-files", "--error-unmatch", "--", file_path],
            GitOpts { timeout_ms: Some(5000), ..Default::default() },
        );
        if chk.code != 0 {
            return new_file_diff(repo_path, file_path);
        }
        return Ok(DiffResult::text(String::new()));
    }
    if contains_regex(&out, r"(?m)^Binary files .* differ$") {
        return Ok(DiffResult::binary());
    }
    if r.stdout.len() > 6_000_000 {
        return Ok(DiffResult::note("差异过大，无法内联预览"));
    }
    Ok(DiffResult::text(out))
}

pub fn stage_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let input = paths.join("\0");
    let r = run_git(
        repo_path,
        &["add", "--pathspec-from-file=-", "--pathspec-file-nul"],
        GitOpts { input: Some(&input), timeout_ms: Some(60000), literal: true, ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    Ok(())
}

pub fn unstage_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let input = paths.join("\0");
    let mut r = run_git(
        repo_path,
        &["restore", "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"],
        GitOpts { input: Some(&input), timeout_ms: Some(60000), literal: true, ..Default::default() },
    );
    if r.code != 0 {
        r = run_git(
            repo_path,
            &["rm", "--cached", "-r", "--pathspec-from-file=-", "--pathspec-file-nul"],
            GitOpts { input: Some(&input), timeout_ms: Some(60000), literal: true, ..Default::default() },
        );
    }
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    Ok(())
}

pub fn discard_files(repo_path: &str, paths: &[String]) -> Result<(), String> {
    let st = get_status(repo_path)?;
    let untracked: HashSet<String> = st.unstaged.iter().filter(|f| f.status == "?").map(|f| f.path.clone()).collect();
    let mut tracked: Vec<String> = Vec::new();
    for p in paths {
        if untracked.contains(p) {
            remove_file_force(&Path::new(repo_path).join(p));
        } else {
            tracked.push(p.clone());
        }
    }
    if !tracked.is_empty() {
        let input = tracked.join("\0");
        let r = run_git(
            repo_path,
            &["restore", "--pathspec-from-file=-", "--pathspec-file-nul"],
            GitOpts { input: Some(&input), timeout_ms: Some(30000), literal: true, ..Default::default() },
        );
        if r.code != 0 {
            return Err(err_line(&r, "Git 命令执行失败"));
        }
    }
    Ok(())
}

pub fn commit_changes(repo_path: &str, title: &str, desc: &str) -> ActionResult {
    let t = title.trim();
    if t.is_empty() {
        return ActionResult::err("提交说明不能为空");
    }
    let mut msg = t.to_string();
    if !desc.trim().is_empty() {
        msg.push_str("\n\n");
        msg.push_str(desc.trim());
    }
    let r = run_git(
        repo_path,
        &["commit", "-F", "-"],
        GitOpts { input: Some(&msg), timeout_ms: Some(30000), ..Default::default() },
    );
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    ActionResult::ok()
}

fn rev_parse_ok(repo_path: &str, r: &str) -> bool {
    run_git(repo_path, &["rev-parse", "-q", "--verify", r], GitOpts { timeout_ms: Some(5000), ..Default::default() }).code == 0
}

pub fn discard_all_changes(repo_path: &str) -> ActionResult {
    let r = run_git(repo_path, &["reset", "--hard", "HEAD"], GitOpts { timeout_ms: Some(30000), ..Default::default() });
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    let c = run_git(repo_path, &["clean", "-fd"], GitOpts { timeout_ms: Some(30000), ..Default::default() });
    if c.code != 0 {
        return ActionResult::err(err_line(&c, "Git 命令执行失败"));
    }
    ActionResult::ok()
}

fn parse_ref_type(refname: &str, head: &str) -> Option<&'static str> {
    if refname.starts_with("refs/heads/") {
        Some(if head == "*" { "head" } else { "branch" })
    } else if refname.starts_with("refs/remotes/") {
        if refname.ends_with("/HEAD") {
            None
        } else {
            Some("remote")
        }
    } else if refname.starts_with("refs/tags/") {
        Some("tag")
    } else {
        None
    }
}

fn ref_display_name(refname: &str) -> String {
    for prefix in ["refs/heads/", "refs/remotes/", "refs/tags/"] {
        if let Some(rest) = refname.strip_prefix(prefix) {
            return rest.to_string();
        }
    }
    refname.to_string()
}

fn parse_log_commits(out: &str, ref_map: Option<&HashMap<String, Vec<CommitRef>>>) -> Vec<CommitSummary> {
    let mut commits = Vec::new();
    for rec in out.split('\x1e') {
        let trimmed_start = rec.trim_start_matches(['\r', '\n']);
        if trimmed_start.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed_start.split('\x1f').collect();
        let get = |i: usize| parts.get(i).copied().unwrap_or("");
        let hash = get(0).to_string();
        let body = get(6).trim().to_string();
        let parents: Vec<String> = get(7).split(' ').filter(|s| !s.is_empty()).map(|s| s.to_string()).collect();
        let refs = ref_map.and_then(|m| m.get(&hash)).cloned().unwrap_or_default();
        commits.push(CommitSummary {
            hash: hash.clone(),
            short_hash: get(1).to_string(),
            author: get(2).to_string(),
            email: get(3).to_string(),
            date: get(4).to_string(),
            subject: get(5).to_string(),
            body,
            parents,
            refs,
        });
    }
    commits
}

pub fn list_commits(repo_path: &str, limit: i64, path: Option<&str>) -> Vec<CommitSummary> {
    let limit_s = limit.to_string();
    let log_fmt = "%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%P%x1e";
    let fmt_arg = format!("--format={}", log_fmt);
    let (r, refs_r) = std::thread::scope(|s| {
        let h1 = s.spawn(|| {
            let mut args: Vec<&str> = vec!["log", "--all", "--date-order", "-n", &limit_s, "--date=iso-strict", &fmt_arg];
            if let Some(p) = path {
                args.push("--");
                args.push(p);
            }
            run_git(repo_path, &args, GitOpts { timeout_ms: Some(20000), literal: path.is_some(), ..Default::default() })
        });
        let h2 = s.spawn(|| {
            run_git(
                repo_path,
                &[
                    "for-each-ref",
                    "--format=%(objectname)%1f%(refname)%1f%(HEAD)",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
                GitOpts { timeout_ms: Some(10000), ..Default::default() },
            )
        });
        (h1.join().unwrap(), h2.join().unwrap())
    });
    if r.code != 0 {
        return Vec::new();
    }
    let mut ref_map: HashMap<String, Vec<CommitRef>> = HashMap::new();
    if refs_r.code == 0 {
        for line in refs_r.out().lines() {
            if line.is_empty() {
                continue;
            }
            let parts: Vec<&str> = line.split('\x1f').collect();
            let hash = parts.first().copied().unwrap_or("");
            let refname = parts.get(1).copied().unwrap_or("");
            let head = parts.get(2).copied().unwrap_or("");
            if hash.is_empty() || refname.is_empty() {
                continue;
            }
            let Some(ty) = parse_ref_type(refname, head) else { continue };
            ref_map.entry(hash.to_string()).or_default().push(CommitRef { name: ref_display_name(refname), r#type: ty.into() });
        }
    }
    let rank = |t: &str| match t {
        "head" => 0,
        "branch" => 1,
        "tag" => 2,
        "remote" => 3,
        _ => 4,
    };
    for list in ref_map.values_mut() {
        list.sort_by(|a, b| rank(&a.r#type).cmp(&rank(&b.r#type)).then_with(|| a.name.cmp(&b.name)));
    }
    let commits = parse_log_commits(&r.out(), Some(&ref_map));
    commits
}

pub fn list_worktree_files(repo_path: &str) -> Result<Vec<String>, String> {
    let r = run_git(
        repo_path,
        &["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        GitOpts { timeout_ms: Some(20000), ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let out = r.out();
    let mut set: HashSet<String> = HashSet::new();
    for p in out.split('\0') {
        if !p.is_empty() {
            set.insert(p.to_string());
        }
    }
    let mut files: Vec<String> = set.into_iter().collect();
    files.sort();
    Ok(files)
}

pub fn list_file_commits(repo_path: &str, path: &str, limit: i64) -> Vec<CommitSummary> {
    let limit_s = limit.to_string();
    let log_fmt = "%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%P%x1e";
    let fmt_arg = format!("--format={}", log_fmt);
    let r = run_git(
        repo_path,
        &[
            "log",
            "--all",
            "--topo-order",
            "-n",
            &limit_s,
            "--date=iso-strict",
            &fmt_arg,
            "--",
            path,
        ],
        GitOpts { timeout_ms: Some(20000), literal: true, ..Default::default() },
    );
    if r.code != 0 {
        return Vec::new();
    }
    let commits = parse_log_commits(&r.out(), None);
    commits
}

pub fn commit_detail(repo_path: &str, hash: &str) -> Result<CommitDetail, String> {
    let r = run_git(
        repo_path,
        &[
            "show",
            "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%P",
            "--raw",
            "-z",
            "--no-renames",
            "--first-parent",
            hash,
        ],
        GitOpts { timeout_ms: Some(30000), ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let out = r.out();
    let tokens: Vec<&str> = out.split('\0').collect();
    let header = tokens.first().copied().unwrap_or("");
    let hparts: Vec<&str> = header.split('\x1f').collect();
    let get = |i: usize| hparts.get(i).copied().unwrap_or("");
    let mut files_by_path: HashMap<String, CommitFile> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut i = 1usize;
    while i < tokens.len() {
        let raw = tokens[i];
        if raw.is_empty() {
            i += 1;
            continue;
        }
        let tok = raw.strip_prefix('\n').unwrap_or(raw);
        if tok.starts_with(':') {
            let status_char = tok.trim_end().chars().last().unwrap_or('M');
            i += 1;
            let p = tokens.get(i).copied().unwrap_or("");
            if !p.is_empty() && !files_by_path.contains_key(p) {
                files_by_path.insert(
                    p.to_string(),
                    CommitFile { path: p.to_string(), status: normalize_status(&status_char.to_string()), additions: 0, deletions: 0 },
                );
                order.push(p.to_string());
            }
        }
        i += 1;
    }
    let parents: Vec<String> = get(7).split(' ').filter(|s| !s.is_empty()).map(|s| s.to_string()).collect();
    let files = order.into_iter().filter_map(|p| files_by_path.remove(&p)).collect();
    Ok(CommitDetail {
        hash: if get(0).is_empty() { hash.to_string() } else { get(0).to_string() },
        short_hash: if get(1).is_empty() { hash.chars().take(7).collect() } else { get(1).to_string() },
        author: get(2).to_string(),
        email: get(3).to_string(),
        date: get(4).to_string(),
        subject: get(5).to_string(),
        body: get(6).trim().to_string(),
        parents,
        refs: Vec::new(),
        files,
    })
}

pub fn commit_file_diff(repo_path: &str, hash: &str, file_path: &str) -> Result<DiffResult, String> {
    let r = run_git(
        repo_path,
        &["show", "--format=", "--no-color", "-U3", "--first-parent", hash, "--", file_path],
        GitOpts { timeout_ms: Some(20000), literal: true, ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let out = r.out();
    if contains_regex(&out, r"(?m)^Binary files .* differ$") {
        return Ok(DiffResult::binary());
    }
    if r.stdout.len() > 6_000_000 {
        return Ok(DiffResult::note("差异过大，无法内联预览"));
    }
    Ok(DiffResult::text(out))
}

pub fn list_branches(repo_path: &str) -> Result<Vec<BranchInfo>, String> {
    let r = run_git(
        repo_path,
        &["for-each-ref", "--format=%(refname:short)%1f%(HEAD)%1f%(committerdate:unix)%1f%(subject)", "refs/heads"],
        GitOpts { timeout_ms: Some(10000), ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let mut rows: Vec<BranchInfo> = Vec::new();
    for line in r.out().lines() {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x1f').collect();
        let name = parts.first().copied().unwrap_or("");
        let head = parts.get(1).copied().unwrap_or("");
        let ts = parts.get(2).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
        let subject = parts.get(3).copied().unwrap_or("");
        rows.push(BranchInfo { name: name.into(), current: head == "*", last_commit: ts * 1000, subject: subject.into() });
    }
    rows.sort_by(|a, b| {
        if a.current != b.current {
            if a.current { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater }
        } else {
            a.name.cmp(&b.name)
        }
    });
    Ok(rows)
}

pub fn switch_branch(repo_path: &str, name: &str) -> ActionResult {
    let r = run_git(repo_path, &["switch", name], GitOpts { timeout_ms: Some(30000), ..Default::default() });
    to_result(&r)
}

pub fn create_branch(repo_path: &str, name: &str) -> ActionResult {
    let n = name.trim();
    if n.is_empty() {
        return ActionResult::err("分支名不能为空");
    }
    let r = run_git(repo_path, &["switch", "-c", n], GitOpts { timeout_ms: Some(30000), ..Default::default() });
    to_result(&r)
}

pub fn delete_branch(repo_path: &str, name: &str) -> ActionResult {
    let r = run_git(repo_path, &["branch", "-d", name], GitOpts { timeout_ms: Some(20000), ..Default::default() });
    to_result(&r)
}

pub fn list_remote_branches(repo_path: &str) -> Vec<RemoteBranchInfo> {
    let r = run_git(
        repo_path,
        &["for-each-ref", "--format=%(refname:short)%1f%(committerdate:unix)%1f%(subject)", "refs/remotes"],
        GitOpts { timeout_ms: Some(10000), ..Default::default() },
    );
    if r.code != 0 {
        return Vec::new();
    }
    let mut rows = Vec::new();
    for line in r.out().lines() {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x1f').collect();
        let full_name = parts.first().copied().unwrap_or("");
        if full_name.is_empty() || full_name.ends_with("/HEAD") {
            continue;
        }
        let Some(slash) = full_name.find('/') else { continue };
        if slash == 0 {
            continue;
        }
        let ts = parts.get(1).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
        let subject = parts.get(2).copied().unwrap_or("");
        rows.push(RemoteBranchInfo {
            full_name: full_name.into(),
            remote: full_name[..slash].into(),
            branch: full_name[slash + 1..].into(),
            last_commit: ts * 1000,
            subject: subject.into(),
        });
    }
    rows.sort_by(|a, b| b.last_commit.cmp(&a.last_commit));
    rows
}

pub fn checkout_remote(repo_path: &str, full_name: &str) -> ActionResult {
    let Some(slash) = full_name.find('/') else { return ActionResult::err("无效的远程分支") };
    if slash == 0 {
        return ActionResult::err("无效的远程分支");
    }
    let short = &full_name[slash + 1..];
    if !rev_parse_ok(repo_path, &format!("refs/remotes/{}", full_name)) {
        return ActionResult::err("远程分支不存在");
    }
    if rev_parse_ok(repo_path, &format!("refs/heads/{}", short)) {
        return switch_branch(repo_path, short);
    }
    let r = run_git(
        repo_path,
        &["switch", "-c", short, "--track", full_name],
        GitOpts { timeout_ms: Some(30000), ..Default::default() },
    );
    to_result(&r)
}

pub fn list_tags(repo_path: &str) -> Vec<TagInfo> {
    let r = run_git(
        repo_path,
        &["for-each-ref", "--format=%(refname:short)%1f%(creatordate:unix)%1f%(subject)", "refs/tags"],
        GitOpts { timeout_ms: Some(10000), ..Default::default() },
    );
    if r.code != 0 {
        return Vec::new();
    }
    let mut rows = Vec::new();
    for line in r.out().lines() {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x1f').collect();
        let name = parts.first().copied().unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let ts = parts.get(1).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
        let subject = parts.get(2).copied().unwrap_or("");
        rows.push(TagInfo { name: name.into(), last_commit: ts * 1000, subject: subject.into() });
    }
    rows.sort_by(|a, b| b.last_commit.cmp(&a.last_commit));
    rows
}

pub fn create_tag(repo_path: &str, name: &str) -> ActionResult {
    let n = name.trim();
    if n.is_empty() {
        return ActionResult::err("标签名不能为空");
    }
    if !rev_parse_ok(repo_path, "HEAD") {
        return ActionResult::err("还没有提交，无法创建标签");
    }
    if rev_parse_ok(repo_path, &format!("refs/tags/{}", n)) {
        return ActionResult::err("标签已存在");
    }
    let r = run_git(repo_path, &["tag", n], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    to_result(&r)
}

pub fn push_tag(repo_path: &str, name: &str) -> ActionResult {
    if name.is_empty() {
        return ActionResult::err("无效的标签");
    }
    let remotes_r = run_git(repo_path, &["remote"], GitOpts { timeout_ms: Some(5000), ..Default::default() });
    let remotes: Vec<String> = remotes_r.out().lines().map(|s| s.trim().to_string()).collect();
    if !remotes.iter().any(|r| r == "origin") {
        return ActionResult::err("没有名为 origin 的远端");
    }
    let spec = format!("refs/tags/{}", name);
    let r = run_git(repo_path, &["push", "origin", &spec], GitOpts { timeout_ms: Some(120000), ..Default::default() });
    to_result(&r)
}

pub fn list_stashes(repo_path: &str) -> Vec<StashEntry> {
    let r = run_git(
        repo_path,
        &["stash", "list", "--format=%gd%x1f%gs%x1f%ci"],
        GitOpts { timeout_ms: Some(10000), ..Default::default() },
    );
    if r.code != 0 {
        return Vec::new();
    }
    let mut rows = Vec::new();
    for line in r.out().lines() {
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\x1f').collect();
        let rf = parts.first().copied().unwrap_or("");
        if rf.is_empty() {
            continue;
        }
        rows.push(StashEntry {
            r#ref: rf.into(),
            message: parts.get(1).copied().unwrap_or("").into(),
            date: parts.get(2).copied().unwrap_or("").into(),
        });
    }
    rows
}

pub fn stash_save(repo_path: &str, message: &str) -> ActionResult {
    let msg = if message.trim().is_empty() { "gitgui-stash" } else { message.trim() };
    let r = run_git(repo_path, &["stash", "push", "-u", "-m", msg], GitOpts { timeout_ms: Some(60000), ..Default::default() });
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    if contains_regex(&format!("{}{}", r.out(), r.err()), r"(?i)No local changes to save") {
        return ActionResult::err("没有可暂存的改动");
    }
    ActionResult::ok()
}

pub fn fetch_remote(repo_path: &str) -> ActionResult {
    let r = run_git(repo_path, &["fetch", "--prune"], GitOpts { timeout_ms: Some(120000), ..Default::default() });
    to_result(&r)
}

pub fn push_remote(repo_path: &str) -> ActionResult {
    let r = run_git(repo_path, &["push"], GitOpts { timeout_ms: Some(120000), ..Default::default() });
    if r.code == 0 {
        return ActionResult::ok();
    }
    let msg = if !r.stderr.is_empty() { r.stderr.clone() } else { r.out() };
    if contains_regex(&msg, r"(?i)has no upstream branch|set-upstream") {
        let b = run_git(repo_path, &["symbolic-ref", "--short", "HEAD"], GitOpts { timeout_ms: Some(5000), ..Default::default() });
        let branch = b.out().trim().to_string();
        let remotes_r = run_git(repo_path, &["remote"], GitOpts { timeout_ms: Some(5000), ..Default::default() });
        let remotes: Vec<String> = remotes_r.out().lines().filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string()).collect();
        if !branch.is_empty() && remotes.iter().any(|x| x == "origin") {
            let up = run_git(repo_path, &["push", "-u", "origin", &branch], GitOpts { timeout_ms: Some(120000), ..Default::default() });
            return to_result(&up);
        }
    }
    ActionResult::err(err_line(&r, "Git 命令执行失败"))
}

pub fn clone_repo(url: &str, dir: &str) -> ActionResult {
    let u = url.trim();
    let d = normalize_path(dir.trim());
    if u.is_empty() || d.is_empty() || d == "." {
        return ActionResult::err("请填写仓库地址和本地目录");
    }
    let parent = dirname(&d);
    let base = basename(&d);
    let r = run_git(
        &parent,
        &["clone", "--", u, &base],
        GitOpts { timeout_ms: Some(300000), ..Default::default() },
    );
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    ActionResult::ok()
}

pub fn apply_hunk(repo_path: &str, file_path: &str, staged: bool, patch: &str) -> ActionResult {
    if file_path.is_empty()
        || patch.is_empty()
        || !contains_regex(patch, r"(?m)^diff --git ")
        || !contains_regex(patch, r"(?m)^@@ ")
    {
        return ActionResult::err("无法生成补丁");
    }
    let text = if patch.ends_with('\n') { patch.to_string() } else { format!("{}\n", patch) };
    let args: Vec<&str> = if staged {
        vec!["apply", "--cached", "--whitespace=nowarn", "--reverse"]
    } else {
        vec!["apply", "--cached", "--whitespace=nowarn"]
    };
    let r = run_git(repo_path, &args, GitOpts { input: Some(&text), timeout_ms: Some(20000), ..Default::default() });
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    ActionResult::ok()
}

fn escape_ignore_line(p: &str) -> String {
    let mut s = p.replace('\\', "/");
    if s.starts_with('#') || s.starts_with('!') {
        s = format!("\\{}", s);
    }
    if s.ends_with(' ') {
        let trimmed = s.trim_end_matches(' ');
        let count = s.chars().count() - trimmed.chars().count();
        s = format!("{}{}", trimmed, "\\ ".repeat(count));
    }
    s
}

pub fn ignore_paths(repo_path: &str, paths: &[String]) -> ActionResult {
    let clean: Vec<String> = paths.iter().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect();
    if clean.is_empty() {
        return ActionResult::ok();
    }
    let file = Path::new(repo_path).join(".gitignore");
    let cur = fs::read_to_string(&file).unwrap_or_default();
    let mut existing: HashSet<String> = cur.lines().map(|l| l.trim().to_string()).collect();
    let mut added: Vec<String> = Vec::new();
    for p in &clean {
        let line = escape_ignore_line(p);
        if existing.insert(line.clone()) {
            added.push(line);
        }
    }
    if added.is_empty() {
        return ActionResult::ok();
    }
    let prefix = if !cur.is_empty() && !cur.ends_with('\n') { "\n" } else { "" };
    let content = format!("{}{}{}\n", cur, prefix, added.join("\n"));
    if let Err(e) = fs::write(&file, content) {
        return ActionResult::err(e.to_string());
    }
    ActionResult::ok()
}

// ---------- 仓库统计 ----------
#[derive(Clone, Default)]
struct AuthorAcc {
    commits: i64,
    additions: i64,
    deletions: i64,
}

#[derive(Clone, Default)]
struct CommitAcc {
    date: String,
    additions: i64,
    deletions: i64,
}

#[derive(Clone, Default)]
struct StatsAggregate {
    commits: i64,
    authors: HashMap<String, AuthorAcc>,
    author_order: Vec<String>,
    day_counts: HashMap<String, i64>,
    per_commit: Vec<CommitAcc>,
    type_counts: HashMap<String, i64>,
    type_order: Vec<String>,
    total_add: i64,
    total_del: i64,
}

struct StatsCacheEntry {
    head: String,
    agg: Arc<StatsAggregate>,
}

static STATS_CACHE: LazyLock<Mutex<VecDeque<(String, StatsCacheEntry)>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));
static STATS_RESULT_CACHE: LazyLock<Mutex<VecDeque<(String, StatsData)>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

fn empty_stats() -> StatsData {
    StatsData {
        overview: StatsOverview::default(),
        heatmap: Vec::new(),
        weeks: Vec::new(),
        contributors: Vec::new(),
        types: Vec::new(),
    }
}

fn read_stats_aggregate(repo_path: &str, head: &str) -> Result<StatsAggregate, String> {
    use std::io::{BufRead, BufReader};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;

    let mut cmd = Command::new("git");
    cmd.args([
        "-c",
        "core.quotepath=false",
        "log",
        "--date=short",
        "--format=%x1e%an%x1f%ad%x1f%s",
        "--numstat",
        "--no-renames",
        head,
    ]);
    cmd.current_dir(repo_path);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|_| "读取提交历史失败".to_string())?;
    let pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stderr_reader = thread::spawn(move || {
        use std::io::Read;
        let mut buf = Vec::new();
        if let Some(mut p) = stderr_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let timed_out = Arc::new(AtomicBool::new(false));
    let timed_out_timer = timed_out.clone();
    let timer = thread::spawn(move || {
        if done_rx.recv_timeout(Duration::from_millis(120000)).is_err() {
            timed_out_timer.store(true, Ordering::SeqCst);
            kill_pid(pid);
        }
    });

    let mut agg = StatsAggregate::default();
    let mut cur_commit: Option<usize> = None;
    let mut cur_author: Option<String> = None;
    let type_re = Regex::new(r"^([a-zA-Z]+)(?:\([^)]*\))?!?:\s").ok();
    if let Some(pipe) = stdout_pipe {
        let mut reader = BufReader::new(pipe);
        let mut raw_buf: Vec<u8> = Vec::new();
        loop {
            raw_buf.clear();
            match reader.read_until(b'\n', &mut raw_buf) {
                Ok(0) => break,
                Ok(_) => {}
                Err(_) => break,
            }
            while raw_buf.last() == Some(&b'\n') || raw_buf.last() == Some(&b'\r') {
                raw_buf.pop();
            }
            if raw_buf.is_empty() {
                continue;
            }
            let line = String::from_utf8_lossy(&raw_buf);
            let line = line.as_ref();
            if line.starts_with('\x1e') {
                let rest = &line[1..];
                let sep1 = rest.find('\x1f');
                let name = match sep1 {
                    Some(i) => &rest[..i],
                    None => "",
                };
                let (date, subject) = match sep1 {
                    Some(i) => {
                        let after = &rest[i + 1..];
                        match after.find('\x1f') {
                            Some(j) => (&after[..j], &after[j + 1..]),
                            None => (after, ""),
                        }
                    }
                    None => ("", ""),
                };
                if name.is_empty() || date.is_empty() {
                    cur_commit = None;
                    cur_author = None;
                    continue;
                }
                agg.commits += 1;
                *agg.day_counts.entry(date.to_string()).or_insert(0) += 1;
                let ty = type_re
                    .as_ref()
                    .and_then(|re| re.captures(subject))
                    .map(|c| c[1].to_lowercase())
                    .filter(|t| KNOWN_TYPES.contains(&t.as_str()))
                    .unwrap_or_else(|| "other".to_string());
                if !agg.type_counts.contains_key(&ty) {
                    agg.type_order.push(ty.clone());
                }
                *agg.type_counts.entry(ty).or_insert(0) += 1;
                if !agg.authors.contains_key(name) {
                    agg.author_order.push(name.to_string());
                }
                let acc = agg.authors.entry(name.to_string()).or_default();
                acc.commits += 1;
                cur_author = Some(name.to_string());
                cur_commit = Some(agg.per_commit.len());
                agg.per_commit.push(CommitAcc { date: date.to_string(), additions: 0, deletions: 0 });
                continue;
            }
            let (Some(ci), Some(author)) = (cur_commit, cur_author.as_ref()) else { continue };
            let Some(t1) = line.find('\t') else { continue };
            if t1 == 0 {
                continue;
            }
            let Some(t2_rel) = line[t1 + 1..].find('\t') else { continue };
            let t2 = t1 + 1 + t2_rel;
            let add_str = &line[..t1];
            let del_str = &line[t1 + 1..t2];
            if add_str != "-" {
                if let Ok(a) = add_str.parse::<i64>() {
                    if a != 0 {
                        agg.per_commit[ci].additions += a;
                        if let Some(acc) = agg.authors.get_mut(author) {
                            acc.additions += a;
                        }
                        agg.total_add += a;
                    }
                }
            }
            if del_str != "-" {
                if let Ok(d) = del_str.parse::<i64>() {
                    if d != 0 {
                        agg.per_commit[ci].deletions += d;
                        if let Some(acc) = agg.authors.get_mut(author) {
                            acc.deletions += d;
                        }
                        agg.total_del += d;
                    }
                }
            }
        }
    }
    let _ = done_tx.send(());
    let _ = timer.join();
    let status = child.wait();
    let stderr_bytes = stderr_reader.join().unwrap_or_default();
    if timed_out.load(Ordering::SeqCst) || status.map(|s| s.code() != Some(0)).unwrap_or(true) {
        let _ = String::from_utf8_lossy(&stderr_bytes);
        return Err("读取提交历史失败".into());
    }
    Ok(agg)
}

fn build_stats(agg: &StatsAggregate, file_count: i64) -> StatsData {
    use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate};
    if agg.commits == 0 {
        return empty_stats();
    }
    let today = Local::now().date_naive();
    let monday_offset = today.weekday().num_days_from_monday() as i64;
    let this_monday = today - ChronoDuration::days(monday_offset);
    let start = this_monday - ChronoDuration::days(25 * 7);
    let mut heatmap = Vec::with_capacity(26 * 7);
    for i in 0..(26 * 7) {
        let d = start + ChronoDuration::days(i);
        let key = d.format("%Y-%m-%d").to_string();
        let count = if d > today { -1 } else { *agg.day_counts.get(&key).unwrap_or(&0) };
        heatmap.push(HeatDay { date: key, count });
    }
    let mut week_dates: Vec<(NaiveDate, i64, i64)> = Vec::with_capacity(12);
    for i in (0..12).rev() {
        week_dates.push((this_monday - ChronoDuration::days(i as i64 * 7), 0, 0));
    }
    for c in &agg.per_commit {
        if let Ok(d) = NaiveDate::parse_from_str(&c.date, "%Y-%m-%d") {
            let ws = d - ChronoDuration::days(d.weekday().num_days_from_monday() as i64);
            if let Some(entry) = week_dates.iter_mut().find(|(date, _, _)| *date == ws) {
                entry.1 += c.additions;
                entry.2 += c.deletions;
            }
        }
    }
    let weeks: Vec<WeekStat> = week_dates
        .iter()
        .map(|(d, a, del)| WeekStat { label: format!("{}/{}", d.month(), d.day()), additions: *a, deletions: *del })
        .collect();
    let mut contributors: Vec<ContributorStat> = agg
        .author_order
        .iter()
        .filter_map(|name| {
            agg.authors.get(name).map(|v| ContributorStat {
                name: name.clone(),
                commits: v.commits,
                additions: v.additions,
                deletions: v.deletions,
            })
        })
        .collect();
    contributors.sort_by(|a, b| b.commits.cmp(&a.commits).then_with(|| b.additions.cmp(&a.additions)));
    contributors.truncate(5);
    let total_subj = if agg.commits == 0 { 1 } else { agg.commits };
    let mut types: Vec<TypeStat> = agg
        .type_order
        .iter()
        .filter_map(|ty| {
            agg.type_counts.get(ty).map(|count| TypeStat {
                r#type: ty.clone(),
                count: *count,
                percent: ((*count as f64 / total_subj as f64) * 100.0).round() as i64,
            })
        })
        .collect();
    types.sort_by(|a, b| b.count.cmp(&a.count));
    StatsData {
        overview: StatsOverview {
            commits: agg.commits,
            contributors: agg.authors.len() as i64,
            files: file_count,
            net_lines: agg.total_add - agg.total_del,
        },
        heatmap,
        weeks,
        contributors,
        types,
    }
}

fn stats_remember(cache_key: Option<&str>, data: StatsData) -> StatsData {
    let Some(key) = cache_key else { return data };
    let mut cache = STATS_RESULT_CACHE.lock().unwrap();
    if let Some(pos) = cache.iter().position(|(k, _)| k == key) {
        cache.remove(pos);
    }
    cache.push_back((key.to_string(), data.clone()));
    while cache.len() > 8 {
        cache.pop_front();
    }
    data
}

pub fn get_stats(repo_path: &str, result_key: Option<&str>) -> Result<StatsData, String> {
    let cache_key = result_key.map(|k| format!("{}\0{}", repo_path, k));
    if let Some(key) = &cache_key {
        let mut cache = STATS_RESULT_CACHE.lock().unwrap();
        if let Some(pos) = cache.iter().position(|(k, _)| k == key) {
            let (_, data) = cache.remove(pos).unwrap();
            cache.push_back((key.clone(), data.clone()));
            return Ok(data);
        }
    }
    let (ls_r, head_r) = std::thread::scope(|s| {
        let h1 = s.spawn(|| run_git(repo_path, &["ls-files", "-z"], GitOpts { timeout_ms: Some(15000), ..Default::default() }));
        let h2 = s.spawn(|| run_git(repo_path, &["rev-parse", "--verify", "HEAD"], GitOpts { timeout_ms: Some(5000), ..Default::default() }));
        (h1.join().unwrap(), h2.join().unwrap())
    });
    let head = if head_r.code == 0 { head_r.out().trim().to_string() } else { String::new() };
    if head.is_empty() {
        return Ok(empty_stats());
    }
    let file_count = if ls_r.code == 0 {
        ls_r.out().split('\0').filter(|p| !p.is_empty()).count() as i64
    } else {
        0
    };
    let cached = {
        let mut cache = STATS_CACHE.lock().unwrap();
        if let Some(pos) = cache.iter().position(|(repo, _)| repo == repo_path) {
            let (_, entry) = cache.remove(pos).unwrap();
            let hit = if entry.head == head { Some((entry.head.clone(), entry.agg.clone())) } else { None };
            cache.push_back((repo_path.to_string(), entry));
            hit
        } else {
            None
        }
    };
    if let Some((_, cached_agg)) = cached {
        let data = build_stats(&cached_agg, file_count);
        return Ok(stats_remember(cache_key.as_deref(), data));
    }
    let agg = read_stats_aggregate(repo_path, &head)?;
    if agg.commits == 0 {
        return Ok(stats_remember(cache_key.as_deref(), empty_stats()));
    }
    {
        let mut cache = STATS_CACHE.lock().unwrap();
        if let Some(pos) = cache.iter().position(|(repo, _)| repo == repo_path) {
            cache.remove(pos);
        }
        cache.push_back((repo_path.to_string(), StatsCacheEntry { head: head.clone(), agg: Arc::new(agg.clone()) }));
        while cache.len() > 4 {
            cache.pop_front();
        }
    }
    let data = build_stats(&agg, file_count);
    Ok(stats_remember(cache_key.as_deref(), data))
}

pub fn open_repo_at(raw_path: &str) -> OpenResult {
    match top_level(raw_path) {
        Ok(top) => {
            let recent = store::add_recent(&top);
            match get_status(&top) {
                Ok(status) => OpenResult { ok: true, error: None, status: Some(status), recent: Some(recent) },
                Err(e) => OpenResult { ok: false, error: Some(e), status: None, recent: None },
            }
        }
        Err(e) => OpenResult { ok: false, error: Some(if e.is_empty() { "打开仓库失败".into() } else { e }), status: None, recent: None },
    }
}

fn verify_ref(repo_path: &str, r: &str) -> bool {
    if r.is_empty() || r.starts_with('-') {
        return false;
    }
    let spec = format!("{}^{{commit}}", r);
    run_git(repo_path, &["rev-parse", "-q", "--verify", &spec], GitOpts { timeout_ms: Some(5000), ..Default::default() }).code == 0
}

fn compare_base_spec(repo_path: &str, base: &str, head: &str) -> (String, bool) {
    let r = run_git(repo_path, &["merge-base", base, head], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    let mb = if r.code == 0 { r.out().trim().to_string() } else { String::new() };
    if !mb.is_empty() {
        (mb, false)
    } else {
        (base.to_string(), true)
    }
}

fn parse_name_status(out: &str) -> Vec<(String, String)> {
    let tokens: Vec<&str> = out.split('\0').collect();
    let mut result: Vec<(String, String)> = Vec::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = tokens[i];
        if tok.is_empty() {
            i += 1;
            continue;
        }
        let status = tok.chars().next().unwrap_or('M');
        i += 1;
        let p = tokens.get(i).copied().unwrap_or("");
        if !p.is_empty() {
            let norm = if status == 'T' { "M".to_string() } else { normalize_status(&status.to_string()) };
            result.push((p.to_string(), norm));
        }
        i += 1;
    }
    result
}

pub fn compare_branches(repo_path: &str, base: &str, head: &str) -> Result<BranchCompare, String> {
    let range_spec = format!("{}...{}", base, head);
    let (ok_base, ok_head, cnt_r, mb) = std::thread::scope(|s| {
        let h1 = s.spawn(|| verify_ref(repo_path, base));
        let h2 = s.spawn(|| verify_ref(repo_path, head));
        let h3 = s.spawn(|| {
            run_git(
                repo_path,
                &["rev-list", "--left-right", "--count", &range_spec],
                GitOpts { timeout_ms: Some(15000), ..Default::default() },
            )
        });
        let h4 = s.spawn(|| {
            let r = run_git(repo_path, &["merge-base", base, head], GitOpts { timeout_ms: Some(10000), ..Default::default() });
            if r.code == 0 { r.out().trim().to_string() } else { String::new() }
        });
        (
            h1.join().unwrap_or(false),
            h2.join().unwrap_or(false),
            h3.join().unwrap_or(GitResult { code: -1, stdout: vec![], stderr: String::new(), overflow: false }),
            h4.join().unwrap_or_default(),
        )
    });
    if !ok_base {
        return Err("基准分支不存在".into());
    }
    if !ok_head {
        return Err("要对比的分支不存在".into());
    }
    let fallback = mb.is_empty();
    let from = if fallback { base.to_string() } else { mb.clone() };
    let to = head.to_string();
    let (ns_r, num_r) = std::thread::scope(|s| {
        let h2 = s.spawn(|| {
            run_git(
                repo_path,
                &["diff", "--no-renames", "--name-status", "-z", &from, &to],
                GitOpts { timeout_ms: Some(20000), ..Default::default() },
            )
        });
        let h3 = s.spawn(|| {
            run_git(
                repo_path,
                &["diff", "--no-renames", "--numstat", "-z", &from, &to],
                GitOpts { timeout_ms: Some(20000), ..Default::default() },
            )
        });
        (h2.join().unwrap(), h3.join().unwrap())
    });
    if ns_r.code != 0 {
        return Err(err_line(&ns_r, "Git 命令执行失败"));
    }
    let mut behind = 0i64;
    let mut ahead = 0i64;
    if cnt_r.code == 0 {
        let nums: Vec<i64> = cnt_r.out().split_whitespace().filter_map(|s| s.parse().ok()).collect();
        behind = nums.first().copied().unwrap_or(0);
        ahead = nums.get(1).copied().unwrap_or(0);
    }
    let status_list = parse_name_status(&ns_r.out());
    let num_map = if num_r.code == 0 { parse_numstat(&num_r.out()) } else { HashMap::new() };
    let mut files: Vec<CompareFile> = status_list
        .into_iter()
        .map(|(path, status)| {
            let (additions, deletions) = num_map.get(&path).copied().unwrap_or((0, 0));
            CompareFile { path, status, additions, deletions }
        })
        .collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(BranchCompare { base: base.to_string(), head: head.to_string(), ahead, behind, files, fallback, merge_base: mb })
}

pub fn compare_file_diff(repo_path: &str, base: &str, head: &str, path: &str, merge_base: Option<&str>) -> Result<DiffResult, String> {
    let (from, fallback) = match merge_base {
        Some(mb) => {
            let known = mb.trim();
            if known.is_empty() { (base.to_string(), true) } else { (known.to_string(), false) }
        }
        None => compare_base_spec(repo_path, base, head),
    };
    let from = if fallback { base.to_string() } else { from };
    let r = run_git(
        repo_path,
        &["diff", "--no-color", "-U3", "--no-renames", &from, head, "--", path],
        GitOpts { timeout_ms: Some(20000), literal: true, ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "Git 命令执行失败"));
    }
    let out = r.out();
    if contains_regex(&out, r"(?m)^Binary files .* differ$") {
        return Ok(DiffResult::binary());
    }
    if r.stdout.len() > 6_000_000 {
        return Ok(DiffResult::note("差异过大，无法内联预览"));
    }
    Ok(DiffResult::text(out))
}

fn safe_repo_rel(p: &str) -> Result<String, String> {
    let mut rel = p.replace('\\', "/");
    if let Some(rest) = rel.strip_prefix("./") {
        rel = rest.to_string();
    }
    let bytes = rel.as_bytes();
    let has_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if rel.is_empty() || rel.starts_with('/') || has_drive || rel.split('/').any(|s| s.is_empty() || s == "..") {
        return Err("非法文件路径".into());
    }
    Ok(rel)
}

fn normalize_eol_buffer(buf: &[u8]) -> Vec<u8> {
    let mut has_crlf = false;
    let mut i = 0usize;
    while i + 1 < buf.len() {
        if buf[i] == b'\r' && buf[i + 1] == b'\n' {
            has_crlf = true;
            break;
        }
        i += 1;
    }
    if !has_crlf {
        return buf.to_vec();
    }
    let mut out = Vec::with_capacity(buf.len());
    let mut j = 0usize;
    while j < buf.len() {
        if buf[j] == b'\r' && j + 1 < buf.len() && buf[j + 1] == b'\n' {
            j += 1;
            continue;
        }
        out.push(buf[j]);
        j += 1;
    }
    out
}

fn rewrite_no_index_headers(text: &str, rel: &str, old_missing: bool, new_missing: bool) -> String {
    let bin_re = Regex::new(r"^Binary files (a/old|/dev/null) and (b/new|/dev/null) differ$").ok();
    text.split('\n')
        .map(|line| {
            if line.starts_with("diff --git ") {
                return format!("diff --git a/{0} b/{0}", rel);
            }
            if line == "--- a/old" {
                return format!("--- a/{}", rel);
            }
            if line == "+++ b/new" {
                return format!("+++ b/{}", rel);
            }
            if let Some(re) = &bin_re {
                if let Some(c) = re.captures(line) {
                    let left = if old_missing || &c[1] == "/dev/null" { "/dev/null".to_string() } else { format!("a/{}", rel) };
                    let right = if new_missing || &c[2] == "/dev/null" { "/dev/null".to_string() } else { format!("b/{}", rel) };
                    return format!("Binary files {} and {} differ", left, right);
                }
            }
            line.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn file_branch_diff(repo_path: &str, branch: &str, path: &str) -> Result<FileBranchDiff, String> {
    if !verify_ref(repo_path, branch) {
        return Err("要对比的分支不存在".into());
    }
    let rel = safe_repo_rel(path)?;
    let spec = format!("{}:{}", branch, rel);
    let mut local_buf: Option<Vec<u8>> = None;
    let full = Path::new(repo_path).join(&rel);
    match fs::metadata(&full) {
        Ok(meta) => {
            if !meta.is_file() {
                return Err("只能对比普通文件".into());
            }
            if meta.len() as usize > FILE_BRANCH_MAX_BYTES {
                return Ok(FileBranchDiff {
                    text: String::new(),
                    binary: false,
                    note: Some("文件过大，无法内联对比".into()),
                    additions: 0,
                    deletions: 0,
                    branch_missing: false,
                    local_missing: false,
                });
            }
            local_buf = Some(fs::read(&full).map_err(|e| e.to_string())?);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    let type_r = run_git(repo_path, &["cat-file", "-t", &spec], GitOpts { timeout_ms: Some(8000), ..Default::default() });
    let mut branch_buf: Option<Vec<u8>> = None;
    let branch_exists = type_r.code == 0;
    let branch_type = if branch_exists { type_r.out().trim().to_string() } else { String::new() };
    if branch_exists && branch_type != "blob" {
        return Err("该路径在分支中不是普通文件".into());
    }
    let local_missing = local_buf.is_none();
    if branch_exists {
        let size_r = run_git(repo_path, &["cat-file", "-s", &spec], GitOpts { timeout_ms: Some(8000), ..Default::default() });
        let size = if size_r.code == 0 { size_r.out().trim().parse::<usize>().unwrap_or(0) } else { 0 };
        if size > FILE_BRANCH_MAX_BYTES {
            return Ok(FileBranchDiff {
                text: String::new(),
                binary: false,
                note: Some("文件过大，无法内联对比".into()),
                additions: 0,
                deletions: 0,
                branch_missing: false,
                local_missing,
            });
        }
        let blob_r = run_git_buf(repo_path, &["show", &spec], Some(20000), Some(FILE_BRANCH_MAX_BYTES + 1));
        if blob_r.code == -2 {
            return Ok(FileBranchDiff {
                text: String::new(),
                binary: false,
                note: Some("文件过大，无法内联对比".into()),
                additions: 0,
                deletions: 0,
                branch_missing: false,
                local_missing,
            });
        }
        if blob_r.code != 0 {
            return Err(err_line(&blob_r, "读取分支文件失败"));
        }
        branch_buf = Some(blob_r.stdout);
    }
    let branch_missing = branch_buf.is_none();
    let base = (branch_missing, local_missing);
    if branch_missing && local_missing {
        return Ok(FileBranchDiff {
            text: String::new(),
            binary: false,
            note: Some("工作区和分支中都没有这个文件".into()),
            additions: 0,
            deletions: 0,
            branch_missing: true,
            local_missing: true,
        });
    }
    let binary = branch_buf.as_ref().map(|b| is_binary(b)).unwrap_or(false)
        || local_buf.as_ref().map(|b| is_binary(b)).unwrap_or(false);
    if binary {
        let equal = match (&branch_buf, &local_buf) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        };
        if equal {
            return Ok(FileBranchDiff {
                text: String::new(),
                binary: false,
                note: None,
                additions: 0,
                deletions: 0,
                branch_missing: base.0,
                local_missing: base.1,
            });
        }
        return Ok(FileBranchDiff {
            text: String::new(),
            binary: true,
            note: None,
            additions: 0,
            deletions: 0,
            branch_missing: base.0,
            local_missing: base.1,
        });
    }
    let old_buf = branch_buf.as_ref().map(|b| normalize_eol_buffer(b));
    let new_buf = local_buf.as_ref().map(|b| normalize_eol_buffer(b));
    if let (Some(a), Some(b)) = (&old_buf, &new_buf) {
        if a == b {
            return Ok(FileBranchDiff {
                text: String::new(),
                binary: false,
                note: None,
                additions: 0,
                deletions: 0,
                branch_missing: base.0,
                local_missing: base.1,
            });
        }
    }
    let dir = temp_dir().join(format!("gitgui-fcmp-{}-{}", std::process::id(), unix_ms()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let result = (|| -> Result<FileBranchDiff, String> {
        if let Some(old) = &old_buf {
            fs::write(dir.join("old"), old).map_err(|e| e.to_string())?;
        }
        if let Some(new) = &new_buf {
            fs::write(dir.join("new"), new).map_err(|e| e.to_string())?;
        }
        let old_arg = if old_buf.is_some() { "old" } else { "/dev/null" };
        let new_arg = if new_buf.is_some() { "new" } else { "/dev/null" };
        let dir_s = dir.to_string_lossy().to_string();
        let r = run_git(
            &dir_s,
            &["-c", "core.autocrlf=false", "diff", "--no-color", "--no-index", "-U3", "--no-renames", "--", old_arg, new_arg],
            GitOpts { timeout_ms: Some(20000), max_bytes: Some(6_000_000), ..Default::default() },
        );
        if r.code == -2 {
            return Ok(FileBranchDiff {
                text: String::new(),
                binary: false,
                note: Some("差异过大，无法内联预览".into()),
                additions: 0,
                deletions: 0,
                branch_missing: base.0,
                local_missing: base.1,
            });
        }
        if r.code != 0 && r.code != 1 {
            return Err(err_line(&r, "读取文件对比失败"));
        }
        let mut text = r.out();
        if contains_regex(&text, r"(?m)^Binary files .* differ$") {
            return Ok(FileBranchDiff {
                text: String::new(),
                binary: true,
                note: None,
                additions: 0,
                deletions: 0,
                branch_missing: base.0,
                local_missing: base.1,
            });
        }
        text = rewrite_no_index_headers(&text, &rel, base.0, base.1);
        let (additions, deletions) = diff_stats(&text);
        Ok(FileBranchDiff {
            text,
            binary: false,
            note: None,
            additions,
            deletions,
            branch_missing: base.0,
            local_missing: base.1,
        })
    })();
    let _ = fs::remove_dir_all(&dir);
    result
}

pub fn file_at_commit(repo_path: &str, hash: &str, path: &str) -> Result<DiffResult, String> {
    let spec = format!("{}:{}", hash, path);
    let r = run_git_buf(repo_path, &["show", &spec], Some(20000), Some(6_000_000));
    if r.code == -2 {
        return Ok(DiffResult::note("文件过大，无法内联查看"));
    }
    if r.code != 0 {
        if contains_regex(&r.stderr, r"(?i)does not exist|exists on disk, but not in|invalid object name") {
            return Ok(DiffResult::note("该提交中不存在这个文件（可能已被删除或重命名）"));
        }
        return Err(err_line(&r, "读取文件失败"));
    }
    if is_binary(&r.stdout) {
        return Ok(DiffResult::binary());
    }
    Ok(DiffResult::text(r.out()))
}

pub fn blame_file(repo_path: &str, path: &str) -> Result<BlameData, String> {
    let tracked = run_git(
        repo_path,
        &["ls-files", "--error-unmatch", "--", path],
        GitOpts { timeout_ms: Some(8000), literal: true, ..Default::default() },
    );
    let has_head = rev_parse_ok(repo_path, "HEAD");
    if tracked.code != 0 || !has_head {
        return Ok(BlameData { lines: Vec::new(), total: 0, truncated: false, untracked: Some(true) });
    }
    let r = run_git(
        repo_path,
        &["blame", "--line-porcelain", "--", path],
        GitOpts { timeout_ms: Some(30000), literal: true, ..Default::default() },
    );
    if r.code != 0 {
        return Err(err_line(&r, "读取归属信息失败"));
    }
    let out = r.out();
    let raw_lines = split_lines_crlf(&out);
    let head_re = Regex::new(r"^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$").ok().unwrap();
    let zeros_re = Regex::new(r"^0+$").ok().unwrap();
    let mut meta: HashMap<String, (String, String, String)> = HashMap::new();
    let mut lines: Vec<BlameLine> = Vec::new();
    let mut total = 0i64;
    let mut i = 0usize;
    while i < raw_lines.len() {
        let head = &raw_lines[i];
        let Some(caps) = head_re.captures(head) else {
            i += 1;
            continue;
        };
        let hash = caps[1].to_string();
        let line_no = caps[2].parse::<i64>().unwrap_or(0);
        i += 1;
        let mut author = String::new();
        let mut ts = 0i64;
        let mut summary = String::new();
        let mut text = String::new();
        while i < raw_lines.len() {
            let l = &raw_lines[i];
            if let Some(rest) = l.strip_prefix('\t') {
                text = rest.to_string();
                i += 1;
                break;
            }
            if let Some(v) = l.strip_prefix("author ") {
                author = v.to_string();
            } else if let Some(v) = l.strip_prefix("author-time ") {
                ts = v.parse::<i64>().unwrap_or(0);
            } else if let Some(v) = l.strip_prefix("summary ") {
                summary = v.to_string();
            }
            i += 1;
        }
        total += 1;
        if lines.len() >= BLAME_MAX_LINES {
            continue;
        }
        let uncommitted = zeros_re.is_match(&hash);
        if !meta.contains_key(&hash) {
            use chrono::{SecondsFormat, Utc};
            let info = if uncommitted {
                ("未提交".to_string(), String::new(), "本地尚未提交的改动".to_string())
            } else {
                let date = if ts != 0 {
                    chrono::DateTime::<Utc>::from_timestamp(ts, 0)
                        .map(|d| d.to_rfc3339_opts(SecondsFormat::Millis, true))
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                let a = if author.is_empty() { "未知".to_string() } else { author.clone() };
                (a, date, summary.clone())
            };
            meta.insert(hash.clone(), info);
        }
        let info = meta.get(&hash).unwrap();
        lines.push(BlameLine {
            line: line_no,
            hash: if uncommitted { String::new() } else { hash.clone() },
            short_hash: hash.chars().take(7).collect(),
            author: info.0.clone(),
            date: info.1.clone(),
            summary: info.2.clone(),
            text,
            uncommitted,
        });
    }
    let total_len = lines.len() as i64;
    Ok(BlameData { lines, total, truncated: total > total_len, untracked: None })
}

#[cfg(test)]
mod auth_tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) {
        let st = Command::new("git")
            .args(args)
            .current_dir(dir)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(st.success(), "git {:?} failed", args);
    }

    fn tmp_repo(name: &str) -> PathBuf {
        let repo = std::env::temp_dir().join(format!("gitgui-auth-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        run(&repo, &["init", "-q"]);
        repo
    }

    #[test]
    fn base64_encodes_credentials() {
        assert_eq!(base64_encode(b"alice:secret"), "YWxpY2U6c2VjcmV0");
        assert_eq!(base64_encode(b"a"), "YQ==");
        assert_eq!(base64_encode(b"ab"), "YWI=");
        assert_eq!(base64_encode(b""), "");
    }

    #[test]
    fn reuses_original_host_credentials_for_rewritten_remote() {
        let repo = tmp_repo("rewrite");
        run(&repo, &["config", "credential.helper", ""]);
        run(&repo, &["config", "credential.https://proxy.example.test.helper", ""]);
        run(&repo, &["config", "credential.https://git.example.test.helper", ""]);
        run(
            &repo,
            &[
                "config",
                "--add",
                "credential.https://git.example.test.helper",
                "!f() { echo username=alice; echo password=secret; }; f",
            ],
        );
        run(&repo, &["config", "remote.origin.url", "https://git.example.test/team/repo.git"]);
        run(
            &repo,
            &[
                "config",
                "url.https://proxy.example.test/https://git.example.test/.insteadOf",
                "https://git.example.test/",
            ],
        );
        let repo_s = repo.to_string_lossy().to_string();
        let (key, value) = resolve_rewritten_auth(&repo_s, &["push"]).expect("should inject auth");
        assert_eq!(key, "http.https://proxy.example.test/.extraHeader");
        assert_eq!(value, "Authorization: Basic YWxpY2U6c2VjcmV0");
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn skips_injection_when_actual_host_has_credentials_or_not_rewritten() {
        let repo = tmp_repo("norewrite");
        run(&repo, &["config", "remote.origin.url", "https://git.example.test/team/repo.git"]);
        let repo_s = repo.to_string_lossy().to_string();
        assert!(resolve_rewritten_auth(&repo_s, &["push"]).is_none());
        let _ = fs::remove_dir_all(&repo);
    }
}