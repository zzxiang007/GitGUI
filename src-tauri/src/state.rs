use std::sync::{LazyLock, Mutex, OnceLock};

#[derive(Clone, Debug, Default)]
pub struct CliArgs {
    pub repo: Option<String>,
    pub view: Option<String>,
    pub ui: Option<String>,
    pub dir: Option<String>,
    pub tab: Option<String>,
    pub screenshot: Option<String>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub user_data_dir: Option<String>,
    pub remote_debugging_port: Option<String>,
}

static CLI: OnceLock<CliArgs> = OnceLock::new();

fn arg_value(args: &[String], prefix: &str) -> Option<String> {
    args.iter()
        .find(|a| a.starts_with(prefix))
        .map(|a| a[prefix.len()..].to_string())
        .filter(|s| !s.is_empty())
}

pub fn parse_args() -> CliArgs {
    let args: Vec<String> = std::env::args().skip(1).collect();
    CliArgs {
        repo: arg_value(&args, "--repo="),
        view: arg_value(&args, "--view="),
        ui: arg_value(&args, "--ui="),
        dir: arg_value(&args, "--dir="),
        tab: arg_value(&args, "--uitab="),
        screenshot: arg_value(&args, "--screenshot="),
        width: arg_value(&args, "--w=").and_then(|s| s.parse().ok()),
        height: arg_value(&args, "--h=").and_then(|s| s.parse().ok()),
        user_data_dir: arg_value(&args, "--user-data-dir="),
        remote_debugging_port: arg_value(&args, "--remote-debugging-port="),
    }
}

pub fn cli() -> &'static CliArgs {
    CLI.get_or_init(CliArgs::default)
}

pub fn init_cli(parsed: CliArgs) {
    #[cfg(windows)]
    {
        if let Some(dir) = &parsed.user_data_dir {
            if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir);
            }
        }
        if let Some(port) = &parsed.remote_debugging_port {
            let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
            if !existing.contains("--remote-debugging-port") {
                let next = if existing.trim().is_empty() {
                    format!("--remote-debugging-port={}", port)
                } else {
                    format!("{} --remote-debugging-port={}", existing, port)
                };
                std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", next);
            }
        }
    }
    let _ = CLI.set(parsed);
}

static CURRENT_REPO: LazyLock<Mutex<Option<String>>> = LazyLock::new(|| Mutex::new(None));

pub fn get_current_repo() -> Option<String> {
    CURRENT_REPO.lock().unwrap().clone()
}

pub fn set_current_repo(repo: Option<String>) {
    *CURRENT_REPO.lock().unwrap() = repo;
}

pub fn require_repo() -> Result<String, String> {
    get_current_repo().ok_or_else(|| "未打开仓库".to_string())
}