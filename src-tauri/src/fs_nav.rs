use crate::types::{DirInfo, DirItem};
use crate::util::{basename, dirname, home_dir, join_path, normalize_path};
use std::cmp::Ordering;
use std::fs;
use std::path::Path;

const MAX_REPO_PROBES: usize = 400;

fn lower_chars(s: &str) -> Vec<char> {
    s.to_lowercase().chars().collect()
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let ac = lower_chars(a);
    let bc = lower_chars(b);
    let mut i = 0usize;
    let mut j = 0usize;
    while i < ac.len() && j < bc.len() {
        let ca = ac[i];
        let cb = bc[j];
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let si = i;
            while i < ac.len() && ac[i].is_ascii_digit() {
                i += 1;
            }
            let sj = j;
            while j < bc.len() && bc[j].is_ascii_digit() {
                j += 1;
            }
            let na: String = ac[si..i].iter().collect();
            let nb: String = bc[sj..j].iter().collect();
            let ta = na.trim_start_matches('0');
            let tb = nb.trim_start_matches('0');
            let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
            if ord != Ordering::Equal {
                return ord;
            }
            continue;
        }
        if ca != cb {
            return ca.cmp(&cb);
        }
        i += 1;
        j += 1;
    }
    ac.len().cmp(&bc.len())
}

fn mark_repos(dirs: &mut [DirItem]) {
    let limit = dirs.len().min(MAX_REPO_PROBES);
    for d in dirs.iter_mut().take(limit) {
        if Path::new(&d.path).join(".git").exists() {
            d.is_repo = true;
        }
    }
}

pub fn list_dir(raw: &str) -> Result<DirInfo, String> {
    let p = if raw.is_empty() { home_dir() } else { normalize_path(raw) };
    let entries = fs::read_dir(&p).map_err(|e| e.to_string())?;
    let mut has_git = false;
    let mut dirs: Vec<DirItem> = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let ok = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            has_git = true;
        }
        if !ok {
            continue;
        }
        if name.starts_with('.') || name == "$RECYCLE.BIN" || name == "System Volume Information" {
            continue;
        }
        let child = join_path(&p, &name);
        dirs.push(DirItem { name, path: child, is_repo: false });
    }
    dirs.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    mark_repos(&mut dirs);
    let parent_path = dirname(&p);
    let parent = if parent_path == p { None } else { Some(parent_path) };
    let name = basename(&p);
    Ok(DirInfo {
        path: p.clone(),
        parent,
        name: if name.is_empty() { p } else { name },
        home: home_dir(),
        is_repo: has_git,
        dirs,
    })
}

pub fn list_drives() -> Vec<DirItem> {
    #[cfg(not(windows))]
    {
        vec![DirItem { name: "/".into(), path: "/".into(), is_repo: false }]
    }
    #[cfg(windows)]
    {
        let mut out = Vec::new();
        for ch in 'A'..='Z' {
            let p = format!("{}:\\", ch);
            if Path::new(&p).exists() {
                out.push(DirItem { name: format!("{}:", ch), path: p, is_repo: false });
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        out
    }
}