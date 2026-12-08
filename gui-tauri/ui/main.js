// EPRJ3 Lens Tauri GUI 前端：零构建，只调 Rust 侧白名单命令。
const invoke = window.__TAURI__.core.invoke;

const dirLabel = document.getElementById('dir-label');
const statusEl = document.getElementById('status');
const logCard = document.getElementById('log-card');
const logEl = document.getElementById('log');
const reportEl = document.getElementById('report');
const actionButtons = ['btn-init', 'btn-review', 'btn-snapshot']
  .map((id) => document.getElementById(id));

let projectDir = localStorage.getItem('eprj3-lens-dir') || null;
let initialized = false;

function setBusy(busy) {
  for (const button of actionButtons) button.disabled = busy || !projectDir;
  document.getElementById('btn-pick').disabled = busy;
}

function showLog(text, isError = false) {
  logCard.hidden = false;
  logEl.textContent = text;
  logEl.className = isError ? 'error' : '';
}

// webview 里 window.confirm 不可靠（部分平台不弹窗），用自带确认框。
function confirmDialog(text) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('confirm-backdrop');
    document.getElementById('confirm-text').textContent = text;
    backdrop.hidden = false;
    const done = (value) => {
      backdrop.hidden = true;
      document.getElementById('confirm-yes').onclick = null;
      document.getElementById('confirm-no').onclick = null;
      resolve(value);
    };
    document.getElementById('confirm-yes').onclick = () => done(true);
    document.getElementById('confirm-no').onclick = () => done(false);
  });
}

async function refreshStatus() {
  if (!projectDir) return;
  dirLabel.textContent = projectDir;
  try {
    const data = await invoke('project_status', { dir: projectDir });
    initialized = data.initialized;
    statusEl.textContent = data.initialized
      ? '工程：' + (data.projectName || data.projectUuid)
        + (data.baselineAtMs ? ' · 基线存于 ' + new Date(data.baselineAtMs).toLocaleString() : '')
      : '还没存基线：先在嘉立创EDA里打开工程，再点「① 首次：存基线」。';
    if (data.hasReport) await showReport();
  } catch (error) {
    showLog('出错：' + error, true);
  }
  setBusy(false);
}

async function showReport() {
  const html = await invoke('read_report', { dir: projectDir });
  if (html) {
    reportEl.srcdoc = html;
    reportEl.hidden = false;
  }
}

async function act(action, confirmText) {
  if (!projectDir) return;
  if (confirmText && !(await confirmDialog(confirmText))) return;
  setBusy(true);
  showLog('运行中…（要等桌面版导出和复核，稍等）');
  try {
    const data = await invoke('run_action', {
      dir: projectDir,
      action,
      force: action === 'init' && initialized,
    });
    if (data.ok) {
      showLog(data.output || (action === 'review' ? '评审完成，报告在下方。' : '完成。'));
      if (action === 'review') await showReport();
    } else {
      showLog('出错：' + data.error, true);
    }
  } catch (error) {
    showLog('出错：' + error, true);
  } finally {
    setBusy(false);
    refreshStatus();
  }
}

document.getElementById('btn-pick').addEventListener('click', async () => {
  const picked = await invoke('pick_project_dir');
  if (picked) {
    projectDir = picked;
    localStorage.setItem('eprj3-lens-dir', picked);
    reportEl.hidden = true;
    refreshStatus();
  }
});
document.getElementById('btn-init').addEventListener('click', () =>
  act('init', initialized ? '已有基线，重新存会覆盖它。继续？' : null));
document.getElementById('btn-review').addEventListener('click', () => act('review'));
document.getElementById('btn-snapshot').addEventListener('click', () =>
  act('snapshot', '把当前版存为新基线，覆盖旧基线。继续？'));

if (projectDir) refreshStatus();
