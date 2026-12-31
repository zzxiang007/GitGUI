use crate::types::{PrecommitReport, PrecommitStep};
use crate::util::{run_program, trim_tail_chars};
use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

struct ToolCommand {
    cmd: String,
    args: Vec<String>,
    shell: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum CheckKind {
    Plain,
    Typecheck,
    FastSyntax,
    FlutterAnalyze,
}

const FAST_SYNTAX_SCRIPT: &str = include_str!("fast_syntax_check.cjs");
const FAST_SYNTAX_SOURCE_LIMIT: usize = 120;

struct CheckDef {
    id: String,
    label: String,
    command: String,
    tool: Option<ToolCommand>,
    timeout_ms: u64,
    kind: CheckKind,
    scoped_files: Vec<String>,
    skip_reason: Option<String>,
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
static TS_DIAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*?)\(\d+,\d+\):\s*error TS\d+:").unwrap());
static TS_DIAG_COLON_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*?):\d+:\d+\s*-\s*error TS\d+:").unwrap());

fn strip_ansi(raw: &str) -> String {
    ANSI_RE.replace_all(raw, "").replace("\r\n", "\n").replace('\r', "\n")
}

fn clean_output(raw: &str) -> String {
    let stripped = strip_ansi(raw);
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

fn quote_arg(s: &str) -> String {
    if !s.is_empty()
        && !s
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '"' | '&' | '|' | '<' | '>' | '(' | ')' | '^'))
    {
        return s.to_string();
    }
    format!("\"{}\"", s.replace('"', ""))
}

fn run_tool(tool: &ToolCommand, cwd: &str, timeout_ms: u64) -> ToolResult {
    let envs = [("NO_COLOR", "1"), ("FORCE_COLOR", "0")];
    let result = if tool.shell && cfg!(windows) {
        let mut parts = vec![quote_arg(&tool.cmd)];
        parts.extend(tool.args.iter().map(|a| quote_arg(a)));
        let line = parts.join(" ");
        let args: Vec<OsString> = vec!["/d".into(), "/s".into(), "/c".into(), line.into()];
        run_program("cmd.exe", &args, Some(cwd), &envs, None, Some(timeout_ms), None)
    } else {
        let args: Vec<OsString> = tool.args.iter().map(|a| OsString::from(a)).collect();
        run_program(&tool.cmd, &args, Some(cwd), &envs, None, Some(timeout_ms), None)
    };
    let spawn_error = result.spawn_error.is_some();
    let mut output = String::from_utf8_lossy(&result.stdout).into_owned();
    output.push_str(&String::from_utf8_lossy(result.stderr.as_bytes()));
    if spawn_error && output.is_empty() {
        output = result.spawn_error.unwrap_or_default();
    }
    ToolResult { code: result.code, output, timed_out: result.timed_out, spawn_error }
}

fn lower_ext(rel: &str) -> String {
    Path::new(rel)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

fn is_prettier_file(rel: &str) -> bool {
    let base = rel.rsplit('/').next().unwrap_or(rel).to_ascii_lowercase();
    if base == "package-lock.json" || base == "pnpm-lock.yaml" || base == "yarn.lock" {
        return false;
    }
    matches!(
        lower_ext(rel).as_str(),
        "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts" | "vue" | "json" | "jsonc" | "css" | "scss" | "less" | "html" | "htm" | "md" | "mdx"
    )
}

fn is_eslint_file(rel: &str) -> bool {
    matches!(lower_ext(rel).as_str(), "js" | "jsx" | "mjs" | "cjs" | "ts" | "tsx" | "mts" | "cts" | "vue")
}

fn is_typecheck_file(rel: &str) -> bool {
    matches!(lower_ext(rel).as_str(), "ts" | "tsx" | "mts" | "cts" | "vue")
}

fn staged_existing<F: Fn(&str) -> bool>(repo_path: &str, staged_paths: &[String], pred: F) -> Vec<String> {
    let root = Path::new(repo_path);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in staged_paths {
        let rel = raw.trim().replace('\\', "/");
        if rel.is_empty() || !seen.insert(rel.clone()) || !pred(&rel) {
            continue;
        }
        if root.join(&rel).is_file() {
            out.push(rel);
        }
    }
    out.sort();
    out
}

fn canonical_key(root: &Path, rel: &str) -> String {
    let clean = rel.trim().trim_matches('"').replace('\\', "/");
    let p = Path::new(&clean);
    let full = if p.is_absolute() {
        p.to_path_buf()
    } else {
        root.join(p)
    };
    let resolved = fs::canonicalize(&full).unwrap_or_else(|_| {
        let root_c = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let mut normalized = PathBuf::new();
        for comp in Path::new(&clean).components() {
            match comp {
                std::path::Component::CurDir => {}
                std::path::Component::ParentDir => {
                    normalized.pop();
                }
                other => normalized.push(other.as_os_str()),
            }
        }
        root_c.join(normalized)
    });
    let s = resolved.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

fn find_node_bin(repo: &Path, name: &str) -> Option<PathBuf> {
    let candidates = |bin_dir: &Path| -> Vec<PathBuf> {
        #[cfg(windows)]
        {
            vec![
                bin_dir.join(format!("{}.cmd", name)),
                bin_dir.join(format!("{}.exe", name)),
                bin_dir.join(name),
            ]
        }
        #[cfg(not(windows))]
        {
            vec![bin_dir.join(name)]
        }
    };
    let mut dir = Some(repo);
    while let Some(d) = dir {
        let bin_dir = d.join("node_modules").join(".bin");
        for c in candidates(&bin_dir) {
            if c.is_file() {
                return Some(c);
            }
        }
        dir = d.parent();
    }
    None
}

fn is_cmd_script(path: &Path) -> bool {
    cfg!(windows)
        && path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
            .unwrap_or(false)
}

fn has_eslint_config(root: &Path, pkg: &serde_json::Map<String, Value>) -> bool {
    if pkg.get("eslintConfig").map(|v| !v.is_null()).unwrap_or(false) {
        return true;
    }
    const CONFIGS: [&str; 12] = [
        "eslint.config.js",
        "eslint.config.mjs",
        "eslint.config.cjs",
        "eslint.config.ts",
        "eslint.config.mts",
        "eslint.config.cts",
        ".eslintrc",
        ".eslintrc.js",
        ".eslintrc.cjs",
        ".eslintrc.json",
        ".eslintrc.yaml",
        ".eslintrc.yml",
    ];
    CONFIGS.iter().any(|f| root.join(f).is_file())
}

fn skip_def(id: &str, label: &str, command: &str, reason: &str) -> CheckDef {
    CheckDef {
        id: id.into(),
        label: label.into(),
        command: command.into(),
        tool: None,
        timeout_ms: 0,
        kind: CheckKind::Plain,
        scoped_files: Vec::new(),
        skip_reason: Some(reason.into()),
    }
}

/// 仅接受直接调用 vue-tsc / tsc 的脚本，其余复杂脚本回退到原命令并按诊断路径过滤
fn parse_direct_typecheck<'a>(script: &'a str, repo: &Path) -> Option<(&'a str, String)> {
    let trimmed = script.trim();
    if ["&&", "||", "|", ";", ">", "<", "\n", "\r"]
        .iter()
        .any(|op| trimmed.contains(op))
    {
        return None;
    }
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    let first = *tokens.first()?;
    let base = first
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(first)
        .trim_end_matches(".cmd")
        .trim_end_matches(".exe")
        .to_ascii_lowercase();
    let bin = match base.as_str() {
        "vue-tsc" => "vue-tsc",
        "tsc" => "tsc",
        _ => return None,
    };
    if tokens.iter().any(|t| *t == "-b" || *t == "--build") {
        return None;
    }
    let mut project: Option<String> = None;
    let mut i = 1;
    while i < tokens.len() {
        let t = tokens[i];
        if t == "-p" || t == "--project" {
            if let Some(next) = tokens.get(i + 1) {
                project = Some(next.trim_matches('"').trim_matches('\'').to_string());
            }
            i += 2;
            continue;
        }
        if let Some(rest) = t.strip_prefix("--project=") {
            project = Some(rest.trim_matches('"').trim_matches('\'').to_string());
        }
        i += 1;
    }
    let cfg_rel = project.unwrap_or_else(|| "tsconfig.json".into());
    if !repo.join(&cfg_rel).is_file() {
        return None;
    }
    Some((bin, cfg_rel))
}

fn typecheck_cache_path(repo: &Path, tsconfig_rel: &str) -> PathBuf {
    let root = fs::canonicalize(repo).unwrap_or_else(|_| repo.to_path_buf());
    let mut hasher = Sha256::new();
    hasher.update(root.to_string_lossy().as_bytes());
    hasher.update(tsconfig_rel.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let dir = std::env::temp_dir().join("gitgui-typecheck");
    let _ = fs::create_dir_all(&dir);
    dir.join(format!("{}.tsbuildinfo", &digest[..16]))
}

fn count_project_sources(root: &Path, limit: usize) -> usize {
    fn walk(dir: &Path, depth: usize, count: &mut usize, limit: usize) {
        if *count >= limit || depth > 16 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if *count >= limit {
                return;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if file_type.is_dir() {
                if name.starts_with('.')
                    || matches!(
                        name.as_ref(),
                        "node_modules" | "dist" | "build" | "out" | "coverage" | "target" | "vendor"
                    )
                {
                    continue;
                }
                walk(&entry.path(), depth + 1, count, limit);
            } else if file_type.is_file() {
                let ext = entry
                    .path()
                    .extension()
                    .map(|e| e.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                if matches!(ext.as_str(), "ts" | "tsx" | "mts" | "cts" | "vue") {
                    *count += 1;
                }
            }
        }
    }
    let mut count = 0;
    walk(root, 0, &mut count, limit);
    count
}

fn fast_syntax_script_path() -> Option<PathBuf> {
    let mut hasher = Sha256::new();
    hasher.update(FAST_SYNTAX_SCRIPT.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let dir = std::env::temp_dir().join("gitgui-fastcheck");
    fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("check-{}.cjs", &digest[..12]));
    if fs::read_to_string(&path).ok().as_deref() != Some(FAST_SYNTAX_SCRIPT) {
        fs::write(&path, FAST_SYNTAX_SCRIPT).ok()?;
    }
    Some(path)
}

fn fast_syntax_def(files: &[String]) -> Option<CheckDef> {
    let script = fast_syntax_script_path()?;
    let payload = serde_json::to_string(files).ok()?;
    let mut hasher = Sha256::new();
    hasher.update(payload.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let dir = std::env::temp_dir().join("gitgui-fastcheck");
    fs::create_dir_all(&dir).ok()?;
    let list = dir.join(format!("files-{}.json", &digest[..12]));
    if fs::read_to_string(&list).ok().as_deref() != Some(payload.as_str()) {
        fs::write(&list, &payload).ok()?;
    }
    Some(CheckDef {
        id: "typecheck".into(),
        label: "语法检查".into(),
        command: format!("Vue 编译器 + TypeScript（仅暂存文件，{} 个）", files.len()),
        tool: Some(ToolCommand {
            cmd: "node".into(),
            args: vec![script.to_string_lossy().into_owned(), list.to_string_lossy().into_owned()],
            shell: false,
        }),
        timeout_ms: 60_000,
        kind: CheckKind::FastSyntax,
        scoped_files: files.to_vec(),
        skip_reason: None,
    })
}

fn detect_node_checks(repo_path: &str, staged_paths: &[String]) -> Vec<CheckDef> {
    let root = Path::new(repo_path);
    let pkg_path = root.join("package.json");
    let raw = match fs::read_to_string(&pkg_path) {
        Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
        Err(_) => return Vec::new(),
    };
    let pkg_map = match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => map,
        _ => return Vec::new(),
    };
    let scripts: serde_json::Map<String, Value> = match pkg_map.get("scripts") {
        Some(Value::Object(s)) => s.clone(),
        _ => serde_json::Map::new(),
    };
    let script_of = |name: &str| -> Option<&str> {
        scripts
            .get(name)
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
    };
    let mut manager = "npm";
    if exists(&root.join("pnpm-lock.yaml")) {
        manager = "pnpm";
    } else if exists(&root.join("yarn.lock")) {
        manager = "yarn";
    } else if exists(&root.join("bun.lockb")) || exists(&root.join("bun.lock")) {
        manager = "bun";
    } else if exists(&root.join("package-lock.json")) {
        manager = "npm";
    }
    let pick = |candidates: &[&str]| -> Option<&'static str> {
        candidates
            .iter()
            .find(|n| script_of(n).is_some())
            .map(|n| {
                // Cargo 校验用字符串字面量集合有限，这里直接转为静态生命周期
                Box::leak(n.to_string().into_boxed_str()) as &'static str
            })
    };
    let format_script = pick(&["format", "format:fix", "fmt", "fmt:fix"]);
    let lint_script = pick(&["lint"]);
    let type_script = pick(&["typecheck", "type-check", "check:type"]);

    let mut defs = Vec::new();

    if let Some(_script) = format_script {
        let files = staged_existing(repo_path, staged_paths, is_prettier_file);
        if files.is_empty() {
            defs.push(skip_def("format", "格式化", "prettier", "暂存文件无需格式化"));
        } else if let Some(bin) = find_node_bin(root, "prettier") {
            let mut args = vec![
                "--write".to_string(),
                "--ignore-unknown".to_string(),
                "--log-level".to_string(),
                "warn".to_string(),
                "--".to_string(),
            ];
            args.extend(files.iter().cloned());
            defs.push(CheckDef {
                id: "format".into(),
                label: "格式化".into(),
                command: format!("prettier（{} 个暂存文件）", files.len()),
                tool: Some(ToolCommand {
                    cmd: bin.to_string_lossy().into_owned(),
                    args,
                    shell: is_cmd_script(&bin),
                }),
                timeout_ms: 120_000,
                kind: CheckKind::Plain,
                scoped_files: files,
                skip_reason: None,
            });
        } else {
            defs.push(skip_def(
                "format",
                "格式化",
                "prettier",
                "未找到可限定到暂存文件的格式化工具，已跳过",
            ));
        }
    }

    if let Some(_script) = lint_script {
        let files = staged_existing(repo_path, staged_paths, is_eslint_file);
        if files.is_empty() {
            defs.push(skip_def("lint", "代码检查", "eslint", "暂存文件无需代码检查"));
        } else if !has_eslint_config(root, &pkg_map) {
            defs.push(skip_def(
                "lint",
                "代码检查",
                "eslint",
                "未找到可限定到暂存文件的代码检查配置，已跳过",
            ));
        } else if let Some(bin) = find_node_bin(root, "eslint") {
            let mut args = vec![
                "--max-warnings".to_string(),
                "0".to_string(),
                "--no-warn-ignored".to_string(),
                "--".to_string(),
            ];
            args.extend(files.iter().cloned());
            defs.push(CheckDef {
                id: "lint".into(),
                label: "代码检查".into(),
                command: format!("eslint（{} 个暂存文件）", files.len()),
                tool: Some(ToolCommand {
                    cmd: bin.to_string_lossy().into_owned(),
                    args,
                    shell: is_cmd_script(&bin),
                }),
                timeout_ms: 180_000,
                kind: CheckKind::Plain,
                scoped_files: files,
                skip_reason: None,
            });
        } else {
            defs.push(skip_def(
                "lint",
                "代码检查",
                "eslint",
                "未找到可限定到暂存文件的代码检查工具，已跳过",
            ));
        }
    }

    if let Some(script) = type_script {
        let files = staged_existing(repo_path, staged_paths, is_typecheck_file);
        if files.is_empty() {
            defs.push(skip_def(
                "typecheck",
                "类型检查",
                &format!("{} run {}", manager, script),
                "暂存文件无需类型检查",
            ));
        } else if let Some((bin_name, cfg_rel)) = parse_direct_typecheck(script_of(script).unwrap_or(""), root) {
            let used_fast = bin_name == "vue-tsc"
                && count_project_sources(root, FAST_SYNTAX_SOURCE_LIMIT + 1) > FAST_SYNTAX_SOURCE_LIMIT
                && fast_syntax_def(&files).map(|def| defs.push(def)).is_some();
            if !used_fast {
                match find_node_bin(root, bin_name) {
                    Some(bin) => {
                        let cache = typecheck_cache_path(root, &cfg_rel);
                        let args = vec![
                            "--noEmit".into(),
                            "--skipLibCheck".into(),
                            "--pretty".into(),
                            "false".into(),
                            "--incremental".into(),
                            "--tsBuildInfoFile".into(),
                            cache.to_string_lossy().into_owned(),
                            "-p".into(),
                            cfg_rel,
                        ];
                        defs.push(CheckDef {
                            id: "typecheck".into(),
                            label: "类型检查".into(),
                            command: format!("{}（仅暂存文件，{} 个）", bin_name, files.len()),
                            tool: Some(ToolCommand {
                                cmd: bin.to_string_lossy().into_owned(),
                                args,
                                shell: is_cmd_script(&bin),
                            }),
                            timeout_ms: 300_000,
                            kind: CheckKind::Typecheck,
                            scoped_files: files,
                            skip_reason: None,
                        });
                    }
                    None => defs.push(skip_def(
                        "typecheck",
                        "类型检查",
                        bin_name,
                        "未找到可限定到暂存文件的类型检查工具，已跳过",
                    )),
                }
            }
        } else {
            defs.push(CheckDef {
                id: "typecheck".into(),
                label: "类型检查".into(),
                command: format!("{} run {}（仅检查暂存文件）", manager, script),
                tool: Some(ToolCommand {
                    cmd: manager.to_string(),
                    args: vec!["run".into(), script.to_string()],
                    shell: cfg!(windows),
                }),
                timeout_ms: 300_000,
                kind: CheckKind::Typecheck,
                scoped_files: files,
                skip_reason: None,
            });
        }
    }

    defs
}

fn detect_flutter_checks(repo_path: &str, staged_paths: &[String]) -> Vec<CheckDef> {
    let dart_files = staged_existing(repo_path, staged_paths, |p| lower_ext(p) == "dart");
    let mut defs = Vec::new();
    if dart_files.is_empty() {
        defs.push(skip_def("format", "格式化", "dart format", "暂存文件无需格式化"));
        defs.push(skip_def("lint", "代码检查", "flutter analyze", "暂存文件无需代码检查"));
        return defs;
    }
    let mut args = vec!["format".to_string()];
    args.extend(dart_files.iter().cloned());
    defs.push(CheckDef {
        id: "format".into(),
        label: "格式化".into(),
        command: format!("dart format（{} 个文件）", dart_files.len()),
        tool: Some(ToolCommand { cmd: "dart".into(), args, shell: false }),
        timeout_ms: 120_000,
        kind: CheckKind::Plain,
        scoped_files: dart_files.clone(),
        skip_reason: None,
    });
    defs.push(CheckDef {
        id: "lint".into(),
        label: "代码检查".into(),
        command: format!("flutter analyze（仅暂存文件，{} 个）", dart_files.len()),
        tool: Some(ToolCommand {
            cmd: "flutter".into(),
            args: vec!["analyze".into()],
            shell: cfg!(windows),
        }),
        timeout_ms: 300_000,
        kind: CheckKind::FlutterAnalyze,
        scoped_files: dart_files,
        skip_reason: None,
    });
    defs
}

fn detect_checks(repo_path: &str, staged_paths: &[String]) -> Vec<CheckDef> {
    if exists(&Path::new(repo_path).join("pubspec.yaml")) {
        return detect_flutter_checks(repo_path, staged_paths);
    }
    if exists(&Path::new(repo_path).join("package.json")) {
        return detect_node_checks(repo_path, staged_paths);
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

fn clean_diag_path(raw: &str) -> &str {
    let s = raw.trim().trim_start_matches('\u{feff}');
    if let Some(idx) = s.rfind(": ") {
        return s[idx + 2..].trim();
    }
    s
}

fn extract_ts_diag_path(line: &str) -> Option<&str> {
    if let Some(c) = TS_DIAG_RE.captures(line) {
        return c.get(1).map(|m| m.as_str());
    }
    if let Some(c) = TS_DIAG_COLON_RE.captures(line) {
        return c.get(1).map(|m| m.as_str());
    }
    None
}

fn evaluate_typecheck(r: &ToolResult, def: &CheckDef, root: &Path) -> (&'static str, String) {
    let stripped = strip_ansi(&r.output);
    let staged_keys: HashSet<String> = def
        .scoped_files
        .iter()
        .map(|p| canonical_key(root, p))
        .collect();
    let mut blocks: Vec<(bool, Vec<String>)> = Vec::new();
    let mut current: Option<(bool, Vec<String>)> = None;
    let mut global_errors: Vec<String> = Vec::new();
    let mut issue_count = 0usize;
    let flush = |current: &mut Option<(bool, Vec<String>)>, blocks: &mut Vec<(bool, Vec<String>)>| {
        if let Some(b) = current.take() {
            blocks.push(b);
        }
    };
    for raw_line in stripped.split('\n') {
        let line = raw_line.trim_end();
        if let Some(raw_path) = extract_ts_diag_path(line) {
            flush(&mut current, &mut blocks);
            let path = clean_diag_path(raw_path);
            let matched = staged_keys.contains(&canonical_key(root, path));
            issue_count += 1;
            current = Some((matched, vec![line.trim().to_string()]));
            continue;
        }
        if line.trim().is_empty() {
            flush(&mut current, &mut blocks);
            continue;
        }
        let no_indent = !line.starts_with(' ') && !line.starts_with('\t');
        if no_indent && line.trim_start().starts_with("error TS") {
            flush(&mut current, &mut blocks);
            global_errors.push(line.trim().to_string());
            continue;
        }
        if let Some((_, msgs)) = current.as_mut() {
            let t = line.trim();
            if !t.is_empty() {
                msgs.push(t.to_string());
            }
        }
    }
    flush(&mut current, &mut blocks);

    if r.code == 0 {
        return ("pass", String::new());
    }
    let staged_msgs: Vec<String> = blocks
        .iter()
        .filter(|(matched, _)| *matched)
        .flat_map(|(_, msgs)| msgs.iter().cloned())
        .collect();
    if !staged_msgs.is_empty() {
        let joined = trim_tail_chars(&staged_msgs.join("\n"), 4000);
        return ("fail", joined);
    }
    if issue_count > 0 && global_errors.is_empty() {
        let out = format!("仅检查暂存文件，已忽略 {} 处其他文件的类型错误", issue_count);
        return ("pass", out);
    }
    if !global_errors.is_empty() {
        let mut out = global_errors.join("\n");
        if issue_count > 0 {
            out.push_str(&format!("\n已忽略 {} 处其他文件的类型错误", issue_count));
        }
        return ("fail", trim_tail_chars(&out, 4000));
    }
    let out = clean_output(&r.output);
    let msg = if out.is_empty() {
        format!("退出码 {}", r.code)
    } else {
        out
    };
    ("fail", msg)
}

fn extract_dart_loc(line: &str) -> Option<String> {
    let loc = line.split('•').nth(2)?.trim();
    let mut parts = loc.rsplitn(3, ':');
    let col = parts.next()?.trim();
    let line_no = parts.next()?.trim();
    let path = parts.next()?.trim();
    if path.is_empty()
        || !col.chars().all(|c| c.is_ascii_digit())
        || !line_no.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some(path.to_string())
}

fn evaluate_flutter(r: &ToolResult, def: &CheckDef, root: &Path) -> (&'static str, String) {
    if r.code == 0 {
        return ("pass", String::new());
    }
    let stripped = strip_ansi(&r.output);
    let staged_keys: HashSet<String> = def
        .scoped_files
        .iter()
        .map(|p| canonical_key(root, p))
        .collect();
    let mut staged_lines: Vec<String> = Vec::new();
    let mut issue_count = 0usize;
    for raw_line in stripped.split('\n') {
        if let Some(path) = extract_dart_loc(raw_line) {
            issue_count += 1;
            if staged_keys.contains(&canonical_key(root, &path)) {
                staged_lines.push(raw_line.trim().to_string());
            }
        }
    }
    if !staged_lines.is_empty() {
        let joined = trim_tail_chars(&staged_lines.join("\n"), 4000);
        return ("fail", joined);
    }
    if issue_count > 0 {
        let out = format!("仅检查暂存文件，已忽略 {} 处其他文件的问题", issue_count);
        return ("pass", out);
    }
    let out = clean_output(&r.output);
    let msg = if out.is_empty() {
        format!("退出码 {}", r.code)
    } else {
        out
    };
    ("fail", msg)
}

pub fn run_precommit_checks<F: FnMut(PrecommitStep)>(
    repo_path: &str,
    staged_paths: &[String],
    skip_format: bool,
    mut on_progress: F,
) -> PrecommitReport {
    let defs = detect_checks(repo_path, staged_paths);
    let root = Path::new(repo_path);
    let mut steps: Vec<PrecommitStep> = Vec::new();
    for def in defs {
        if let Some(reason) = &def.skip_reason {
            let step = to_step(&def, "skip", reason);
            on_progress(step.clone());
            steps.push(step);
            continue;
        }
        if def.id == "format" && skip_format {
            let step = to_step(&def, "skip", "存在部分暂存的文件，已跳过自动格式化，避免把未暂存改动带入提交");
            on_progress(step.clone());
            steps.push(step);
            continue;
        }
        let Some(tool) = &def.tool else {
            continue;
        };
        on_progress(to_step(&def, "running", ""));
        let r = run_tool(tool, repo_path, def.timeout_ms);
        let out = clean_output(&r.output);
        let step = if r.timed_out {
            let secs = (def.timeout_ms as f64 / 1000.0).round() as i64;
            let suffix = if out.is_empty() { String::new() } else { format!("\n{}", out) };
            to_step(&def, "skip", &format!("执行超时（{} 秒），已跳过{}", secs, suffix))
        } else if looks_unavailable(&r) {
            let suffix = if out.is_empty() { String::new() } else { format!("\n{}", out) };
            to_step(&def, "skip", &format!("未找到可用命令，已跳过{}", suffix))
        } else {
            match def.kind {
                CheckKind::Typecheck => {
                    let (status, output) = evaluate_typecheck(&r, &def, root);
                    to_step(&def, status, &output)
                }
                CheckKind::FastSyntax => {
                    if r.code == 0 {
                        to_step(&def, "pass", "")
                    } else if r.code == 3 {
                        let msg = if out.is_empty() {
                            "未找到可用的语法检查工具，已跳过".to_string()
                        } else {
                            out.clone()
                        };
                        to_step(&def, "skip", &msg)
                    } else {
                        let msg = if out.is_empty() {
                            format!("退出码 {}", r.code)
                        } else {
                            out.clone()
                        };
                        to_step(&def, "fail", &msg)
                    }
                }
                CheckKind::FlutterAnalyze => {
                    let (status, output) = evaluate_flutter(&r, &def, root);
                    to_step(&def, status, &output)
                }
                CheckKind::Plain => {
                    if r.code == 0 {
                        to_step(&def, "pass", "")
                    } else {
                        let msg = if out.is_empty() {
                            format!("退出码 {}", r.code)
                        } else {
                            out.clone()
                        };
                        to_step(&def, "fail", &msg)
                    }
                }
            }
        };
        on_progress(step.clone());
        steps.push(step);
    }
    let ok = steps.iter().all(|s| s.status != "fail");
    PrecommitReport { ok, steps, restaged: None, restage_error: None }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process;

    fn setup_repo(name: &str, scripts: &str) -> PathBuf {
        let repo = std::env::temp_dir().join(format!("gitgui-checks-{}-{}", name, process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(repo.join("src")).unwrap();
        fs::create_dir_all(repo.join("node_modules").join(".bin")).unwrap();
        let pkg = format!(r#"{{"name":"fixture","private":true,"scripts":{}}}"#, scripts);
        fs::write(repo.join("package.json"), pkg).unwrap();
        repo
    }

    #[cfg(windows)]
    fn write_cmd(repo: &Path, name: &str, body: &str) {
        let path = repo.join("node_modules").join(".bin").join(format!("{}.cmd", name));
        fs::write(path, format!("@echo off\r\n{}\r\n", body.replace('\n', "\r\n"))).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn typecheck_ignores_errors_outside_staged_files() {
        let repo = setup_repo(
            "tc-ignore",
            r#"{"typecheck":"vue-tsc --noEmit --skipLibCheck"}"#,
        );
        fs::write(repo.join("tsconfig.json"), "{}").unwrap();
        fs::write(repo.join("src").join("a.vue"), "<template/>").unwrap();
        fs::write(repo.join("src").join("other.ts"), "export const x = 1;").unwrap();
        write_cmd(
            &repo,
            "vue-tsc",
            "echo src/other.ts(2,3): error TS2322: other bad\nexit /b 2",
        );
        let report = run_precommit_checks(
            repo.to_string_lossy().as_ref(),
            &["src/a.vue".to_string()],
            false,
            |_| {},
        );
        assert!(report.ok, "{:?}", report.steps.iter().map(|s| (&s.status, &s.output)).collect::<Vec<_>>());
        let step = report.steps.iter().find(|s| s.id == "typecheck").unwrap();
        assert_eq!(step.status, "pass");
        assert!(step.output.as_deref().unwrap_or("").contains("已忽略 1 处"));
        let _ = fs::remove_dir_all(&repo);
    }

    #[cfg(windows)]
    #[test]
    fn typecheck_fails_only_on_staged_errors() {
        let repo = setup_repo(
            "tc-fail",
            r#"{"typecheck":"vue-tsc --noEmit --skipLibCheck"}"#,
        );
        fs::write(repo.join("tsconfig.json"), "{}").unwrap();
        fs::write(repo.join("src").join("a.vue"), "<template/>").unwrap();
        fs::write(repo.join("src").join("other.ts"), "export const x = 1;").unwrap();
        write_cmd(
            &repo,
            "vue-tsc",
            "echo src/a.vue(1,1): error TS2322: staged bad\necho src/other.ts(2,3): error TS2322: other bad\nexit /b 2",
        );
        let report = run_precommit_checks(
            repo.to_string_lossy().as_ref(),
            &["src/a.vue".to_string()],
            false,
            |_| {},
        );
        assert!(!report.ok);
        let step = report.steps.iter().find(|s| s.id == "typecheck").unwrap();
        assert_eq!(step.status, "fail");
        let out = step.output.clone().unwrap_or_default();
        assert!(out.contains("src/a.vue"));
        assert!(!out.contains("other.ts"));
        let _ = fs::remove_dir_all(&repo);
    }

    #[cfg(windows)]
    #[test]
    fn skips_typecheck_when_no_staged_ts_files() {
        let repo = setup_repo(
            "tc-skip",
            r#"{"typecheck":"vue-tsc --noEmit --skipLibCheck"}"#,
        );
        fs::write(repo.join("tsconfig.json"), "{}").unwrap();
        fs::write(repo.join("README.md"), "# hi").unwrap();
        write_cmd(&repo, "vue-tsc", "exit /b 9");
        let report = run_precommit_checks(
            repo.to_string_lossy().as_ref(),
            &["README.md".to_string()],
            false,
            |_| {},
        );
        assert!(report.ok);
        let step = report.steps.iter().find(|s| s.id == "typecheck").unwrap();
        assert_eq!(step.status, "skip");
        assert!(step.output.as_deref().unwrap_or("").contains("无需类型检查"));
        let _ = fs::remove_dir_all(&repo);
    }

    #[cfg(windows)]
    #[test]
    fn format_and_lint_only_receive_staged_files() {
        let repo = setup_repo(
            "scope",
            r#"{"format":"prettier --write .","lint":"eslint ."}"#,
        );
        fs::write(repo.join(".eslintrc.json"), "{}").unwrap();
        fs::write(repo.join("src").join("a.ts"), "export const a = 1;").unwrap();
        fs::write(repo.join("src").join("other.ts"), "export const b = 2;").unwrap();
        write_cmd(&repo, "prettier", "exit /b 0");
        write_cmd(&repo, "eslint", "exit /b 0");
        let staged = vec!["src/a.ts".to_string()];
        let defs = detect_node_checks(repo.to_string_lossy().as_ref(), &staged);
        let fmt = defs.iter().find(|d| d.id == "format").unwrap();
        let fmt_args = &fmt.tool.as_ref().unwrap().args;
        assert_eq!(fmt_args.last().map(String::as_str), Some("src/a.ts"));
        assert!(!fmt_args.iter().any(|a| a.contains("other.ts")));
        let lint = defs.iter().find(|d| d.id == "lint").unwrap();
        let lint_args = &lint.tool.as_ref().unwrap().args;
        assert_eq!(lint_args.last().map(String::as_str), Some("src/a.ts"));
        assert!(!lint_args.iter().any(|a| a.contains("other.ts")));
        let report = run_precommit_checks(repo.to_string_lossy().as_ref(), &staged, false, |_| {});
        assert!(report.ok);
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn large_vue_repo_uses_fast_syntax_check() {
        let repo = setup_repo("fast-vue", r#"{"typecheck":"vue-tsc --noEmit --skipLibCheck"}"#);
        fs::write(repo.join("tsconfig.json"), "{}").unwrap();
        for i in 0..FAST_SYNTAX_SOURCE_LIMIT {
            fs::write(repo.join("src").join(format!("f{i}.vue")), "<template/>").unwrap();
        }
        fs::write(repo.join("src").join("a.vue"), "<template/>").unwrap();
        let staged = vec!["src/a.vue".to_string()];
        let defs = detect_node_checks(repo.to_string_lossy().as_ref(), &staged);
        let tc = defs.iter().find(|d| d.id == "typecheck").unwrap();
        assert_eq!(tc.kind, CheckKind::FastSyntax);
        assert_eq!(tc.label, "语法检查");
        assert!(tc.command.contains("仅暂存文件"), "{}", tc.command);
        let tool = tc.tool.as_ref().unwrap();
        assert_eq!(tool.cmd, "node");
        assert_eq!(tool.args.len(), 2, "{:?}", tool.args);
        assert!(tool.args[0].ends_with(".cjs"), "{:?}", tool.args);
        assert!(tool.args[1].ends_with(".json"), "{:?}", tool.args);
        let payload = fs::read_to_string(&tool.args[1]).unwrap();
        assert!(payload.contains("src/a.vue"), "{}", payload);
        let _ = fs::remove_dir_all(&repo);
    }

    #[cfg(windows)]
    #[test]
    fn detects_direct_typecheck_script_body() {
        let repo = setup_repo(
            "tc-direct",
            r#"{"typecheck":"vue-tsc --noEmit --skipLibCheck"}"#,
        );
        fs::write(repo.join("tsconfig.json"), "{}").unwrap();
        fs::write(repo.join("src").join("a.vue"), "<template/>").unwrap();
        write_cmd(&repo, "vue-tsc", "exit /b 0");
        let staged = vec!["src/a.vue".to_string()];
        let defs = detect_node_checks(repo.to_string_lossy().as_ref(), &staged);
        let tc = defs.iter().find(|d| d.id == "typecheck").unwrap();
        let args = &tc.tool.as_ref().unwrap().args;
        assert!(args.iter().any(|a| a == "--incremental"), "{:?}", args);
        assert!(!tc.command.contains("run typecheck"), "{}", tc.command);
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn parses_flutter_issue_location() {
        let line = "   error • The getter 'x' isn't defined • lib/main.dart:12:5 • undefined_getter";
        assert_eq!(extract_dart_loc(line).as_deref(), Some("lib/main.dart"));
        let line = "   info • Avoid print • lib/src/a_b.dart:1:1 • avoid_print";
        assert_eq!(extract_dart_loc(line).as_deref(), Some("lib/src/a_b.dart"));
    }

    #[test]
    fn typecheck_output_with_turbo_prefix_is_filtered() {
        let repo = setup_repo("tc-prefix", r#"{}"#);
        fs::write(repo.join("src").join("a.ts"), "export const a = 1;").unwrap();
        fs::write(repo.join("src").join("b.ts"), "export const b = 2;").unwrap();
        let def = CheckDef {
            id: "typecheck".into(),
            label: "类型检查".into(),
            command: "turbo".into(),
            tool: None,
            timeout_ms: 0,
            kind: CheckKind::Typecheck,
            scoped_files: vec!["src/a.ts".into()],
            skip_reason: None,
        };
        let r = ToolResult {
            code: 2,
            output: "pkg-a:typecheck: src/a.ts(1,2): error TS2322: bad a\npkg-b:typecheck: src/b.ts(3,4): error TS2322: bad b\n".into(),
            timed_out: false,
            spawn_error: false,
        };
        let (status, out) = evaluate_typecheck(&r, &def, &repo);
        assert_eq!(status, "fail");
        assert!(out.contains("src/a.ts"));
        assert!(!out.contains("src/b.ts"));
        let r_clean = ToolResult {
            code: 2,
            output: "src/b.ts(3,4): error TS2322: bad b\n".into(),
            timed_out: false,
            spawn_error: false,
        };
        let (status, out) = evaluate_typecheck(&r_clean, &def, &repo);
        assert_eq!(status, "pass");
        assert!(out.contains("已忽略 1 处"));
        let _ = fs::remove_dir_all(&repo);
    }
}
