// EPRJ3 Lens Tauri GUI 前端：Material Design 3 组件，只调 Rust 侧白名单命令。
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
let busy = false;

function setBusy(value) {
  busy = value;
  document.getElementById('busy-progress').hidden = !busy;
  for (const button of actionButtons) button.disabled = busy || !projectDir;
  document.getElementById('btn-pick').disabled = busy;
  document.getElementById('btn-git-load').disabled = busy;
  document.getElementById('btn-git-diff').disabled = busy;
}

function showLog(text, isError = false) {
  logCard.hidden = false;
  logEl.textContent = text;
  logEl.className = isError ? 'error' : '';
}

// webview 里 window.confirm 不可靠（部分平台不弹窗），用 Material 对话框。
function confirmDialog(text) {
  return new Promise((resolve) => {
    const dialog = document.getElementById('confirm-dialog');
    document.getElementById('confirm-text').textContent = text;
    const done = (value) => {
      dialog.removeEventListener('close', onClose);
      document.getElementById('confirm-yes').onclick = null;
      document.getElementById('confirm-no').onclick = null;
      resolve(value);
    };
    const onClose = () => done(dialog.returnValue === 'yes');
    dialog.addEventListener('close', onClose);
    document.getElementById('confirm-yes').onclick = () => dialog.close('yes');
    document.getElementById('confirm-no').onclick = () => dialog.close('no');
    dialog.show();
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

// --- Git 仓库比对：拉取 commit 树，点两个点自动比对 ---
const gitAddressEl = document.getElementById('git-address');
const gitOldEl = document.getElementById('git-old');
const gitNewEl = document.getElementById('git-new');
const gitTreeEl = document.getElementById('git-tree');
const gitHintEl = document.getElementById('git-hint');
gitAddressEl.value = localStorage.getItem('eprj3-lens-git-address') || '';
gitOldEl.value = localStorage.getItem('eprj3-lens-git-old') || 'HEAD~1';
gitNewEl.value = localStorage.getItem('eprj3-lens-git-new') || 'HEAD';

// 已选中的 commit：[{ sha, index, lineEl, badgeEl }]，index 是树里自上而下
// 的 commit 序号（越小越新），比对时大 index 为旧、小 index 为新。
let selectedCommits = [];

function refreshSelection() {
  const sorted = [...selectedCommits].sort((a, b) => b.index - a.index);
  for (const item of selectedCommits) {
    item.lineEl.classList.add('selected');
    item.badgeEl.textContent = sorted.length === 2
      ? (item === sorted[0] ? '旧' : '新')
      : '已选';
    item.badgeEl.hidden = false;
  }
  gitHintEl.textContent = selectedCommits.length === 0
    ? '在 commit 树上点两个点即自动比对（自动按旧 → 新），点已选中的点取消。'
    : selectedCommits.length === 1
      ? '已选一个，再点一个 commit 就开始比对。'
      : '比对中…';
}

function toggleCommit(item) {
  if (busy) return;
  const existing = selectedCommits.findIndex((entry) => entry.sha === item.sha);
  if (existing >= 0) {
    const [removed] = selectedCommits.splice(existing, 1);
    removed.lineEl.classList.remove('selected');
    removed.badgeEl.hidden = true;
    refreshSelection();
    return;
  }
  selectedCommits.push(item);
  refreshSelection();
  if (selectedCommits.length === 2) {
    const [older, newer] = [...selectedCommits].sort((a, b) => b.index - a.index);
    diffGit(older.sha, newer.sha);
  }
}

function renderGitTree(rows) {
  gitTreeEl.replaceChildren();
  selectedCommits = [];
  let commitIndex = 0;
  for (const row of rows) {
    const lineEl = document.createElement('div');
    lineEl.className = 'git-line' + (row.commit ? ' commit' : '');
    const graphEl = document.createElement('span');
    graphEl.className = 'git-graph';
    graphEl.textContent = row.commit ? row.graph.replace(/\*(\s*)$/, '$1') : row.graph;
    lineEl.append(graphEl);
    if (row.commit) {
      const dotEl = document.createElement('span');
      dotEl.className = 'git-dot';
      dotEl.textContent = '●';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'git-badge';
      badgeEl.hidden = true;
      const subjectEl = document.createElement('span');
      subjectEl.className = 'git-subject';
      subjectEl.textContent = row.commit.subject;
      const metaEl = document.createElement('span');
      metaEl.className = 'git-meta';
      const date = row.commit.date.slice(0, 16).replace('T', ' ');
      metaEl.textContent = [row.commit.short, date, row.commit.author, row.commit.refs]
        .filter(Boolean).join(' · ');
      lineEl.append(dotEl, badgeEl, subjectEl, metaEl);
      const item = { sha: row.commit.sha, index: commitIndex, lineEl, badgeEl };
      commitIndex += 1;
      lineEl.addEventListener('click', () => toggleCommit(item));
    }
    gitTreeEl.append(lineEl);
  }
  gitTreeEl.hidden = rows.length === 0;
  refreshSelection();
}

async function loadGit() {
  const address = gitAddressEl.value.trim();
  if (!address) {
    showLog('出错：请先填 git 仓库地址', true);
    return;
  }
  localStorage.setItem('eprj3-lens-git-address', address);
  setBusy(true);
  showLog('拉取仓库中…（首次 clone 可能要等一会儿）');
  try {
    const data = await invoke('git_log', { address });
    if (data.ok) {
      renderGitTree(data.rows);
      showLog('拉取完成，点两个 commit 比对。');
    } else {
      showLog('出错：' + data.error, true);
    }
  } catch (error) {
    showLog('出错：' + error, true);
  } finally {
    setBusy(false);
  }
}

async function diffGit(oldRef, newRef) {
  const address = gitAddressEl.value.trim();
  if (!address) {
    showLog('出错：请先填 git 仓库地址', true);
    return;
  }
  localStorage.setItem('eprj3-lens-git-address', address);
  setBusy(true);
  showLog('比对中…');
  try {
    const data = await invoke('git_diff', { address, oldRef, newRef });
    if (data.ok) {
      showLog(data.output || '比对完成，报告在下方。');
      if (data.report) {
        reportEl.srcdoc = data.report;
        reportEl.hidden = false;
      }
    } else {
      showLog('出错：' + data.error, true);
    }
  } catch (error) {
    showLog('出错：' + error, true);
  } finally {
    setBusy(false);
    if (selectedCommits.length === 2) {
      gitHintEl.textContent = '比对完成。点已选中的点取消，或改选其他 commit。';
    }
  }
}

document.getElementById('btn-git-load').addEventListener('click', loadGit);
gitAddressEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') loadGit();
});
document.getElementById('btn-git-diff').addEventListener('click', () => {
  localStorage.setItem('eprj3-lens-git-old', gitOldEl.value.trim());
  localStorage.setItem('eprj3-lens-git-new', gitNewEl.value.trim());
  diffGit(gitOldEl.value.trim() || 'HEAD~1', gitNewEl.value.trim() || 'HEAD');
});

if (projectDir) refreshStatus();
