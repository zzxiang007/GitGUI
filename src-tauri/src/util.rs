use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::Duration;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub fn normalize_path(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    #[cfg(windows)]
    let raw = raw.replace('/', "\\");
    #[cfg(not(windows))]
    let raw = raw.to_string();

    let path = Path::new(&raw);
    let mut prefix = String::new();
    let mut has_root = false;
    let mut parts: Vec<String> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => prefix = p.as_os_str().to_string_lossy().into_owned(),
            Component::RootDir => has_root = true,
            Component::CurDir => {}
            Component::ParentDir => {
                if let Some(last) = parts.last() {
                    if last != ".." {
                        parts.pop();
                    } else if !has_root {
                        parts.push("..".into());
                    }
                } else if !has_root {
                    parts.push("..".into());
                }
            }
            Component::Normal(n) => parts.push(n.to_string_lossy().into_owned()),
        }
    }
    #[cfg(windows)]
    let sep = "\\";
    #[cfg(not(windows))]
    let sep = "/";
    let mut out = prefix;
    if has_root {
        out.push_str(sep);
    }
    out.push_str(&parts.join(sep));
    if out.is_empty() {
        ".".into()
    } else {
        out
    }
}

pub fn basename(p: &str) -> String {
    Path::new(p)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn dirname(p: &str) -> String {
    let path = Path::new(p);
    match path.parent() {
        Some(parent) => {
            let s = parent.to_string_lossy().into_owned();
            if s.is_empty() {
                ".".into()
            } else {
                s
            }
        }
        None => {
            if path.has_root() {
                p.to_string()
            } else {
                ".".into()
            }
        }
    }
}

pub fn join_path(base: &str, child: &str) -> String {
    let b = base.replace('\\', "/");
    let c = child.replace('\\', "/");
    if b.ends_with('/') {
        normalize_path(&format!("{}{}", b, c))
    } else {
        normalize_path(&format!("{}/{}", b, c))
    }
}

pub fn home_dir() -> String {
    #[cfg(windows)]
    {
        if let Ok(p) = std::env::var("USERPROFILE") {
            if !p.is_empty() {
                return normalize_path(&p);
            }
        }
        if let (Ok(d), Ok(u)) = (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
            return normalize_path(&format!("{}{}", d, u));
        }
    }
    std::env::var("HOME").unwrap_or_else(|_| ".".into())
}

pub fn temp_dir() -> PathBuf {
    std::env::temp_dir()
}

pub fn unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

pub struct ProcResult {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub overflow: bool,
    pub timed_out: bool,
    pub spawn_error: Option<String>,
}

fn read_stream<R: Read>(mut reader: R, max_bytes: Option<usize>, pid: u32, overflow: Arc<AtomicBool>) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buf = [0u8; 16384];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if let Some(limit) = max_bytes {
                    if out.len() + n > limit {
                        overflow.store(true, Ordering::SeqCst);
                        kill_pid(pid);
                        break;
                    }
                }
                out.extend_from_slice(&buf[..n]);
            }
            Err(_) => break,
        }
    }
    out
}

/// 执行子进程并可选超时、输入、字节上限；stdout/stderr 并发读取，避免管道阻塞。
pub fn run_process(
    mut cmd: Command,
    input: Option<Vec<u8>>,
    timeout_ms: Option<u64>,
    max_bytes: Option<usize>,
) -> ProcResult {
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return ProcResult {
                code: -1,
                stdout: Vec::new(),
                stderr: e.to_string(),
                overflow: false,
                timed_out: false,
                spawn_error: Some(e.to_string()),
            };
        }
    };
    let pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let mut stdin_pipe = child.stdin.take();
    if let Some(mut stdin) = stdin_pipe.take() {
        thread::spawn(move || {
            if let Some(data) = input {
                let _ = stdin.write_all(&data);
            }
            drop(stdin);
        });
    }
    let overflow = Arc::new(AtomicBool::new(false));
    let overflow_out = overflow.clone();
    let stdout_thread = thread::spawn(move || match stdout_pipe {
        Some(pipe) => read_stream(pipe, max_bytes, pid, overflow_out),
        None => Vec::new(),
    });
    let overflow_err = overflow.clone();
    let stderr_thread = thread::spawn(move || match stderr_pipe {
        Some(pipe) => read_stream(pipe, None, pid, overflow_err),
        None => Vec::new(),
    });
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let status = child.wait();
        let _ = tx.send(status.ok().and_then(|s| s.code()));
    });
    let mut timed_out = false;
    let status_code = if let Some(ms) = timeout_ms {
        match rx.recv_timeout(Duration::from_millis(ms)) {
            Ok(c) => c,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                timed_out = true;
                kill_pid(pid);
                rx.recv().ok().flatten()
            }
            Err(_) => None,
        }
    } else {
        rx.recv().ok().flatten()
    };
    let stdout = stdout_thread.join().unwrap_or_default();
    let stderr_bytes = stderr_thread.join().unwrap_or_default();
    let is_overflow = overflow.load(Ordering::SeqCst);
    let mut code = status_code.unwrap_or(-1);
    if is_overflow {
        code = -2;
    }
    ProcResult {
        code,
        stdout,
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
        overflow: is_overflow,
        timed_out,
        spawn_error: None,
    }
}

pub fn run_program(
    program: &str,
    args: &[OsString],
    cwd: Option<&str>,
    envs: &[(&str, &str)],
    input: Option<Vec<u8>>,
    timeout_ms: Option<u64>,
    max_bytes: Option<usize>,
) -> ProcResult {
    let mut cmd = Command::new(program);
    cmd.args(args);
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    run_process(cmd, input, timeout_ms, max_bytes)
}

pub fn split_lines_crlf(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\n' {
            out.push(std::mem::take(&mut cur));
        } else if ch == '\r' && chars.peek() == Some(&'\n') {
            // 由下一次 \n 处理切分
        } else {
            cur.push(ch);
        }
    }
    out.push(cur);
    out
}

pub fn trim_tail_chars(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        return s.to_string();
    }
    s.chars().skip(count - max_chars).collect()
}

pub fn remove_file_force(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {}
    }
}