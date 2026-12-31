#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod checks;
mod fs_nav;
mod git;
mod media;
mod merge;
mod smart_merge;
mod state;
mod store;
mod types;
mod updater;
mod util;

use crate::types::*;
use std::path::Path;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager};

async fn blocking<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

fn open_repo(raw: &str) -> OpenResult {
    if let Some(current) = state::get_current_repo() {
        let _ = merge::abort_for_close(&current);
    }
    merge::reset_pull_session();
    let res = git::open_repo_at(raw);
    if res.ok {
        if let Some(st) = &res.status {
            state::set_current_repo(Some(st.path.clone()));
        }
    }
    res
}

#[tauri::command]
async fn app_startup() -> Result<StartupData, String> {
    blocking(|| {
        let cli = state::cli();
        let view = match cli.view.as_deref() {
            Some("history") => "history",
            Some("stats") => "stats",
            Some("explorer") => "explorer",
            _ => "changes",
        };
        let mut status: Option<RepoStatus> = None;
        if let Some(raw) = cli.repo.clone() {
            let r = open_repo(&raw);
            if r.ok {
                status = r.status;
            }
        } else if let Some(repo) = state::get_current_repo() {
            status = git::get_status(&repo).ok();
        } else if cli.ui.is_none() && cli.screenshot.is_none() {
            let recent = store::load_recent();
            if let Some(last) = recent.first() {
                let r = open_repo(&last.path);
                if r.ok {
                    status = r.status;
                }
            }
        }
        Ok(StartupData {
            status,
            recent: store::load_recent(),
            view: view.to_string(),
            open: cli.ui.clone(),
            dir: cli.dir.clone(),
            tab: cli.tab.clone(),
        })
    })
    .await
}

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
async fn fs_list_dir(path: String) -> Result<DirInfo, String> {
    blocking(move || fs_nav::list_dir(&path)).await
}

#[tauri::command]
fn fs_drives() -> Vec<DirItem> {
    fs_nav::list_drives()
}

#[tauri::command]
async fn repo_open(path: String) -> Result<OpenResult, String> {
    blocking(move || Ok(open_repo(&path))).await
}

#[tauri::command]
fn repo_recent() -> Vec<RecentRepo> {
    store::load_recent()
}

#[tauri::command]
fn repo_remove_recent(path: String) -> Vec<RecentRepo> {
    store::remove_recent(&path)
}

#[tauri::command]
async fn repo_clone(url: String, dir: String) -> Result<OpenResult, String> {
    blocking(move || {
        let r = git::clone_repo(&url, &dir);
        if !r.ok {
            return Ok(OpenResult { ok: false, error: r.error, status: None, recent: None });
        }
        let target = util::normalize_path(dir.trim());
        Ok(open_repo(&target))
    })
    .await
}

#[tauri::command]
fn repo_close() -> Result<(), String> {
    if let Some(repo) = state::get_current_repo() {
        let _ = merge::abort_for_close(&repo);
    }
    merge::reset_pull_session();
    state::set_current_repo(None);
    Ok(())
}

#[tauri::command]
async fn git_status() -> Result<RepoStatus, String> {
    let repo = state::require_repo()?;
    blocking(move || git::get_status(&repo)).await
}

#[tauri::command]
async fn git_diff(path: String, staged: bool, untracked: Option<bool>) -> Result<DiffResult, String> {
    let repo = state::require_repo()?;
    blocking(move || git::diff_file(&repo, &path, staged, untracked.unwrap_or(false))).await
}

#[tauri::command]
async fn git_stage(paths: Vec<String>) -> Result<(), String> {
    let repo = state::require_repo()?;
    blocking(move || git::stage_files(&repo, &paths)).await
}

#[tauri::command]
async fn git_unstage(paths: Vec<String>) -> Result<(), String> {
    let repo = state::require_repo()?;
    blocking(move || git::unstage_files(&repo, &paths)).await
}

#[tauri::command]
async fn git_discard(paths: Vec<String>) -> Result<(), String> {
    let repo = state::require_repo()?;
    blocking(move || git::discard_files(&repo, &paths)).await
}

#[tauri::command]
async fn git_discard_all() -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::discard_all_changes(&repo))).await
}

#[tauri::command]
async fn git_commit(title: String, desc: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::commit_changes(&repo, &title, &desc))).await
}

#[tauri::command]
async fn git_precommit_checks(staged_paths: Vec<String>, skip_format: bool, app: AppHandle) -> Result<PrecommitReport, String> {
    let repo = state::require_repo()?;
    blocking(move || {
        let app_cb = app.clone();
        let mut report = checks::run_precommit_checks(&repo, &staged_paths, skip_format, move |step| {
            let _ = app_cb.emit("git:precommitProgress", &step);
        });
        let format_ran = report.steps.iter().any(|s| s.id == "format" && (s.status == "pass" || s.status == "fail"));
        if format_ran {
            let existing: Vec<String> = staged_paths
                .iter()
                .filter(|p| Path::new(&repo).join(p).exists())
                .cloned()
                .collect();
            if !existing.is_empty() {
                match git::stage_files(&repo, &existing) {
                    Ok(_) => report.restaged = Some(true),
                    Err(e) => {
                        report.ok = false;
                        report.restage_error = Some(e);
                    }
                }
            }
        }
        Ok(report)
    })
    .await
}

#[tauri::command]
async fn git_pending_action() -> Result<PullOutcome, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::pending_session(&repo))).await
}

#[tauri::command]
async fn git_finish_pending() -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::finish_pending(&repo))).await
}

#[tauri::command]
async fn git_abort_pending() -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::abort_pending(&repo))).await
}

#[tauri::command]
async fn git_branches() -> Result<Vec<BranchInfo>, String> {
    let repo = state::require_repo()?;
    blocking(move || git::list_branches(&repo)).await
}

#[tauri::command]
async fn git_remote_branches() -> Result<Vec<RemoteBranchInfo>, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::list_remote_branches(&repo))).await
}

#[tauri::command]
async fn git_tags() -> Result<Vec<TagInfo>, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::list_tags(&repo))).await
}

#[tauri::command]
async fn git_branch_switch(name: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::switch_branch(&repo, &name))).await
}

#[tauri::command]
async fn git_branch_create(name: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::create_branch(&repo, &name))).await
}

#[tauri::command]
async fn git_branch_merge(name: String) -> Result<PullOutcome, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::merge_branch_auto(&repo, &name))).await
}

#[tauri::command]
async fn git_branch_delete(name: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::delete_branch(&repo, &name))).await
}

#[tauri::command]
async fn git_branch_checkout_remote(full: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::checkout_remote(&repo, &full))).await
}

#[tauri::command]
async fn git_tag_create(name: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::create_tag(&repo, &name))).await
}

#[tauri::command]
async fn git_tag_push(name: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::push_tag(&repo, &name))).await
}

#[tauri::command]
async fn git_stashes() -> Result<Vec<StashEntry>, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::list_stashes(&repo))).await
}

#[tauri::command]
async fn git_stash_save(message: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::stash_save(&repo, &message))).await
}

#[tauri::command]
async fn git_stash_pop(stash_ref: String) -> Result<PullOutcome, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::stash_pop_auto(&repo, &stash_ref))).await
}

#[tauri::command]
async fn git_fetch() -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::fetch_remote(&repo))).await
}

#[tauri::command]
async fn git_pull() -> Result<PullOutcome, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::pull_auto(&repo))).await
}

#[tauri::command]
async fn git_resolve_pull(resolutions: Vec<FileResolution>) -> Result<PullOutcome, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::resolve_pull(&repo, &resolutions))).await
}

#[tauri::command]
async fn git_abort_pull() -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(merge::abort_pull(&repo))).await
}

#[tauri::command]
async fn git_push() -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::push_remote(&repo))).await
}

#[tauri::command]
async fn git_apply_hunk(path: String, staged: bool, patch: String) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::apply_hunk(&repo, &path, staged, &patch))).await
}

#[tauri::command]
async fn git_ignore(paths: Vec<String>) -> Result<ActionResult, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::ignore_paths(&repo, &paths))).await
}

#[tauri::command]
async fn git_commits(limit: Option<i64>, path: Option<String>) -> Result<Vec<CommitSummary>, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::list_commits(&repo, limit.unwrap_or(200), path.as_deref()))).await
}

#[tauri::command]
async fn git_files() -> Result<Vec<String>, String> {
    let repo = state::require_repo()?;
    blocking(move || git::list_worktree_files(&repo)).await
}

#[tauri::command]
async fn git_file_commits(path: String, limit: Option<i64>) -> Result<Vec<CommitSummary>, String> {
    let repo = state::require_repo()?;
    blocking(move || Ok(git::list_file_commits(&repo, &path, limit.unwrap_or(200)))).await
}

#[tauri::command]
async fn git_commit_detail(hash: String) -> Result<CommitDetail, String> {
    let repo = state::require_repo()?;
    blocking(move || git::commit_detail(&repo, &hash)).await
}

#[tauri::command]
async fn git_commit_file_diff(hash: String, path: String) -> Result<DiffResult, String> {
    let repo = state::require_repo()?;
    blocking(move || git::commit_file_diff(&repo, &hash, &path)).await
}

#[tauri::command]
async fn git_file_at_commit(hash: String, path: String) -> Result<DiffResult, String> {
    let repo = state::require_repo()?;
    blocking(move || git::file_at_commit(&repo, &hash, &path)).await
}

#[tauri::command]
async fn git_blame(path: String) -> Result<BlameData, String> {
    let repo = state::require_repo()?;
    blocking(move || git::blame_file(&repo, &path)).await
}

#[tauri::command]
async fn git_compare_branches(base: String, head: String) -> Result<BranchCompare, String> {
    let repo = state::require_repo()?;
    blocking(move || git::compare_branches(&repo, &base, &head)).await
}

#[tauri::command]
async fn git_compare_file_diff(
    base: String,
    head: String,
    path: String,
    merge_base: Option<String>,
) -> Result<DiffResult, String> {
    let repo = state::require_repo()?;
    blocking(move || git::compare_file_diff(&repo, &base, &head, &path, merge_base.as_deref())).await
}

#[tauri::command]
async fn git_file_branch_diff(branch: String, path: String) -> Result<FileBranchDiff, String> {
    let repo = state::require_repo()?;
    blocking(move || git::file_branch_diff(&repo, &branch, &path)).await
}

#[tauri::command]
async fn git_stats(key: Option<String>) -> Result<StatsData, String> {
    let repo = state::require_repo()?;
    blocking(move || git::get_stats(&repo, key.as_deref())).await
}

#[tauri::command]
fn shell_reveal(path: Option<String>) -> Result<(), String> {
    let Some(repo) = state::get_current_repo() else { return Ok(()) };
    if let Some(p) = path.filter(|s| !s.is_empty()) {
        let full = Path::new(&repo).join(p);
        let full_s = full.to_string_lossy().to_string();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("explorer.exe");
            cmd.raw_arg(format!("/select,\"{}\"", full_s));
            let _ = cmd.spawn();
        }
        #[cfg(not(windows))]
        {
            if let Some(parent) = full.parent() {
                let _ = open::that(parent);
            }
        }
    } else {
        let _ = open::that(&repo);
    }
    Ok(())
}

#[tauri::command]
async fn shell_open_file(rel_path: String) -> Result<(), String> {
    let repo = state::require_repo()?;
    let full = Path::new(&repo).join(rel_path);
    open::that(&full).map_err(|e| e.to_string())
}

#[tauri::command]
fn clipboard_write(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn win_min(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn win_max(window: tauri::WebviewWindow) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn win_close(window: tauri::WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
fn win_is_maximized(window: tauri::WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn win_start_drag(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn updater_state() -> UpdateState {
    updater::state()
}

#[tauri::command]
async fn updater_check(app: AppHandle) -> Result<UpdateCheckResult, String> {
    blocking(move || Ok(updater::check_now(&app))).await
}

#[tauri::command]
fn updater_install(app: AppHandle) {
    updater::install(&app);
}

#[tauri::command]
fn updater_download(app: AppHandle) {
    updater::download(&app);
}

fn main() {
    let cli = state::parse_args();
    if let Some(dir) = &cli.user_data_dir {
        store::set_user_data_dir(dir.clone());
    }
    state::init_cli(cli);
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(repo) = args.iter().find_map(|a| a.strip_prefix("--repo=")) {
                if !repo.is_empty() {
                    let _ = app.emit("app:secondInstance", repo.to_string());
                }
            }
        }))
        .register_uri_scheme_protocol("gitgui", |_ctx, request| media::handle(&request))
        .invoke_handler(tauri::generate_handler![
            app_startup,
            app_version,
            fs_list_dir,
            fs_drives,
            repo_open,
            repo_recent,
            repo_remove_recent,
            repo_clone,
            repo_close,
            git_status,
            git_diff,
            git_stage,
            git_unstage,
            git_discard,
            git_discard_all,
            git_commit,
            git_precommit_checks,
            git_pending_action,
            git_finish_pending,
            git_abort_pending,
            git_branches,
            git_remote_branches,
            git_tags,
            git_branch_switch,
            git_branch_create,
            git_branch_merge,
            git_branch_delete,
            git_branch_checkout_remote,
            git_tag_create,
            git_tag_push,
            git_stashes,
            git_stash_save,
            git_stash_pop,
            git_fetch,
            git_pull,
            git_resolve_pull,
            git_abort_pull,
            git_push,
            git_apply_hunk,
            git_ignore,
            git_commits,
            git_files,
            git_file_commits,
            git_commit_detail,
            git_commit_file_diff,
            git_file_at_commit,
            git_blame,
            git_compare_branches,
            git_compare_file_diff,
            git_file_branch_diff,
            git_stats,
            shell_reveal,
            shell_open_file,
            clipboard_write,
            win_min,
            win_max,
            win_close,
            win_is_maximized,
            win_start_drag,
            updater_state,
            updater_check,
            updater_install,
            updater_download
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let cli = state::cli();
                if cli.screenshot.is_some() {
                    if let (Some(w), Some(h)) = (cli.width, cli.height) {
                        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(w, h)));
                    }
                }
                let win_evt = window.clone();
                let last_max = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
                    window.is_maximized().unwrap_or(false),
                ));
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::Resized(_) = event {
                        let now = win_evt.is_maximized().unwrap_or(false);
                        if last_max.swap(now, std::sync::atomic::Ordering::SeqCst) != now {
                            let _ = win_evt.emit("win:maximized", now);
                        }
                    }
                });
            }
            updater::init(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}