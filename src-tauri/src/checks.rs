use crate::types::{PrecommitReport, PrecommitStep};
use crate::util::{run_program, trim_tail_chars};
use regex::Regex;
use serde_json::Value;
use std::ffi::OsString;
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

struct ToolCommand {
    cmd: String,
    args: Vec<String>,
    shell: bool,
}

struct CheckDef {
    id: String,
    label: String,
    command: String,
    tool: ToolCommand,
    timeout_ms: u64,
}

struct ToolResult {
    code: i32,
    output: String,
    timed_out: bool,
    spawn_error: bool,
}

fn exists(path: &Path) -> bool {
    fs::metadata(path).is_ok()
}

static ANSI_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*[A-Za-z]").unwrap());
static UNAVAILABLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)is not recognized as an internal or external command|不是内部或外部命令|command not found|Command ".*" not found|ENOENT"#).unwrap()
});

fn clean_output(raw: &str) -> String {
    let stripped = ANSI_RE.replace_all(raw, "").replace("\r\n", "\n");
    let lines: Vec<String> = stripped
        .split('\n')
        .map(|l| l.trim_end().to_string())
        .filter(|l| !l.trim().is_empty())
        .collect();
    let start = lines.len().saturating_sub(20);
    let joined = lines[start..].join("\n");
    trim_tail_chars(&joined, 4000)
}

fn looks_unavailable(r: &ToolResult) -> bool {
    if r.spawn_error || r.code == 127 || r.code == 9009 {
        return true;
    }
    let head = r.output.split('\n').take(3).collect::<Vec<_>>().join("\n");
    UNAVAILABLE_RE.is_match(&head)
}

fn run_tool(tool: &ToolCommand, cwd: &str, timeout_ms: u64) -> ToolResult {
    let envs = [("NO_COLOR", "1"), ("FORCE_COLOR", "0")];
    let result = if tool.shell && cfg!(windows) {
        let line = if tool.args.is_empty() {
            tool.cmd.clone()
        } else {
            format!("{} {}", tool.cmd, tool.args.join(" "))
        };
        let args: Vec<OsString> = vec!["/d".into(), "/s".into(), "/c".into(), line.into()];
        run_program("cmd.exe", &args, Some(cwd), &envs, None, Some(timeout_ms), None)
    } else {
        let args: Vec<OsString> = tool.args.iter().map(|a| OsString::from(a)).collect();
        run_program(&tool.cmd, &args, Some(cwd), &envs, None, Some(timeout_ms), None)
    };
    let spawn_error = result.spawn_error.is_some();
    let mut output = String::from_utf8_lossy(&result.stdout).into_owned();
    output.push_str(&String::from_utf8_lossy(result.stderr.as_bytes()));
    if spawn_error {
        if output.is_empty() {
            output = result.spawn_error.unwrap_or_default();
        }
    }
    ToolResult { code: result.code, output, timed_out: result.timed_out, spawn_error }
}

fn detect_node_checks(repo_path: &str) -> Vec<CheckDef> {
    let pkg_path = Path::new(repo_path).join("package.json");
    let raw = match fs::read_to_string(&pkg_path) {
        Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
        Err(_) => return Vec::new(),
    };
    let scripts: serde_json::Map<String, Value> = match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => match map.get("scripts") {
            Some(Value::Object(s)) => s.clone(),
            _ => serde_json::Map::new(),
        },
        _ => return Vec::new(),
    };
    let has = |name: &str| -> bool {
        scripts.get(name).and_then(|v| v.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false)
    };
    let mut manager = "npm";
    if exists(&Path::new(repo_path).join("pnpm-lock.yaml")) {
        manager = "pnpm";
    } else if exists(&Path::new(repo_path).join("yarn.lock")) {
        manager = "yarn";
    } else if exists(&Path::new(repo_path).join("bun.lockb")) || exists(&Path::new(repo_path).join("bun.lock")) {
        manager = "bun";
    } else if exists(&Path::new(repo_path).join("package-lock.json")) {
        manager = "npm";
    }
    let pick = |candidates: &[&str]| -> Option<&'static str> {
        candidates
            .iter()
            .find(|n| has(n))
            .map(|n| Box::leak(n.to_string().into_boxed_str()) as &'static str)
    };
    let format_script = pick(&["format", "format:fix", "fmt", "fmt:fix"]);
    let lint_script = pick(&["lint"]);
    let type_script = pick(&["typecheck", "type-check", "check:type"]);
    let shell = cfg!(windows);
    let make = |id: &str, label: &str, script: &str, timeout_ms: u64| -> CheckDef {
        CheckDef {
            id: id.into(),
            label: label.into(),
            command: format!("{} run {}", manager, script),
            tool: ToolCommand {
                cmd: manager.to_string(),
                args: vec!["run".into(), script.to_string()],
                shell,
            },
            timeout_ms,
        }
    };
    let mut defs = Vec::new();
    if let Some(s) = format_script {
        defs.push(make("format", "格式化", s, 120_000));
    }
    if let Some(s) = lint_script {
        defs.push(make("lint", "代码检查", s, 180_000));
    }
    if let Some(s) = type_script {
        defs.push(make("typecheck", "类型检查", s, 180_000));
    }
    defs
}

fn detect_flutter_checks(repo_path: &str, staged_paths: &[String]) -> Vec<CheckDef> {
    let mut defs = Vec::new();
    let dart_files: Vec<String> = staged_paths
        .iter()
        .filter(|p| p.ends_with(".dart") && exists(&Path::new(repo_path).join(p)))
        .cloned()
        .collect();
    if !dart_files.is_empty() {
        let mut args = vec!["format".to_string()];
        args.extend(dart_files.iter().cloned());
        defs.push(CheckDef {
            id: "format".into(),
            label: "格式化".into(),
            command: format!("dart format（{} 个文件）", dart_files.len()),
            tool: ToolCommand { cmd: "dart".into(), args, shell: false },
            timeout_ms: 120_000,
        });
    }
    defs.push(CheckDef {
        id: "lint".into(),
        label: "代码检查".into(),
        command: "flutter analyze".into(),
        tool: ToolCommand { cmd: "flutter".into(), args: vec!["analyze".into()], shell: cfg!(windows) },
        timeout_ms: 180_000,
    });
    defs
}

fn detect_checks(repo_path: &str, staged_paths: &[String]) -> Vec<CheckDef> {
    if exists(&Path::new(repo_path).join("pubspec.yaml")) {
        return detect_flutter_checks(repo_path, staged_paths);
    }
    if exists(&Path::new(repo_path).join("package.json")) {
        return detect_node_checks(repo_path);
    }
    Vec::new()
}

fn to_step(def: &CheckDef, status: &str, output: &str) -> PrecommitStep {
    PrecommitStep {
        id: def.id.clone(),
        label: def.label.clone(),
        command: Some(def.command.clone()),
        status: status.to_string(),
        output: Some(output.to_string()),
    }
}

pub fn run_precommit_checks<F: FnMut(PrecommitStep)>(
    repo_path: &str,
    staged_paths: &[String],
    skip_format: bool,
    mut on_progress: F,
) -> PrecommitReport {
    let defs = detect_checks(repo_path, staged_paths);
    let mut steps: Vec<PrecommitStep> = Vec::new();
    for def in defs {
        if def.id == "format" && skip_format {
            let step = to_step(&def, "skip", "存在部分暂存的文件，已跳过自动格式化，避免把未暂存改动带入提交");
            on_progress(step.clone());
            steps.push(step);
            continue;
        }
        on_progress(to_step(&def, "running", ""));
        let r = run_tool(&def.tool, repo_path, def.timeout_ms);
        let out = clean_output(&r.output);
        let step = if r.timed_out {
            let secs = (def.timeout_ms as f64 / 1000.0).round() as i64;
            let suffix = if out.is_empty() { String::new() } else { format!("\n{}", out) };
            to_step(&def, "skip", &format!("执行超时（{} 秒），已跳过{}", secs, suffix))
        } else if r.code == 0 {
            to_step(&def, "pass", "")
        } else if looks_unavailable(&r) {
            let suffix = if out.is_empty() { String::new() } else { format!("\n{}", out) };
            to_step(&def, "skip", &format!("未找到可用命令，已跳过{}", suffix))
        } else {
            let msg = if out.is_empty() { format!("退出码 {}", r.code) } else { out.clone() };
            to_step(&def, "fail", &msg)
        };
        on_progress(step.clone());
        steps.push(step);
    }
    let ok = steps.iter().all(|s| s.status != "fail");
    PrecommitReport { ok, steps, restaged: None, restage_error: None }
}