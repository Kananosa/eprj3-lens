// EPRJ3 Lens Tauri GUI 后端。
//
// 壳子不打包 Node：spawn 系统 PATH 里的 `node`，跑打包为 resources 的
// 现有 CLI（src/cli.js）。只暴露白名单命令：选目录、读状态、读报告、
// 跑 init/review/snapshot。前端传不进任意命令或参数。
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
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

fn run_node_cli(app: &AppHandle, dir: &Path, args: &[String]) -> Result<RunResult, String> {
    let cli = cli_path(app)?;
    let mut child = Command::new("node")
        .arg(&cli)
        .args(args)
        .current_dir(dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "找不到 node：本应用不打包 Node，请先安装 Node.js 18+ 并确认 node 在 PATH 里"
                    .to_string()
            } else {
                format!("启动 node 失败：{e}")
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
                        error: Some("运行超时（5 分钟），已停止。确认嘉立创EDA桌面版在运行后重试".into()),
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
        .invoke_handler(tauri::generate_handler![
            pick_project_dir,
            project_status,
            read_report,
            run_action
        ])
        .run(tauri::generate_context!())
        .expect("error while running EPRJ3 Lens GUI");
}
