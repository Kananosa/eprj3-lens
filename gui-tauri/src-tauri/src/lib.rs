// EPRJ3 Lens Tauri GUI 后端。
//
// 壳子不打包 Node：spawn 系统 PATH 里的 `node`，跑打包为 resources 的
// 现有 CLI（src/cli.js）。只暴露白名单命令：选目录、读状态、读报告、
// 跑 init/review/snapshot、列 git 仓库 commits、比对两个 commit。
// 前端传不进任意命令或参数；git 地址与 ref 都先校验防参数注入。
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

const CONFIG_NAME: &str = ".eprj3-lens.json";
const STATE_DIR: &str = ".eprj3-lens";
const REPORT_NAME: &str = "report.html";
const RUN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
struct Busy(Mutex<bool>);

/// git 比对的 clone 缓存：同一地址复用临时 clone（列 log 与比对共用），
/// 地址变化时删掉旧临时目录重新 clone。本地路径不 clone、不删。
struct CachedRepo {
    address: String,
    dir: PathBuf,
    temp_root: Option<PathBuf>,
}

#[derive(Default)]
struct GitCache(Arc<Mutex<Option<CachedRepo>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectStatus {
    initialized: bool,
    config_dir: Option<String>,
    project_name: Option<String>,
    project_uuid: Option<String>,
    baseline_at_ms: Option<u128>,
    has_report: bool,
}

#[derive(Serialize)]
struct RunResult {
    ok: bool,
    output: String,
    error: Option<String>,
}

#[derive(Serialize)]
struct CommitInfo {
    sha: String,
    short: String,
    subject: String,
    author: String,
    date: String,
    refs: String,
}

/// commit 树的一行：graph 是 `git log --graph` 的线条前缀，
/// commit 为 None 时是纯连接线行。
#[derive(Serialize)]
struct GitRow {
    graph: String,
    commit: Option<CommitInfo>,
}

#[derive(Serialize)]
struct GitLogResult {
    ok: bool,
    error: Option<String>,
    rows: Vec<GitRow>,
}

#[derive(Serialize)]
struct GitDiffResult {
    ok: bool,
    output: String,
    error: Option<String>,
    report: Option<String>,
}

/// 从 start 向上找 .eprj3-lens.json，和 CLI 的 findConfig 语义一致。
fn find_config_dir(start: &Path) -> Option<PathBuf> {
    let mut dir = start.to_path_buf();
    loop {
        if dir.join(CONFIG_NAME).is_file() {
            return Some(dir);
        }
        if !dir.pop() {
            return None;
        }
    }
}

fn read_status(dir: &Path) -> Result<ProjectStatus, String> {
    let Some(config_dir) = find_config_dir(dir) else {
        return Ok(ProjectStatus {
            initialized: false,
            config_dir: None,
            project_name: None,
            project_uuid: None,
            baseline_at_ms: None,
            has_report: false,
        });
    };
    let text = fs::read_to_string(config_dir.join(CONFIG_NAME))
        .map_err(|e| format!("读不了 {}：{e}", CONFIG_NAME))?;
    let config: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| format!("{CONFIG_NAME} 不是合法 JSON，请修正或删除后重新 init"))?;
    let baseline_rel = config
        .get("baseline")
        .and_then(|v| v.as_str())
        .unwrap_or(".eprj3-lens/baseline.epru");
    let baseline_at_ms = fs::metadata(config_dir.join(baseline_rel))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis());
    Ok(ProjectStatus {
        initialized: true,
        config_dir: Some(config_dir.to_string_lossy().into_owned()),
        project_name: config
            .get("projectName")
            .and_then(|v| v.as_str())
            .map(str::to_owned),
        project_uuid: config
            .get("projectUuid")
            .and_then(|v| v.as_str())
            .map(str::to_owned),
        baseline_at_ms,
        has_report: config_dir.join(STATE_DIR).join(REPORT_NAME).is_file(),
    })
}

/// 定位打包进 resources 的 cli.js；开发期（tauri dev 未打包 resources 时）
/// 回退到仓库相对路径。也可用环境变量 EPRJ3_LENS_CLI 指定。
fn cli_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("EPRJ3_LENS_CLI") {
        let path = PathBuf::from(custom);
        if path.is_file() {
            return Ok(path);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("src").join("cli.js"));
        candidates.push(resource_dir.join("_up_").join("src").join("cli.js"));
    }
    // 开发期：exe 在 gui-tauri/src-tauri/target/<profile>/ 下，
    // 仓库 src 在上四级。CARGO_MANIFEST_DIR 是编译期路径，只作兜底。
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("src")
            .join("cli.js"),
    );
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "找不到打包的 CLI（src/cli.js），请重新安装或设置 EPRJ3_LENS_CLI".to_string())
}

fn run_command(
    program: &str,
    dir: &Path,
    args: &[String],
    not_found: &str,
) -> Result<RunResult, String> {
    let mut child = Command::new(program)
        .args(args)
        .current_dir(dir)
        // git clone/fetch 不弹终端凭据提示，失败直接报错回界面。
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                not_found.to_string()
            } else {
                format!("启动 {program} 失败：{e}")
            }
        })?;
    // 两条管道各开一个线程读，避免输出大时堵死子进程。
    let mut stdout_pipe = child.stdout.take().expect("stdout piped");
    let mut stderr_pipe = child.stderr.take().expect("stderr piped");
    let stdout_thread = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = stdout_pipe.read_to_string(&mut buf);
        buf
    });
    let stderr_thread = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = stderr_pipe.read_to_string(&mut buf);
        buf
    });

    let deadline = Instant::now() + RUN_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Ok(RunResult {
                        ok: false,
                        output: String::new(),
                        error: Some("运行超时（5 分钟），已停止".into()),
                    });
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("等待命令结束失败：{e}")),
        }
    };
    let stdout = stdout_thread.join().unwrap_or_default();
    let stderr = stderr_thread.join().unwrap_or_default();
    if status.success() {
        Ok(RunResult {
            ok: true,
            output: stdout.trim().to_string(),
            error: None,
        })
    } else {
        let message = if stderr.trim().is_empty() {
            stdout.trim().to_string()
        } else {
            stderr.trim().to_string()
        };
        Ok(RunResult {
            ok: false,
            output: stdout.trim().to_string(),
            error: Some(if message.is_empty() {
                format!("命令退出码 {}", status.code().unwrap_or(-1))
            } else {
                message
            }),
        })
    }
}


fn run_node_cli(app: &AppHandle, dir: &Path, args: &[String]) -> Result<RunResult, String> {
    let cli = cli_path(app)?;
    let mut full_args = vec![cli.to_string_lossy().into_owned()];
    full_args.extend(args.iter().cloned());
    run_command(
        "node",
        dir,
        &full_args,
        "找不到 node：本应用不打包 Node，请先安装 Node.js 18+ 并确认 node 在 PATH 里",
    )
}

fn run_git(dir: &Path, args: &[String]) -> Result<RunResult, String> {
    run_command("git", dir, args, "找不到 git：git 比对需要本机安装 git")
}

fn strings(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|part| part.to_string()).collect()
}

/// 地址校验：拒绝以 - 开头（防 git 参数注入）、空白/控制字符、
/// ext:: 等任意命令传输协议；带 scheme 时只允许常见 git 协议。
fn validate_address(raw: &str) -> Result<String, String> {
    let address = raw.trim().to_string();
    if address.is_empty() {
        return Err("请先填 git 仓库地址（https/ssh URL 或本地路径）".into());
    }
    if address.len() > 1000 || address.starts_with('-') {
        return Err(format!("仓库地址不合法：{address}"));
    }
    if Path::new(&address).is_dir() {
        return Ok(address);
    }
    if address.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("仓库地址不能含空白或控制字符".into());
    }
    if let Some((scheme, _)) = address.split_once("://") {
        if !matches!(scheme, "https" | "http" | "ssh" | "git" | "file") {
            return Err(format!("不支持的仓库地址协议：{scheme}"));
        }
    } else if address.contains("::") {
        return Err("不支持这种仓库地址（ext:: 等传输协议已禁用）".into());
    }
    Ok(address)
}

/// ref 校验：只允许 git ref 合法字符，拒绝以 - 开头防参数注入。
fn validate_ref(raw: &str) -> Result<String, String> {
    let git_ref = raw.trim().to_string();
    if git_ref.is_empty() || git_ref.len() > 200 || git_ref.starts_with('-') {
        return Err(format!("ref 不合法：{raw}"));
    }
    let valid = git_ref.chars().all(|c| {
        c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/' | '~' | '^' | '@' | '{' | '}')
    });
    if !valid || git_ref.contains("..") || git_ref.starts_with('/') || git_ref.ends_with('/') {
        return Err(format!("ref 不合法：{raw}"));
    }
    Ok(git_ref)
}

fn temp_stamp() -> u128 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 拿到可用的仓库目录：本地路径直接用；远程地址 clone 到临时目录并缓存，
/// 同地址复用（顺带 fetch 更新，fetch 失败不挡用缓存），地址变化删旧 clone。
fn ensure_repo(cache: &Arc<Mutex<Option<CachedRepo>>>, address: &str) -> Result<PathBuf, String> {
    let mut guard = cache.lock().map_err(|_| "内部状态错误".to_string())?;
    if let Some(cached) = guard.as_ref() {
        if cached.address == address {
            let dir = cached.dir.clone();
            if cached.temp_root.is_some() {
                let _ = run_git(&dir, &strings(&["fetch", "--all", "--tags", "--prune", "--quiet"]));
            }
            return Ok(dir);
        }
    }
    if let Some(old) = guard.take() {
        if let Some(temp_root) = old.temp_root {
            let _ = fs::remove_dir_all(temp_root);
        }
    }
    let local = Path::new(address);
    if local.is_dir() {
        let check = run_git(local, &strings(&["rev-parse", "--git-dir"]))?;
        if !check.ok {
            return Err(format!("本地路径不是 git 仓库：{address}"));
        }
        let dir = local.to_path_buf();
        *guard = Some(CachedRepo {
            address: address.to_string(),
            dir: dir.clone(),
            temp_root: None,
        });
        return Ok(dir);
    }
    let temp_root = std::env::temp_dir().join(format!(
        "eprj3-lens-git-{}-{}",
        std::process::id(),
        temp_stamp()
    ));
    fs::create_dir_all(&temp_root).map_err(|e| format!("建不了临时目录：{e}"))?;
    let dest = temp_root.join("repo");
    let dest_arg = dest.to_string_lossy().into_owned();
    let clone = run_git(
        &temp_root,
        &strings(&[
            "clone",
            "--no-checkout",
            "--quiet",
            "--",
            address,
            &dest_arg,
        ]),
    );
    match clone {
        Ok(result) if result.ok => {
            *guard = Some(CachedRepo {
                address: address.to_string(),
                dir: dest.clone(),
                temp_root: Some(temp_root),
            });
            Ok(dest)
        }
        Ok(result) => {
            let _ = fs::remove_dir_all(&temp_root);
            Err(format!(
                "clone 仓库失败，请确认地址和访问权限：{}",
                result.error.unwrap_or_default()
            ))
        }
        Err(e) => {
            let _ = fs::remove_dir_all(&temp_root);
            Err(e)
        }
    }
}

fn git_log_impl(cache: &Arc<Mutex<Option<CachedRepo>>>, raw_address: &str) -> GitLogResult {
    let fail = |error: String| GitLogResult {
        ok: false,
        error: Some(error),
        rows: Vec::new(),
    };
    let address = match validate_address(raw_address) {
        Ok(address) => address,
        Err(e) => return fail(e),
    };
    let dir = match ensure_repo(cache, &address) {
        Ok(dir) => dir,
        Err(e) => return fail(e),
    };
    // \x1f 是 unit separator，提交信息里不会出现，用来切 graph 前缀和字段。
    let args = strings(&[
        "log",
        "--graph",
        "--all",
        "--date-order",
        "-n",
        "100",
        "--format=%x1f%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%D",
    ]);
    match run_git(&dir, &args) {
        Ok(result) if result.ok => {
            let rows = result
                .output
                .lines()
                .map(|line| match line.split_once('\u{1f}') {
                    Some((graph, rest)) => {
                        let fields: Vec<&str> = rest.split('\u{1f}').collect();
                        let get = |index: usize| {
                            fields.get(index).map(|value| value.to_string()).unwrap_or_default()
                        };
                        GitRow {
                            graph: graph.to_string(),
                            commit: Some(CommitInfo {
                                sha: get(0),
                                short: get(1),
                                subject: get(2),
                                author: get(3),
                                date: get(4),
                                refs: get(5),
                            }),
                        }
                    }
                    None => GitRow {
                        graph: line.to_string(),
                        commit: None,
                    },
                })
                .collect();
            GitLogResult {
                ok: true,
                error: None,
                rows,
            }
        }
        Ok(result) => fail(format!(
            "读不了 commit 列表（仓库可能还没有提交）：{}",
            result.error.unwrap_or_default()
        )),
        Err(e) => fail(e),
    }
}

/// 把 ref 解析成 commit SHA；clone 里非默认分支只有 origin/<分支>，
/// 本地解析不到时再试 origin/ 前缀。WORKTREE 只对本地仓库有意义，原样传。
fn resolve_ref(dir: &Path, git_ref: &str, is_remote_clone: bool) -> Result<String, String> {
    if git_ref == "WORKTREE" {
        if is_remote_clone {
            return Err("远程仓库不能用 WORKTREE，请选两个 commit".into());
        }
        return Ok(git_ref.to_string());
    }
    for candidate in [git_ref.to_string(), format!("origin/{git_ref}")] {
        let spec = format!("{candidate}^{{commit}}");
        if let Ok(result) = run_git(dir, &strings(&["rev-parse", "--verify", "--quiet", &spec])) {
            if result.ok && !result.output.is_empty() {
                return Ok(result.output);
            }
        }
    }
    Err(format!("ref 不存在：{git_ref}"))
}

fn git_diff_impl(
    app: &AppHandle,
    cache: &Arc<Mutex<Option<CachedRepo>>>,
    raw_address: &str,
    raw_old: &str,
    raw_new: &str,
) -> GitDiffResult {
    let fail = |error: String| GitDiffResult {
        ok: false,
        output: String::new(),
        error: Some(error),
        report: None,
    };
    let address = match validate_address(raw_address) {
        Ok(address) => address,
        Err(e) => return fail(e),
    };
    let old_ref = match validate_ref(raw_old) {
        Ok(git_ref) => git_ref,
        Err(e) => return fail(e),
    };
    let new_ref = match validate_ref(raw_new) {
        Ok(git_ref) => git_ref,
        Err(e) => return fail(e),
    };
    let dir = match ensure_repo(cache, &address) {
        Ok(dir) => dir,
        Err(e) => return fail(e),
    };
    let is_remote_clone = {
        let guard = cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .as_ref()
            .map(|cached| cached.temp_root.is_some())
            .unwrap_or(false)
    };
    let old_sha = match resolve_ref(&dir, &old_ref, is_remote_clone) {
        Ok(sha) => sha,
        Err(e) => return fail(e),
    };
    let new_sha = match resolve_ref(&dir, &new_ref, is_remote_clone) {
        Ok(sha) => sha,
        Err(e) => return fail(e),
    };
    let report_path = std::env::temp_dir().join(format!(
        "eprj3-lens-report-{}-{}.html",
        std::process::id(),
        temp_stamp()
    ));
    let report_arg = report_path.to_string_lossy().into_owned();
    let args = strings(&[
        "diff",
        &old_sha,
        &new_sha,
        "--format",
        "html",
        "--out",
        &report_arg,
    ]);
    let result = run_node_cli(app, &dir, &args);
    let report = fs::read_to_string(&report_path).ok();
    let _ = fs::remove_file(&report_path);
    match result {
        Ok(result) if result.ok => GitDiffResult {
            ok: true,
            output: result.output,
            error: None,
            report,
        },
        Ok(result) => fail(result.error.unwrap_or_else(|| "比对失败".into())),
        Err(e) => fail(e),
    }
}

fn acquire_busy(busy: &Busy) -> Result<bool, String> {
    let mut guard = busy.0.lock().map_err(|_| "内部状态错误".to_string())?;
    if *guard {
        return Ok(false);
    }
    *guard = true;
    Ok(true)
}

fn release_busy(busy: &Busy) {
    if let Ok(mut guard) = busy.0.lock() {
        *guard = false;
    }
}

#[tauri::command]
async fn git_log(
    busy: State<'_, Busy>,
    cache: State<'_, GitCache>,
    address: String,
) -> Result<GitLogResult, String> {
    if !acquire_busy(&*busy)? {
        return Ok(GitLogResult {
            ok: false,
            error: Some("上一个操作还在运行，稍等".into()),
            rows: Vec::new(),
        });
    }
    let cache = cache.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || git_log_impl(&cache, &address)).await;
    release_busy(&*busy);
    result.map_err(|e| format!("运行失败：{e}"))
}

#[tauri::command]
async fn git_diff(
    app: AppHandle,
    busy: State<'_, Busy>,
    cache: State<'_, GitCache>,
    address: String,
    old_ref: String,
    new_ref: String,
) -> Result<GitDiffResult, String> {
    if !acquire_busy(&*busy)? {
        return Ok(GitDiffResult {
            ok: false,
            output: String::new(),
            error: Some("上一个操作还在运行，稍等".into()),
            report: None,
        });
    }
    let cache = cache.0.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        git_diff_impl(&app, &cache, &address, &old_ref, &new_ref)
    })
    .await;
    release_busy(&*busy);
    result.map_err(|e| format!("运行失败：{e}"))
}

#[tauri::command]
async fn pick_project_dir(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("选择工程目录")
        .blocking_pick_folder()
        .map(|path| path.to_string())
}

#[tauri::command]
fn project_status(dir: String) -> Result<ProjectStatus, String> {
    read_status(Path::new(&dir))
}

#[tauri::command]
fn read_report(dir: String) -> Result<Option<String>, String> {
    let Some(config_dir) = find_config_dir(Path::new(&dir)) else {
        return Ok(None);
    };
    let report = config_dir.join(STATE_DIR).join(REPORT_NAME);
    if !report.is_file() {
        return Ok(None);
    }
    fs::read_to_string(&report)
        .map(Some)
        .map_err(|e| format!("读不了评审报告：{e}"))
}

#[tauri::command]
async fn run_action(
    app: AppHandle,
    busy: State<'_, Busy>,
    dir: String,
    action: String,
    force: bool,
) -> Result<RunResult, String> {
    {
        let mut guard = busy.0.lock().map_err(|_| "内部状态错误".to_string())?;
        if *guard {
            return Ok(RunResult {
                ok: false,
                output: String::new(),
                error: Some("上一个操作还在运行，稍等".into()),
            });
        }
        *guard = true;
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let dir_path = PathBuf::from(&dir);
        let args: Vec<String> = match action.as_str() {
            "init" => {
                let mut args = vec!["init".to_string()];
                if force {
                    args.push("--force".to_string());
                }
                args
            }
            "snapshot" => vec!["snapshot".to_string()],
            "review" => {
                let Some(config_dir) = find_config_dir(&dir_path) else {
                    return Ok(RunResult {
                        ok: false,
                        output: String::new(),
                        error: Some("还没存基线，请先点「① 首次：存基线」".into()),
                    });
                };
                let report_dir = config_dir.join(STATE_DIR);
                if let Err(e) = fs::create_dir_all(&report_dir) {
                    return Ok(RunResult {
                        ok: false,
                        output: String::new(),
                        error: Some(format!("建不了报告目录：{e}")),
                    });
                }
                vec![
                    "review".to_string(),
                    "--format".to_string(),
                    "html".to_string(),
                    "--out".to_string(),
                    report_dir.join(REPORT_NAME).to_string_lossy().into_owned(),
                ]
            }
            _ => return Err(format!("不支持的操作：{action}")),
        };
        run_node_cli(&app, &dir_path, &args)
    })
    .await;
    if let Ok(mut guard) = busy.0.lock() {
        *guard = false;
    }
    result.map_err(|e| format!("运行失败：{e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Busy::default())
        .manage(GitCache::default())
        .invoke_handler(tauri::generate_handler![
            pick_project_dir,
            project_status,
            read_report,
            run_action,
            git_log,
            git_diff
        ])
        .run(tauri::generate_context!())
        .expect("error while running EPRJ3 Lens GUI");
}

#[cfg(test)]
mod tests {
    use super::{validate_address, validate_ref};

    #[test]
    fn ref_validation() {
        assert!(validate_ref("HEAD~1").is_ok());
        assert!(validate_ref("feature/foo-1.2").is_ok());
        assert!(validate_ref("HEAD@{1}").is_ok());
        assert!(validate_ref("--upload-pack=touch").is_err());
        assert!(validate_ref("a b").is_err());
        assert!(validate_ref("a..b").is_err());
        assert!(validate_ref("").is_err());
    }

    #[test]
    fn address_validation() {
        assert!(validate_address("https://github.com/Kananosa/eprj3-lens.git").is_ok());
        assert!(validate_address("git@github.com:Kananosa/eprj3-lens.git").is_ok());
        assert!(validate_address("/home/user/repo").is_ok());
        assert!(validate_address("--upload-pack=touch").is_err());
        assert!(validate_address("ext::sh -c id").is_err());
        assert!(validate_address("ftp://example.com/repo").is_err());
        assert!(validate_address("").is_err());
    }
}
