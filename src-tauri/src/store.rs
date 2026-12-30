use crate::types::RecentRepo;
use crate::util::{basename, normalize_path, unix_ms};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;

static USER_DATA_DIR: OnceLock<String> = OnceLock::new();

pub fn set_user_data_dir(dir: String) {
    let _ = USER_DATA_DIR.set(dir);
}

pub fn user_data_dir() -> String {
    if let Some(d) = USER_DATA_DIR.get() {
        return normalize_path(d);
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.is_empty() {
                return normalize_path(&format!("{}\\GitGUI", appdata));
            }
        }
    }
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.is_empty() {
            return normalize_path(&format!("{}/GitGUI", xdg));
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    normalize_path(&format!("{}/.config/GitGUI", home))
}

fn file() -> PathBuf {
    PathBuf::from(user_data_dir()).join("recent.json")
}

pub fn load_recent() -> Vec<RecentRepo> {
    let Ok(raw) = fs::read_to_string(file()) else { return Vec::new() };
    let Ok(j) = serde_json::from_str::<serde_json::Value>(&raw) else { return Vec::new() };
    let Some(arr) = j.as_array() else { return Vec::new() };
    let mut out = Vec::new();
    for item in arr {
        let Some(path) = item.get("path").and_then(|v| v.as_str()) else { continue };
        let Some(name) = item.get("name").and_then(|v| v.as_str()) else { continue };
        let last_opened = item.get("lastOpened").and_then(|v| v.as_i64()).unwrap_or(0);
        out.push(RecentRepo { path: path.to_string(), name: name.to_string(), last_opened });
    }
    out
}

fn persist(list: &[RecentRepo]) {
    let path = file();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(s) = serde_json::to_string_pretty(list) {
        let _ = fs::write(path, s);
    }
}

pub fn add_recent(repo_path: &str) -> Vec<RecentRepo> {
    let lower = repo_path.to_lowercase();
    let mut list: Vec<RecentRepo> = load_recent().into_iter().filter(|r| r.path.to_lowercase() != lower).collect();
    let name = basename(repo_path);
    list.insert(
        0,
        RecentRepo {
            path: repo_path.to_string(),
            name: if name.is_empty() { repo_path.to_string() } else { name },
            last_opened: unix_ms(),
        },
    );
    list.truncate(8);
    persist(&list);
    list
}

pub fn remove_recent(repo_path: &str) -> Vec<RecentRepo> {
    let lower = repo_path.to_lowercase();
    let next: Vec<RecentRepo> = load_recent().into_iter().filter(|r| r.path.to_lowercase() != lower).collect();
    persist(&next);
    next
}