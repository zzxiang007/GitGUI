use crate::git::{err_line, run_git, GitOpts, GitResult};
use crate::smart_merge::smart_merge_block;
use crate::types::*;
use crate::util::{remove_file_force, split_lines_crlf};
use regex::Regex;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

const STASH_MSG: &str = "gitgui-autopull";

#[derive(Clone, Debug)]
struct Session {
    repo: String,
    op: String,
    phase: String,
    stashed: bool,
    pre_head: Option<String>,
    stash_ref: Option<String>,
    auto_close: bool,
}

static SESSION: LazyLock<Mutex<Option<Session>>> = LazyLock::new(|| Mutex::new(None));

fn get_session() -> Option<Session> {
    SESSION.lock().unwrap().clone()
}

fn set_session(s: Option<Session>) {
    *SESSION.lock().unwrap() = s;
}

pub fn reset_pull_session() {
    set_session(None);
}

fn err_out(msg: impl Into<String>) -> PullOutcome {
    PullOutcome { ok: false, error: Some(msg.into()), ..PullOutcome::ok() }
}

fn is_binary(buf: &[u8]) -> bool {
    buf.iter().take(8000).any(|b| *b == 0)
}

fn join_union(a: &str, b: &str) -> String {
    if a.is_empty() {
        return b.to_string();
    }
    if b.is_empty() {
        return a.to_string();
    }
    if a == b {
        return a.to_string();
    }
    format!("{}{}{}", a, if a.ends_with('\n') { "" } else { "\n" }, b)
}

#[derive(Clone, Debug)]
struct RawConflict {
    ours: String,
    theirs: String,
    base: Option<String>,
}

#[derive(Clone, Debug)]
enum RawSegment {
    Text(String),
    Conflict(RawConflict),
}

struct ParsedConflictFile {
    eol: String,
    segments: Vec<RawSegment>,
}

impl ParsedConflictFile {
    fn blocks(&self) -> Vec<&RawConflict> {
        self.segments
            .iter()
            .filter_map(|s| match s {
                RawSegment::Conflict(c) => Some(c),
                _ => None,
            })
            .collect()
    }
}

fn marker_size(line: &str, ch: char) -> Option<usize> {
    let count = line.chars().take_while(|c| *c == ch).count();
    if count < 7 {
        return None;
    }
    let rest: String = line.chars().skip(count).collect();
    if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
        Some(count)
    } else {
        None
    }
}

fn exact_marker(line: &str, ch: char, size: usize) -> bool {
    let count = line.chars().take_while(|c| *c == ch).count();
    if count < size {
        return false;
    }
    if count != size {
        return false;
    }
    let rest: String = line.chars().skip(count).collect();
    rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t')
}

pub fn parse_conflict_file(content: &str) -> ParsedConflictFile {
    let eol = if content.contains("\r\n") { "\r\n" } else { "\n" };
    let lines = split_lines_crlf(content);
    let mut segments: Vec<RawSegment> = Vec::new();
    let mut buf: Vec<String> = Vec::new();
    let flush = |buf: &mut Vec<String>, segments: &mut Vec<RawSegment>| {
        if !buf.is_empty() {
            segments.push(RawSegment::Text(buf.join("\n")));
            buf.clear();
        }
    };
    let mut i = 0usize;
    while i < lines.len() {
        let line = &lines[i];
        let Some(size) = marker_size(line, '<') else {
            buf.push(line.clone());
            i += 1;
            continue;
        };
        let mut ours: Vec<String> = Vec::new();
        let mut theirs: Vec<String> = Vec::new();
        let mut base: Option<Vec<String>> = None;
        let mut state = 0; // 0 ours, 1 base, 2 theirs
        let mut j = i + 1;
        let mut closed = false;
        while j < lines.len() {
            let l = &lines[j];
            if state == 0 && exact_marker(l, '|', size) {
                state = 1;
                base = Some(Vec::new());
                j += 1;
                continue;
            }
            if state != 2 && exact_marker(l, '=', size) {
                state = 2;
                j += 1;
                continue;
            }
            if state == 2 && exact_marker(l, '>', size) {
                closed = true;
                break;
            }
            if state == 0 {
                ours.push(l.clone());
            } else if state == 1 {
                if let Some(b) = base.as_mut() {
                    b.push(l.clone());
                }
            } else {
                theirs.push(l.clone());
            }
            j += 1;
        }
        if !closed {
            for k in i..lines.len() {
                buf.push(lines[k].clone());
            }
            break;
        }
        flush(&mut buf, &mut segments);
        segments.push(RawSegment::Conflict(RawConflict {
            ours: ours.join("\n"),
            theirs: theirs.join("\n"),
            base: base.map(|b| b.join("\n")),
        }));
        i = j + 1;
    }
    flush(&mut buf, &mut segments);
    ParsedConflictFile { eol: eol.to_string(), segments }
}

fn semantic_block(raw: &RawConflict, phase: &str) -> ConflictBlock {
    let (local, remote) = if phase == "stash" {
        (raw.theirs.clone(), raw.ours.clone())
    } else {
        (raw.ours.clone(), raw.theirs.clone())
    };
    ConflictBlock {
        local,
        remote,
        base: raw.base.clone(),
        local_missing: false,
        remote_missing: false,
        local_line: None,
        remote_line: None,
    }
}

fn locate_block_lines(lines: &[String], text: &str, from: usize) -> (i64, usize) {
    if text.is_empty() {
        return (-1, from);
    }
    let parts: Vec<&str> = text.split('\n').collect();
    if parts.is_empty() {
        return (-1, from);
    }
    if lines.len() >= parts.len() {
        for i in from..=(lines.len() - parts.len()) {
            let mut ok = true;
            for j in 0..parts.len() {
                if lines[i + j] != parts[j] {
                    ok = false;
                    break;
                }
            }
            if ok {
                return ((i + 1) as i64, i + parts.len());
            }
        }
    }
    (-1, from)
}

pub fn resolve_text_merge(content: &str, choices: &[String], phase: &str) -> Option<String> {
    let parsed = parse_conflict_file(content);
    if parsed.blocks().len() != choices.len() {
        return None;
    }
    let mut bi = 0usize;
    let mut parts: Vec<String> = Vec::new();
    for seg in &parsed.segments {
        match seg {
            RawSegment::Text(t) => parts.push(t.clone()),
            RawSegment::Conflict(raw) => {
                let choice = choices.get(bi).map(|s| s.as_str()).unwrap_or("remote");
                bi += 1;
                let sem = semantic_block(raw, phase);
                let value = if choice == "smart" {
                    let merged = sem.base.as_deref().and_then(|base| smart_merge_block(base, &sem.local, &sem.remote));
                    match merged {
                        Some(v) => v,
                        None => return None,
                    }
                } else if choice == "both" {
                    join_union(&sem.local, &sem.remote)
                } else if choice == "local" {
                    sem.local.clone()
                } else {
                    sem.remote.clone()
                };
                parts.push(value);
            }
        }
    }
    Some(parts.join("\n").replace('\n', &parsed.eol))
}

fn rev_parse(repo: &str, r: &str) -> Option<String> {
    let res = run_git(repo, &["rev-parse", "-q", "--verify", r], GitOpts { timeout_ms: Some(5000), ..Default::default() });
    if res.code == 0 {
        Some(res.out().trim().to_string())
    } else {
        None
    }
}

fn cat_blob(repo: &str, hash: &str) -> Result<Vec<u8>, String> {
    let r = run_git(
        repo,
        &["cat-file", "blob", hash],
        GitOpts { timeout_ms: Some(20000), max_bytes: Some(24 * 1024 * 1024), ..Default::default() },
    );
    if r.code != 0 {
        return Err(if r.stderr.trim().is_empty() { "读取 Git 对象失败".into() } else { r.stderr.trim().to_string() });
    }
    Ok(r.stdout)
}

type Stages = [Option<String>; 3];

fn list_unmerged(repo: &str) -> BTreeMap<String, Stages> {
    let mut map: BTreeMap<String, Stages> = BTreeMap::new();
    let r = run_git(repo, &["ls-files", "-u", "-z"], GitOpts { timeout_ms: Some(15000), ..Default::default() });
    if r.code != 0 {
        return map;
    }
    let out = r.out();
    for tok in out.split('\0') {
        if tok.is_empty() {
            continue;
        }
        let Some(tab) = tok.find('\t') else { continue };
        let meta: Vec<&str> = tok[..tab].split(' ').collect();
        let hash = meta.get(1).copied().unwrap_or("");
        let stage = meta.get(2).and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
        let path = &tok[tab + 1..];
        if hash.is_empty() || path.is_empty() || stage == 0 || stage > 3 {
            continue;
        }
        let entry = map.entry(path.to_string()).or_insert([None, None, None]);
        entry[stage - 1] = Some(hash.to_string());
    }
    map
}

fn read_head_info(repo: &str) -> (String, String) {
    let (b, u) = std::thread::scope(|s| {
        let h1 = s.spawn(|| {
            run_git(repo, &["symbolic-ref", "--short", "HEAD"], GitOpts { timeout_ms: Some(5000), ..Default::default() })
        });
        let h2 = s.spawn(|| {
            run_git(
                repo,
                &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
                GitOpts { timeout_ms: Some(5000), ..Default::default() },
            )
        });
        (h1.join().unwrap(), h2.join().unwrap())
    });
    let branch = if b.code == 0 {
        let s = b.out().trim().to_string();
        if s.is_empty() { "HEAD".into() } else { s }
    } else {
        "HEAD".into()
    };
    let upstream = if u.code == 0 { u.out().trim().to_string() } else { String::new() };
    (branch, upstream)
}

struct Inspected {
    kind: String,
    binary: bool,
    blocks: Vec<ConflictBlock>,
    local: Option<Vec<u8>>,
    remote: Option<Vec<u8>>,
    text_content: Option<String>,
    segments: Option<Vec<ConflictSegment>>,
    eol: Option<String>,
}

fn inspect_file(repo: &str, path: &str, stages: &Stages, phase: &str) -> Result<Option<Inspected>, String> {
    let (local_stage, remote_stage) = if phase == "stash" { (2usize, 1usize) } else { (1usize, 2usize) };
    let local = match &stages[local_stage] {
        Some(h) => Some(cat_blob(repo, h)?),
        None => None,
    };
    let remote = match &stages[remote_stage] {
        Some(h) => Some(cat_blob(repo, h)?),
        None => None,
    };
    let has_base = stages[0].is_some();
    if local.is_none() && remote.is_none() {
        return Ok(None);
    }
    if local.is_none() {
        let remote = remote.unwrap();
        let binary = is_binary(&remote);
        let text = if binary { String::new() } else { String::from_utf8_lossy(&remote).into_owned() };
        return Ok(Some(Inspected {
            kind: "deleted-local".into(),
            binary,
            blocks: vec![ConflictBlock {
                local: String::new(),
                remote: text,
                base: None,
                local_missing: true,
                remote_missing: false,
                local_line: None,
                remote_line: None,
            }],
            local: None,
            remote: Some(remote),
            text_content: None,
            segments: None,
            eol: None,
        }));
    }
    if remote.is_none() {
        let local = local.unwrap();
        let binary = is_binary(&local);
        let text = if binary { String::new() } else { String::from_utf8_lossy(&local).into_owned() };
        return Ok(Some(Inspected {
            kind: "deleted-remote".into(),
            binary,
            blocks: vec![ConflictBlock {
                local: text,
                remote: String::new(),
                base: None,
                local_missing: false,
                remote_missing: true,
                local_line: None,
                remote_line: None,
            }],
            local: Some(local),
            remote: None,
            text_content: None,
            segments: None,
            eol: None,
        }));
    }
    let local = local.unwrap();
    let remote = remote.unwrap();
    if is_binary(&local) || is_binary(&remote) {
        return Ok(Some(Inspected {
            kind: "binary".into(),
            binary: true,
            blocks: vec![ConflictBlock {
                local: String::new(),
                remote: String::new(),
                base: None,
                local_missing: false,
                remote_missing: false,
                local_line: None,
                remote_line: None,
            }],
            local: Some(local),
            remote: Some(remote),
            text_content: None,
            segments: None,
            eol: None,
        }));
    }
    if !has_base {
        return Ok(Some(Inspected {
            kind: "whole".into(),
            binary: false,
            blocks: vec![ConflictBlock {
                local: String::from_utf8_lossy(&local).into_owned(),
                remote: String::from_utf8_lossy(&remote).into_owned(),
                base: None,
                local_missing: false,
                remote_missing: false,
                local_line: None,
                remote_line: None,
            }],
            local: Some(local),
            remote: Some(remote),
            text_content: None,
            segments: None,
            eol: None,
        }));
    }
    let full = Path::new(repo).join(path);
    let text = fs::read(&full).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let parsed = parse_conflict_file(&text);
    if !parsed.blocks().is_empty() {
        let local_str = String::from_utf8_lossy(&local).into_owned();
        let remote_str = String::from_utf8_lossy(&remote).into_owned();
        let local_lines = split_lines_crlf(&local_str);
        let remote_lines = split_lines_crlf(&remote_str);
        let mut local_cursor = 0usize;
        let mut remote_cursor = 0usize;
        let mut blocks: Vec<ConflictBlock> = Vec::new();
        for raw in parsed.blocks() {
            let mut b = semantic_block(raw, phase);
            let (ll, lnext) = locate_block_lines(&local_lines, &b.local, local_cursor);
            if ll > 0 {
                b.local_line = Some(ll);
                local_cursor = lnext;
            }
            let (rl, rnext) = locate_block_lines(&remote_lines, &b.remote, remote_cursor);
            if rl > 0 {
                b.remote_line = Some(rl);
                remote_cursor = rnext;
            }
            blocks.push(b);
        }
        let mut block_idx = 0i64;
        let segments: Vec<ConflictSegment> = parsed
            .segments
            .iter()
            .map(|seg| match seg {
                RawSegment::Text(t) => ConflictSegment { text: Some(t.clone()), block: None },
                RawSegment::Conflict(_) => {
                    let i = block_idx;
                    block_idx += 1;
                    ConflictSegment { text: None, block: Some(i) }
                }
            })
            .collect();
        return Ok(Some(Inspected {
            kind: "text".into(),
            binary: false,
            blocks,
            local: Some(local),
            remote: Some(remote),
            text_content: Some(text),
            segments: Some(segments),
            eol: Some(parsed.eol),
        }));
    }
    Ok(Some(Inspected {
        kind: "whole".into(),
        binary: false,
        blocks: vec![ConflictBlock {
            local: String::from_utf8_lossy(&local).into_owned(),
            remote: String::from_utf8_lossy(&remote).into_owned(),
            base: None,
            local_missing: false,
            remote_missing: false,
            local_line: None,
            remote_line: None,
        }],
        local: Some(local),
        remote: Some(remote),
        text_content: None,
        segments: None,
        eol: None,
    }))
}

fn collect_payload(repo: &str, phase: &str, op: &str, local_label: &str, remote_label: &str) -> Result<ConflictPayload, String> {
    let unmerged = list_unmerged(repo);
    let mut files: Vec<ConflictFile> = Vec::new();
    let mut auto_paths: Vec<String> = Vec::new();
    for (path, stages) in &unmerged {
        match inspect_file(repo, path, stages, phase)? {
            None => auto_paths.push(path.clone()),
            Some(info) => files.push(ConflictFile {
                path: path.clone(),
                kind: info.kind,
                binary: info.binary,
                blocks: info.blocks,
                segments: info.segments,
                eol: info.eol,
            }),
        }
    }
    if !auto_paths.is_empty() {
        for p in &auto_paths {
            remove_file_force(&Path::new(repo).join(p));
        }
        let mut args: Vec<&str> = vec!["add", "-A", "--"];
        for p in &auto_paths {
            args.push(p);
        }
        let _ = run_git(repo, &args, GitOpts { timeout_ms: Some(30000), literal: true, ..Default::default() });
    }
    Ok(ConflictPayload {
        phase: phase.to_string(),
        op: Some(op.to_string()),
        local_label: local_label.to_string(),
        remote_label: remote_label.to_string(),
        files,
    })
}

fn write_buffer(full_path: &Path, buf: &[u8]) -> Result<(), String> {
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(full_path, buf).map_err(|e| e.to_string())
}

fn find_autopull_stash(repo: &str) -> Option<String> {
    let r = run_git(repo, &["stash", "list", "--format=%gd%x1f%gs"], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    if r.code != 0 {
        return None;
    }
    for line in split_lines_crlf(&r.out()) {
        let mut parts = line.splitn(2, '\x1f');
        let rf = parts.next().unwrap_or("");
        let msg = parts.next().unwrap_or("");
        if !rf.is_empty() && msg.contains(STASH_MSG) {
            return Some(rf.to_string());
        }
    }
    None
}

fn drop_autopull_stash(repo: &str) {
    if let Some(rf) = find_autopull_stash(repo) {
        let _ = run_git(repo, &["stash", "drop", &rf], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    }
}

fn drop_stash_ref(repo: &str, rf: &str) -> bool {
    let re = Regex::new(r"^stash@\{\d+\}$").unwrap();
    if !re.is_match(rf) {
        return false;
    }
    let r = run_git(repo, &["stash", "list", "--format=%gd"], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    let refs: Vec<String> = split_lines_crlf(&r.out()).into_iter().map(|s| s.trim().to_string()).collect();
    if !refs.iter().any(|x| x == rf) {
        return false;
    }
    let d = run_git(repo, &["stash", "drop", rf], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    d.code == 0
}

fn has_unmerged(repo: &str) -> bool {
    let r = run_git(repo, &["ls-files", "-u"], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    r.code == 0 && !r.out().trim().is_empty()
}

fn pending_kind(repo: &str) -> String {
    let g = run_git(repo, &["rev-parse", "--absolute-git-dir"], GitOpts { timeout_ms: Some(5000), ..Default::default() });
    if g.code != 0 {
        return String::new();
    }
    let dir = g.out().trim().to_string();
    if dir.is_empty() {
        return String::new();
    }
    let base = Path::new(&dir);
    for name in ["rebase-merge", "rebase-apply"] {
        if base.join(name).exists() {
            return "rebase".into();
        }
    }
    for (file, state) in [("MERGE_HEAD", "merge"), ("REVERT_HEAD", "revert"), ("CHERRY_PICK_HEAD", "cherry-pick")] {
        if base.join(file).exists() {
            return state.into();
        }
    }
    String::new()
}

fn op_abort_args(op: &str) -> Option<Vec<&'static str>> {
    match op {
        "merge" | "pull" => Some(vec!["merge", "--abort"]),
        "revert" => Some(vec!["revert", "--abort"]),
        "cherry" => Some(vec!["cherry-pick", "--abort"]),
        _ => None,
    }
}

fn continue_op(repo: &str, op: &str) -> GitResult {
    let cmd = if op == "revert" { "revert" } else if op == "cherry" { "cherry-pick" } else { "" };
    if cmd.is_empty() {
        return run_git(repo, &["commit", "--no-edit"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
    }
    let r = run_git(repo, &["-c", "core.editor=true", cmd, "--continue"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
    if r.code == 0 {
        return r;
    }
    let out = format!("{}{}", r.out(), r.stderr);
    let empty_re = Regex::new(r"(?i)nothing to commit|is empty|empty commit").unwrap();
    if empty_re.is_match(&out) {
        let skip = run_git(repo, &[cmd, "--skip"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
        if skip.code == 0 {
            return skip;
        }
    }
    let fb = run_git(repo, &["commit", "--no-edit"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
    if fb.code == 0 {
        fb
    } else {
        r
    }
}

fn abort_session(repo: &str) -> ActionResult {
    let Some(s) = get_session().filter(|s| s.repo == repo) else { return ActionResult::ok() };
    let mut warning = String::new();
    if s.phase == "merge" {
        let mut done = false;
        if let Some(args) = op_abort_args(&s.op) {
            let ab = run_git(repo, &args, GitOpts { timeout_ms: Some(30000), ..Default::default() });
            done = ab.code == 0;
        }
        if !done {
            if let Some(pre) = &s.pre_head {
                let rs = run_git(repo, &["reset", "--hard", pre], GitOpts { timeout_ms: Some(30000), ..Default::default() });
                if rs.code != 0 && s.op != "stashpop" {
                    return ActionResult::err(err_line(&rs, "Git 命令执行失败"));
                }
            }
        }
    } else if s.op == "stashpop" || s.phase != "merge" {
        let target = s.pre_head.as_deref().unwrap_or("HEAD");
        let rs = run_git(repo, &["reset", "--hard", target], GitOpts { timeout_ms: Some(30000), ..Default::default() });
        if rs.code != 0 {
            return ActionResult::err(err_line(&rs, "Git 命令执行失败"));
        }
    }
    if s.stashed {
        let pop = run_git(repo, &["stash", "pop"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
        if pop.code != 0 {
            warning = format!("恢复本地改动失败：{}", err_line(&pop, "Git 命令执行失败"));
        }
    }
    set_session(None);
    if warning.is_empty() {
        ActionResult::ok()
    } else {
        ActionResult::err(warning)
    }
}

fn clear_session(repo: &str) -> ActionResult {
    if get_session().is_none() {
        return ActionResult::ok();
    }
    let r = abort_session(repo);
    if get_session().is_some() {
        return ActionResult::err(r.error.unwrap_or_else(|| "上一次冲突尚未处理".into()));
    }
    r
}

fn commit_label(repo: &str, hash: &str) -> String {
    let r = run_git(repo, &["log", "-1", "--format=%h %s", hash], GitOpts { timeout_ms: Some(5000), ..Default::default() });
    if r.code == 0 {
        let s = r.out().trim().to_string();
        if s.is_empty() { hash.chars().take(7).collect() } else { s }
    } else {
        hash.chars().take(7).collect()
    }
}

fn restore_stash(repo: &str, stashed: bool) -> String {
    if !stashed {
        return String::new();
    }
    let pop = run_git(repo, &["stash", "pop"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
    if pop.code == 0 {
        String::new()
    } else {
        err_line(&pop, "恢复本地改动失败")
    }
}

pub fn pull_auto(repo: &str) -> PullOutcome {
    let pre = clear_session(repo);
    if !pre.ok {
        return err_out(pre.error.unwrap_or_else(|| "上一次冲突尚未处理".into()));
    }
    let fetch = run_git(repo, &["fetch", "--prune"], GitOpts { timeout_ms: Some(120000), ..Default::default() });
    if fetch.code != 0 {
        return err_out(err_line(&fetch, "Git 命令执行失败"));
    }
    let (branch, upstream) = read_head_info(repo);
    let pre_head = rev_parse(repo, "HEAD");
    if pre_head.is_none() || upstream.is_empty() {
        return PullOutcome { stashed: Some(false), updated: Some(false), fetched_only: Some(true), ..PullOutcome::ok() };
    }
    let behind = run_git(repo, &["rev-list", "--count", "HEAD..@{u}"], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    if behind.code != 0 {
        return err_out(err_line(&behind, "Git 命令执行失败"));
    }
    let behind_n = behind.out().trim().parse::<i64>().unwrap_or(0);
    if behind_n == 0 {
        return PullOutcome { stashed: Some(false), updated: Some(false), ..PullOutcome::ok() };
    }
    let stash_before = rev_parse(repo, "refs/stash");
    let mut stashed = false;
    let st = run_git(repo, &["status", "--porcelain"], GitOpts { timeout_ms: Some(20000), ..Default::default() });
    if st.code != 0 {
        return err_out(err_line(&st, "Git 命令执行失败"));
    }
    if !st.out().trim().is_empty() {
        let push = run_git(repo, &["stash", "push", "-u", "-m", STASH_MSG], GitOpts { timeout_ms: Some(60000), ..Default::default() });
        if push.code != 0 {
            let no_changes = Regex::new(r"(?i)No local changes to save").unwrap();
            if !no_changes.is_match(&format!("{}{}", push.out(), push.stderr)) {
                return err_out(err_line(&push, "Git 命令执行失败"));
            }
        } else {
            let stash_after = rev_parse(repo, "refs/stash");
            stashed = stash_after.is_some() && stash_after != stash_before;
        }
    }
    let pull = run_git(
        repo,
        &["-c", "merge.conflictStyle=diff3", "-c", "pull.rebase=false", "pull", "--no-rebase", "--ff", "--no-edit"],
        GitOpts { timeout_ms: Some(120000), ..Default::default() },
    );
    let remote_fallback = if upstream.is_empty() { "远端".to_string() } else { upstream.clone() };
    if has_unmerged(repo) {
        set_session(Some(Session {
            repo: repo.to_string(),
            op: "pull".into(),
            phase: "merge".into(),
            stashed,
            pre_head: pre_head.clone(),
            stash_ref: None,
            auto_close: true,
        }));
        let payload = match collect_payload(repo, "merge", "pull", &branch, &remote_fallback) {
            Ok(p) => p,
            Err(e) => return err_out(e),
        };
        if !payload.files.is_empty() {
            return PullOutcome { needs_resolve: Some(payload), stashed: Some(stashed), ..PullOutcome::ok() };
        }
        let commit = run_git(repo, &["commit", "--no-edit"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
        if commit.code != 0 {
            set_session(None);
            let restore_err = restore_stash(repo, stashed);
            let mut msg = err_line(&commit, "Git 命令执行失败");
            if !restore_err.is_empty() {
                msg.push('\n');
                msg.push_str(&restore_err);
            }
            return err_out(msg);
        }
    } else if pull.code != 0 {
        let restore_err = restore_stash(repo, stashed);
        let mut msg = err_line(&pull, "Git 命令执行失败");
        if !restore_err.is_empty() {
            msg.push('\n');
            msg.push_str(&restore_err);
        }
        return err_out(msg);
    }
    if stashed {
        let pop = run_git(repo, &["stash", "pop"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
        if has_unmerged(repo) {
            set_session(Some(Session {
                repo: repo.to_string(),
                op: "pull".into(),
                phase: "stash".into(),
                stashed: true,
                pre_head: pre_head.clone(),
                stash_ref: None,
                auto_close: true,
            }));
            let payload = match collect_payload(repo, "stash", "pull", &branch, &remote_fallback) {
                Ok(p) => p,
                Err(e) => return err_out(e),
            };
            if !payload.files.is_empty() {
                return PullOutcome { needs_resolve: Some(payload), stashed: Some(true), ..PullOutcome::ok() };
            }
            drop_autopull_stash(repo);
        } else if pop.code != 0 {
            set_session(None);
            return PullOutcome {
                warning: Some(format!("已拉取，但恢复本地改动失败：{}", err_line(&pop, "Git 命令执行失败"))),
                stashed: Some(false),
                updated: Some(true),
                ..PullOutcome::ok()
            };
        }
    }
    set_session(None);
    PullOutcome { stashed: Some(stashed), updated: Some(true), ..PullOutcome::ok() }
}

pub fn merge_branch_auto(repo: &str, name: &str) -> PullOutcome {
    let pre = clear_session(repo);
    if !pre.ok {
        return err_out(pre.error.unwrap_or_else(|| "上一次冲突尚未处理".into()));
    }
    if name.is_empty() {
        return err_out("分支名不能为空");
    }
    let pre_head = rev_parse(repo, "HEAD");
    let (branch, _) = read_head_info(repo);
    let r = run_git(
        repo,
        &["-c", "merge.conflictStyle=diff3", "merge", "--no-edit", name],
        GitOpts { timeout_ms: Some(60000), ..Default::default() },
    );
    if has_unmerged(repo) {
        set_session(Some(Session {
            repo: repo.to_string(),
            op: "merge".into(),
            phase: "merge".into(),
            stashed: false,
            pre_head,
            stash_ref: None,
            auto_close: true,
        }));
        let payload = match collect_payload(repo, "merge", "merge", &branch, name) {
            Ok(p) => p,
            Err(e) => return err_out(e),
        };
        if !payload.files.is_empty() {
            return PullOutcome { needs_resolve: Some(payload), ..PullOutcome::ok() };
        }
        let commit = run_git(repo, &["commit", "--no-edit"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
        set_session(None);
        if commit.code != 0 {
            return err_out(err_line(&commit, "Git 命令执行失败"));
        }
        return PullOutcome::ok();
    }
    if r.code != 0 {
        return err_out(err_line(&r, "Git 命令执行失败"));
    }
    PullOutcome::ok()
}

pub fn stash_pop_auto(repo: &str, stash_ref: &str) -> PullOutcome {
    let pre = clear_session(repo);
    if !pre.ok {
        return err_out(pre.error.unwrap_or_else(|| "上一次冲突尚未处理".into()));
    }
    let re = Regex::new(r"^stash@\{\d+\}$").unwrap();
    if !re.is_match(stash_ref) {
        return err_out("无效的 Stash 引用");
    }
    let list = run_git(repo, &["stash", "list", "--format=%gd"], GitOpts { timeout_ms: Some(10000), ..Default::default() });
    let refs: Vec<String> = split_lines_crlf(&list.out()).into_iter().map(|s| s.trim().to_string()).collect();
    if !refs.iter().any(|x| x == stash_ref) {
        return err_out("该 Stash 已不存在");
    }
    if has_unmerged(repo) {
        return err_out("当前有未解决的冲突，请先处理");
    }
    let pre_head = rev_parse(repo, "HEAD");
    let (branch, _) = read_head_info(repo);
    let r = run_git(
        repo,
        &["-c", "merge.conflictStyle=diff3", "stash", "pop", stash_ref],
        GitOpts { timeout_ms: Some(60000), ..Default::default() },
    );
    if has_unmerged(repo) {
        set_session(Some(Session {
            repo: repo.to_string(),
            op: "stashpop".into(),
            phase: "stash".into(),
            stashed: false,
            pre_head,
            stash_ref: Some(stash_ref.to_string()),
            auto_close: true,
        }));
        let payload = match collect_payload(repo, "stash", "stashpop", stash_ref, &branch) {
            Ok(p) => p,
            Err(e) => return err_out(e),
        };
        if !payload.files.is_empty() {
            return PullOutcome { needs_resolve: Some(payload), ..PullOutcome::ok() };
        }
        drop_stash_ref(repo, stash_ref);
        set_session(None);
        return PullOutcome::ok();
    }
    if r.code != 0 {
        set_session(None);
        return err_out(err_line(&r, "Git 命令执行失败"));
    }
    PullOutcome::ok()
}

pub fn resolve_pull(repo: &str, resolutions: &[FileResolution]) -> PullOutcome {
    let Some(sess) = get_session().filter(|s| s.repo == repo) else {
        return err_out("没有待解决的冲突");
    };
    let phase = sess.phase.clone();
    let unmerged = list_unmerged(repo);
    let by_path: HashMap<&str, &FileResolution> = resolutions.iter().map(|r| (r.path.as_str(), r)).collect();
    for path in unmerged.keys() {
        if !by_path.contains_key(path.as_str()) {
            return err_out(format!("还有冲突文件未处理：{}", path));
        }
    }
    let mut written: Vec<String> = Vec::new();
    for res in resolutions {
        let Some(stages) = unmerged.get(&res.path) else {
            return err_out(format!("文件已不在冲突列表：{}", res.path));
        };
        let info = match inspect_file(repo, &res.path, stages, &phase) {
            Ok(Some(i)) => i,
            Ok(None) => {
                remove_file_force(&Path::new(repo).join(&res.path));
                written.push(res.path.clone());
                continue;
            }
            Err(e) => return err_out(e),
        };
        let full = Path::new(repo).join(&res.path);
        if let Some(content_in) = &res.content {
            if info.kind == "text" || info.kind == "whole" {
                let mut content = content_in.clone();
                if info.kind == "text" {
                    let eol = if info.text_content.as_deref().unwrap_or("").contains("\r\n") { "\r\n" } else { "\n" };
                    content = content.replace("\r\n", "\n").replace('\n', eol);
                }
                if let Some(parent) = full.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Err(e) = fs::write(&full, &content) {
                    return err_out(e.to_string());
                }
                written.push(res.path.clone());
                continue;
            }
        }
        if res.choices.len() != info.blocks.len() {
            return err_out(format!("冲突块数量不匹配：{}", res.path));
        }
        if info.kind == "text" {
            let content = resolve_text_merge(info.text_content.as_deref().unwrap_or(""), &res.choices, &phase);
            let Some(content) = content else {
                return err_out(format!("冲突内容不匹配，请重新打开冲突面板：{}", res.path));
            };
            if let Some(parent) = full.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Err(e) = fs::write(&full, &content) {
                return err_out(e.to_string());
            }
        } else if info.kind == "whole" {
            let b = &info.blocks[0];
            let c = res.choices.first().map(|s| s.as_str()).unwrap_or("remote");
            let text: String = if c == "smart" {
                let merged = b.base.as_deref().and_then(|base| smart_merge_block(base, &b.local, &b.remote));
                match merged {
                    Some(v) => v,
                    None => return err_out(format!("该冲突块不支持智能合并：{}", res.path)),
                }
            } else if c == "local" {
                b.local.clone()
            } else if c == "remote" {
                b.remote.clone()
            } else {
                join_union(&b.local, &b.remote)
            };
            if let Some(parent) = full.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Err(e) = fs::write(&full, &text) {
                return err_out(e.to_string());
            }
        } else if info.kind == "deleted-local" {
            if res.choices.first().map(|s| s.as_str()) == Some("local") {
                remove_file_force(&full);
            } else if let Some(remote) = &info.remote {
                if let Err(e) = write_buffer(&full, remote) {
                    return err_out(e);
                }
            }
        } else if info.kind == "deleted-remote" {
            if res.choices.first().map(|s| s.as_str()) == Some("remote") {
                remove_file_force(&full);
            } else if let Some(local) = &info.local {
                if let Err(e) = write_buffer(&full, local) {
                    return err_out(e);
                }
            }
        } else {
            let c = res.choices.first().map(|s| s.as_str()).unwrap_or("remote");
            if c == "both" || c == "smart" {
                return err_out(format!("二进制文件不支持该合并方式：{}", res.path));
            }
            let buf = if c == "local" { info.local.as_ref() } else { info.remote.as_ref() };
            if let Some(buf) = buf {
                if let Err(e) = write_buffer(&full, buf) {
                    return err_out(e);
                }
            } else {
                remove_file_force(&full);
            }
        }
        written.push(res.path.clone());
    }
    if !written.is_empty() {
        let mut args: Vec<&str> = vec!["add", "-A", "--"];
        for p in &written {
            args.push(p);
        }
        let add = run_git(repo, &args, GitOpts { timeout_ms: Some(30000), literal: true, ..Default::default() });
        if add.code != 0 {
            return err_out(err_line(&add, "Git 命令执行失败"));
        }
    }
    if has_unmerged(repo) {
        let left = list_unmerged(repo);
        let first = left.keys().next().cloned().unwrap_or_default();
        return err_out(format!("仍有未解决的冲突：{}", first));
    }
    if phase == "merge" {
        let commit = continue_op(repo, &sess.op);
        if commit.code != 0 {
            return err_out(err_line(&commit, "Git 命令执行失败"));
        }
        if sess.stashed {
            let pop = run_git(repo, &["stash", "pop"], GitOpts { timeout_ms: Some(60000), ..Default::default() });
            if has_unmerged(repo) {
                let mut updated = sess.clone();
                updated.phase = "stash".into();
                set_session(Some(updated));
                let (branch, upstream) = read_head_info(repo);
                let remote_label = if upstream.is_empty() { "远端".to_string() } else { upstream };
                let payload = match collect_payload(repo, "stash", "pull", &branch, &remote_label) {
                    Ok(p) => p,
                    Err(e) => return err_out(e),
                };
                if !payload.files.is_empty() {
                    return PullOutcome { needs_resolve: Some(payload), stashed: Some(true), ..PullOutcome::ok() };
                }
                drop_autopull_stash(repo);
            } else if pop.code != 0 {
                set_session(None);
                return PullOutcome {
                    warning: Some(format!("已合并，但恢复本地改动失败：{}", err_line(&pop, "Git 命令执行失败"))),
                    ..PullOutcome::ok()
                };
            }
        }
        set_session(None);
        return PullOutcome::ok();
    }
    if let Some(sr) = &sess.stash_ref {
        drop_stash_ref(repo, sr);
    } else {
        drop_autopull_stash(repo);
    }
    set_session(None);
    PullOutcome::ok()
}

pub fn abort_pull(repo: &str) -> ActionResult {
    abort_session(repo)
}

pub fn abort_for_close(repo: &str) -> ActionResult {
    let Some(s) = get_session() else { return ActionResult::ok() };
    if s.repo != repo || !s.auto_close {
        return ActionResult::ok();
    }
    abort_session(repo)
}

pub fn pending_session(repo: &str) -> PullOutcome {
    let pre = clear_session(repo);
    if !pre.ok {
        return err_out(pre.error.unwrap_or_else(|| "上一次冲突尚未处理".into()));
    }
    let kind = pending_kind(repo);
    if kind.is_empty() {
        return err_out("没有进行中的合并或撤销操作");
    }
    if kind == "rebase" {
        return err_out("变基冲突暂不支持在应用内解决，请继续或放弃变基");
    }
    let op = if kind == "cherry-pick" {
        "cherry"
    } else if kind == "merge" {
        "merge"
    } else {
        "revert"
    };
    let pre_head = rev_parse(repo, "HEAD");
    let (branch, _) = read_head_info(repo);
    let mut remote_label = if kind == "merge" { "待合并分支".to_string() } else { "待处理提交".to_string() };
    if kind == "merge" {
        let g = run_git(repo, &["rev-parse", "--absolute-git-dir"], GitOpts { timeout_ms: Some(5000), ..Default::default() });
        if g.code == 0 {
            let dir = g.out().trim().to_string();
            if let Ok(msg) = fs::read_to_string(Path::new(&dir).join("MERGE_MSG")) {
                let first = split_lines_crlf(&msg).into_iter().next().unwrap_or_default();
                if let Some(c) = Regex::new(r"'([^']+)'").unwrap().captures(&first) {
                    if let Some(m) = c.get(1) {
                        if !m.as_str().is_empty() {
                            remote_label = m.as_str().to_string();
                        }
                    }
                }
            }
        }
    } else {
        let head_ref = if kind == "cherry-pick" { "CHERRY_PICK_HEAD" } else { "REVERT_HEAD" };
        remote_label = commit_label(repo, head_ref);
    }
    set_session(Some(Session {
        repo: repo.to_string(),
        op: op.into(),
        phase: "merge".into(),
        stashed: false,
        pre_head,
        stash_ref: None,
        auto_close: false,
    }));
    let payload = match collect_payload(repo, "merge", op, &branch, &remote_label) {
        Ok(p) => p,
        Err(e) => return err_out(e),
    };
    if payload.files.is_empty() {
        set_session(None);
        return err_out("没有需要解决的冲突，可直接完成或放弃该操作");
    }
    PullOutcome { ok: false, needs_resolve: Some(payload), ..PullOutcome::ok() }
}

pub fn finish_pending(repo: &str) -> ActionResult {
    let kind = pending_kind(repo);
    if kind.is_empty() {
        return ActionResult::err("没有进行中的操作");
    }
    if has_unmerged(repo) {
        return ActionResult::err("还有未解决的冲突");
    }
    if kind == "rebase" {
        return ActionResult::err("变基暂不支持在应用内继续，请放弃变基或在命令行处理");
    }
    let op = if kind == "cherry-pick" {
        "cherry"
    } else if kind == "merge" {
        "merge"
    } else {
        "revert"
    };
    let r = if op == "merge" {
        run_git(repo, &["commit", "--no-edit"], GitOpts { timeout_ms: Some(60000), ..Default::default() })
    } else {
        continue_op(repo, op)
    };
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    if get_session().map(|s| s.repo == repo).unwrap_or(false) {
        set_session(None);
    }
    ActionResult::ok()
}

pub fn abort_pending(repo: &str) -> ActionResult {
    if get_session().map(|s| s.repo == repo).unwrap_or(false) {
        return abort_session(repo);
    }
    let kind = pending_kind(repo);
    if kind.is_empty() {
        return ActionResult::ok();
    }
    let args: Vec<&str> = match kind.as_str() {
        "merge" => vec!["merge", "--abort"],
        "revert" => vec!["revert", "--abort"],
        "cherry-pick" => vec!["cherry-pick", "--abort"],
        _ => vec!["rebase", "--abort"],
    };
    let r = run_git(repo, &args, GitOpts { timeout_ms: Some(30000), ..Default::default() });
    if r.code != 0 {
        return ActionResult::err(err_line(&r, "Git 命令执行失败"));
    }
    ActionResult::ok()
}