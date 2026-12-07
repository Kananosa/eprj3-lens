// 本地网页 GUI：一条命令起服务，浏览器点按钮操作 init/review/snapshot。
// 只绑 127.0.0.1，零第三方依赖；按钮复用现有 CLI 命令（子进程），
// review 报告用现有 HTML 高亮呈现。POST 带页面内随机 token，
// 防止其他网站借浏览器向本地服务发请求。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findConfig, STATE_DIR } from './config.js';

const CLI_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');
const REPORT_NAME = 'report.html';

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

// 默认运行器：子进程跑本包 CLI，捕获输出。测试可注入假运行器。
export function runCli(args, { cwd, timeoutMs = 5 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, output: '', error: error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0
        ? { ok: true, output: stdout.trim(), error: null }
        : { ok: false, output: stdout.trim(), error: (stderr || stdout).trim() || `命令退出码 ${code}` });
    });
  });
}

function pageHtml(token) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>EPRJ3 Lens</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, "Noto Sans CJK SC", sans-serif; margin: 0; padding: 20px; background: #f6f3ec; color: #26221c; }
  @media (prefers-color-scheme: dark) { body { background: #1c1a17; color: #e8e2d6; } .card { background: #26231f !important; border-color: #3d3830 !important; } }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .sub { font-size: 13px; opacity: .75; margin-bottom: 16px; }
  .card { background: #fffdf8; border: 1px solid #ddd5c4; border-radius: 12px; padding: 16px; margin-bottom: 16px; }
  #status { font-size: 15px; margin-bottom: 14px; }
  .buttons { display: flex; gap: 10px; flex-wrap: wrap; }
  button { font-size: 16px; padding: 12px 20px; border-radius: 10px; border: 1px solid #b8ab8f; background: transparent; color: inherit; cursor: pointer; }
  button.primary { background: #7a4a12; border-color: #7a4a12; color: #fff8ec; font-weight: 700; }
  button:disabled { opacity: .45; cursor: wait; }
  .hint { font-size: 13px; opacity: .7; margin-top: 12px; line-height: 1.6; }
  #log { white-space: pre-wrap; font-size: 14px; margin: 0; display: none; }
  #log.error { color: #c0392b; }
  iframe { width: 100%; height: 78vh; border: 1px solid #ddd5c4; border-radius: 12px; background: #fffdf8; display: none; }
</style>
</head>
<body>
<h1>EPRJ3 Lens</h1>
<div class="sub">嘉立创EDA工程语义 Diff 与 AI 评审助手 · 本地 GUI</div>
<div class="card">
  <div id="status">读取状态中…</div>
  <div class="buttons">
    <button id="btn-init">① 首次：存基线</button>
    <button id="btn-review" class="primary">② 评审当前版</button>
    <button id="btn-snapshot">更新基线</button>
  </div>
  <div class="hint">前置：嘉立创EDA桌面版已运行并登录、工程已打开（MCP 没开时程序会自动拉起）。<br>
  首次点「存基线」；之后每次改完工程点「评审当前版」；评审通过后点「更新基线」把当前版存为新基线。</div>
</div>
<div class="card" id="log-card" style="display:none"><p id="log"></p></div>
<iframe id="report" title="评审报告"></iframe>
<script>
  const token = ${JSON.stringify(token)};
  const statusEl = document.getElementById('status');
  const logEl = document.getElementById('log');
  const logCard = document.getElementById('log-card');
  const reportEl = document.getElementById('report');
  const buttons = [...document.querySelectorAll('button')];
  let initialized = false;

  async function refreshStatus() {
    const data = await (await fetch('/api/status')).json();
    initialized = data.initialized;
    statusEl.textContent = data.initialized
      ? '工程：' + (data.projectName || data.projectUuid) + (data.baselineAt ? ' · 基线存于 ' + new Date(data.baselineAt).toLocaleString() : '')
      : '还没存基线：先在嘉立创EDA里打开工程，再点「首次：存基线」。';
    if (data.hasReport) { reportEl.src = '/report'; reportEl.style.display = 'block'; }
  }

  async function act(action, confirmText) {
    if (confirmText && !confirm(confirmText)) return;
    buttons.forEach((b) => { b.disabled = true; });
    logCard.style.display = 'block';
    logEl.className = '';
    logEl.style.display = 'block';
    logEl.textContent = '运行中…（要等桌面版导出和复核，稍等）';
    try {
      const response = await fetch('/api/' + action, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lens-token': token },
        body: JSON.stringify(action === 'init' && initialized ? { force: true } : {}),
      });
      const data = await response.json();
      logEl.textContent = data.ok ? (data.output || '完成。') : ('出错：' + data.error);
      logEl.className = data.ok ? '' : 'error';
      if (data.ok && action === 'review') {
        reportEl.src = '/report?t=' + Date.now();
        reportEl.style.display = 'block';
      }
    } catch (error) {
      logEl.textContent = '出错：' + error.message;
      logEl.className = 'error';
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
      refreshStatus();
    }
  }

  document.getElementById('btn-init').addEventListener('click', () =>
    act('init', initialized ? '已有基线，重新存会覆盖它。继续？' : null));
  document.getElementById('btn-review').addEventListener('click', () => act('review'));
  document.getElementById('btn-snapshot').addEventListener('click', () =>
    act('snapshot', '把当前版存为新基线，覆盖旧基线。继续？'));
  refreshStatus();
</script>
</body>
</html>
`;
}

function sendJson(response, status, data) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

export function createGuiServer({ cwd = process.cwd(), runCommand = runCli } = {}) {
  const token = randomBytes(16).toString('hex');
  let busy = false;

  const reportPath = async () => {
    const found = await findConfig(cwd);
    return found ? path.join(found.dir, STATE_DIR, REPORT_NAME) : null;
  };

  const status = async () => {
    const found = await findConfig(cwd);
    if (!found) return { initialized: false, hasReport: false };
    let baselineAt = null;
    try {
      baselineAt = (await stat(path.resolve(found.dir, found.config.baseline))).mtime.toISOString();
    } catch { /* 基线文件不在时只报工程 */ }
    const report = await reportPath();
    return {
      initialized: true,
      projectName: found.config.projectName,
      projectUuid: found.config.projectUuid,
      baselineAt,
      hasReport: report ? await exists(report) : false,
    };
  };

  const actions = {
    init: async (body) => runCommand(['init', ...(body.force ? ['--force'] : [])], { cwd }),
    snapshot: async () => runCommand(['snapshot'], { cwd }),
    review: async () => {
      const report = await reportPath();
      if (!report) return { ok: false, output: '', error: '还没存基线，请先点「首次：存基线」。' };
      await mkdir(path.dirname(report), { recursive: true });
      const result = await runCommand(['review', '--format', 'html', '--out', report], { cwd });
      return result.ok ? { ...result, output: result.output || '评审完成，报告在下方。' } : result;
    },
  };

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const host = request.headers.host ?? '';
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
        sendJson(response, 403, { ok: false, error: '只接受本机访问' });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(pageHtml(token));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/status') {
        sendJson(response, 200, await status());
        return;
      }
      if (request.method === 'GET' && url.pathname === '/report') {
        const report = await reportPath();
        if (!report || !(await exists(report))) {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('还没有评审报告，先点「评审当前版」。');
          return;
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(await readFile(report));
        return;
      }
      const action = url.pathname.startsWith('/api/') ? url.pathname.slice(5) : null;
      if (request.method === 'POST' && actions[action]) {
        if (request.headers['x-lens-token'] !== token) {
          sendJson(response, 403, { ok: false, error: '缺少页面 token，请从 GUI 页面操作' });
          return;
        }
        if (busy) {
          sendJson(response, 409, { ok: false, error: '上一个操作还在运行，稍等' });
          return;
        }
        let body = {};
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > 16384) throw new Error('请求体过大');
          chunks.push(chunk);
        }
        if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        busy = true;
        try {
          const result = await actions[action](body);
          sendJson(response, result.ok ? 200 : 500, result);
        } finally {
          busy = false;
        }
        return;
      }
      sendJson(response, 404, { ok: false, error: '没有这个路径' });
    } catch (error) {
      sendJson(response, 500, { ok: false, error: error.message });
    }
  });
  return server;
}

function openBrowser(url) {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  try {
    spawn(command, args, { detached: true, stdio: 'ignore' }).unref();
  } catch { /* 打不开浏览器时用户手动点链接 */ }
}

// 起服务并（默认）打开浏览器；返回 { server, url }。port=0 时系统分配。
export async function startGui({ cwd = process.cwd(), port = 0, open = true, runCommand } = {}) {
  const server = createGuiServer({ cwd, runCommand });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  if (open) openBrowser(url);
  return { server, url };
}
