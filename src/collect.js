// 一键复核采集：通过嘉立创EDA桌面版的 MCP server（lceda-pro --mcp http）
// 在真实工程上运行 DRC、导出网表与 BOM，并可导出两版工程文件，
// 生成 --verify 用的复核 JSON。前置条件：桌面版已运行并登录，
// MCP server 可达（本机默认 http://127.0.0.1:3030/）。拿不到数据时明确
// 报错，不编造复核结论。
import { spawn } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { parseBomCsv } from './verify.js';

// 在编辑器 command space 运行的采集脚本。args: { projectUuid }
// 打开工程 → 找第一块板的原理图页与 PCB → 原理图 DRC/网表/BOM → PCB DRC。
// BOM 导出要求原理图页处于打开状态（2026-12-07 真实验证：未打开返回 undefined）。
export const COLLECT_SIDE_CODE = `
const { projectUuid } = __CLI__.args;
await eda.dmt_Project.openProject(projectUuid);
await new Promise((r) => setTimeout(r, 1500));
const info = await eda.dmt_Project.getCurrentProjectInfo();
if (!info || info.uuid !== projectUuid) {
  throw new Error('打开工程后回读 uuid 不一致: ' + (info && info.uuid));
}
const boards = (info.data || []).filter((item) => item.itemType === 'Board');
const board = boards[0];
if (!board || !board.schematic || !board.schematic.page || !board.schematic.page[0]) {
  throw new Error('工程里找不到原理图页');
}
const pageUuid = board.schematic.page[0].uuid;
await eda.dmt_EditorControl.openDocument(pageUuid);
await new Promise((r) => setTimeout(r, 1000));
const schRaw = await eda.sch_Drc.check(true, false, true);
const schRules = {};
let schErrors = 0, schWarnings = 0;
for (const entry of schRaw || []) {
  if (entry.type === 'error') schErrors += 1; else schWarnings += 1;
  if (entry.rule) schRules[entry.rule] = (schRules[entry.rule] || 0) + 1;
}
const netlistText = await eda.sch_Netlist.getNetlist('JLCEDA');
if (!netlistText) throw new Error('网表导出为空（原理图页未就绪？）');
const netlist = JSON.parse(netlistText);
const nets = {};
let componentCount = 0;
for (const comp of Object.values(netlist.components || {})) {
  componentCount += 1;
  const designator = comp.props && comp.props.Designator;
  for (const pin of Object.values(comp.pinInfoMap || {})) {
    if (!pin.net || !designator) continue;
    const endpoint = designator + '.' + pin.number;
    (nets[pin.net] = nets[pin.net] || []).push(endpoint);
  }
}
const bomFile = await eda.sch_ManufactureData.getBomFile('eprj3-lens-bom', 'csv');
if (!bomFile) throw new Error('BOM 导出返回 undefined（原理图页未打开？）');
const bomCsv = await bomFile.text();
let pcbDrc = { errors: 0, warnings: 0, groups: {} };
if (board.pcb && board.pcb.uuid) {
  await eda.dmt_EditorControl.openDocument(board.pcb.uuid);
  await new Promise((r) => setTimeout(r, 1000));
  const pcbRaw = await eda.pcb_Drc.check(true, false, true);
  const countLeaves = (node) => {
    if (!node || typeof node !== 'object') return 0;
    if (Array.isArray(node.list)) return node.list.reduce((sum, child) => sum + countLeaves(child), 0);
    return 1;
  };
  for (const group of pcbRaw || []) {
    const count = countLeaves(group);
    if (count > 0) pcbDrc.groups[group.name || 'unknown'] = count;
    pcbDrc.errors += count;
  }
}
return {
  project: info.friendlyName || info.name || null,
  projectUuid: info.uuid,
  schDrc: { errors: schErrors, warnings: schWarnings, rules: schRules },
  pcbDrc,
  netlist: { components: componentCount, nets },
  bomCsv,
};
`;

// 导出工程文件（.epro2）并分块回传 base64，避免单次 invoke 返回过大。
export const EXPORT_BEGIN_CODE = `
const { projectUuid } = __CLI__.args;
await eda.dmt_Project.openProject(projectUuid);
await new Promise((r) => setTimeout(r, 1500));
const info = await eda.dmt_Project.getCurrentProjectInfo();
if (!info || info.uuid !== projectUuid) throw new Error('打开工程后回读 uuid 不一致');
const file = await eda.sys_FileManager.getProjectFile();
if (!file) throw new Error('getProjectFile 返回 undefined');
const bytes = new Uint8Array(await file.arrayBuffer());
let binary = '';
for (let i = 0; i < bytes.length; i += 32768) {
  binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
}
globalThis.__lensExport = btoa(binary);
return { fileName: file.name, size: bytes.length, base64Length: globalThis.__lensExport.length };
`;

export const EXPORT_CHUNK_CODE = `
const { offset, length } = __CLI__.args;
const data = globalThis.__lensExport;
if (typeof data !== 'string') throw new Error('导出缓存不存在，请先运行导出第一步');
return { offset, chunk: data.slice(offset, offset + length), total: data.length };
`;

// 最小 zip 读取：只取 .epru 条目（stored / deflate 两种压缩方式）。
export function extractEpruFromEpro2(buffer) {
  const eocdSignature = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 22 - 65536; i -= 1) {
    if (buffer.readUInt32LE(i) === eocdSignature) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('导出的工程文件不是有效的 zip（.epro2）');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let entry = 0; entry < count; entry += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (name.toLowerCase().endsWith('.epru')) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
      const content = method === 0 ? Buffer.from(compressed)
        : method === 8 ? inflateRawSync(compressed)
          : (() => { throw new Error(`zip 条目压缩方式 ${method} 不支持`); })();
      return { name, content };
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error('导出的工程文件里没有 .epru 条目');
}

// MCP 自动拉起：连接失败时 spawn 本机 lceda-pro（国际版 easyeda-pro
// fallback），detached 不随 CLI 退出而死，轮询等可达。已有 MCP 在跑
// 时探活成功、不会重复拉起。桌面版未开/未登录不在此列，后续会话
// 检查仍如实报错。--no-autostart 可关。
const MCP_COMMANDS = ['lceda-pro', 'easyeda-pro'];

async function probeMcp(mcpUrl, fetchImpl) {
  try {
    await fetchImpl(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 0, method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'eprj3-lens', version: '0.1' } },
      }),
    });
    return true; // 有 HTTP 响应即 MCP 在跑（状态码不论）
  } catch {
    return false;
  }
}

function spawnDetached(spawnImpl, command, args) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(command, args, { detached: true, stdio: 'ignore' });
    } catch (error) {
      resolve(error);
      return;
    }
    child.once('error', (error) => resolve(error));
    child.once('spawn', () => { child.unref(); resolve(null); });
  });
}

export async function ensureMcpReachable({
  mcpUrl = 'http://127.0.0.1:3030/',
  autostart = true,
  fetchImpl = fetch,
  spawnImpl = spawn,
  commands = MCP_COMMANDS,
  timeoutMs = 15000,
  pollMs = 500,
} = {}) {
  if (await probeMcp(mcpUrl, fetchImpl)) return { autostarted: false };
  const url = new URL(mcpUrl);
  const port = url.port ? Number(url.port) : 3030;
  const manual = `lceda-pro --mcp http --port ${port}`;
  if (!autostart) {
    throw new Error(`连不上嘉立创EDA桌面版 MCP（${mcpUrl}）：请确认桌面版已运行并登录，且已启动 ${manual}`);
  }
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error(`连不上嘉立创EDA桌面版 MCP（${mcpUrl}）：非本机地址无法自动拉起，请在桌面版所在机器启动 ${manual}`);
  }
  let lastError = null;
  let started = null;
  for (const command of commands) {
    lastError = await spawnDetached(spawnImpl, command, ['--mcp', 'http', '--port', String(port)]);
    if (!lastError) { started = command; break; }
    if (lastError.code !== 'ENOENT') break;
  }
  if (!started) {
    throw new Error(`自动拉起 MCP 失败（${commands.join('/')} 不可用：${lastError?.message ?? '未知错误'}），请手动启动 ${manual}，并确认桌面版已运行并登录`);
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    if (await probeMcp(mcpUrl, fetchImpl)) return { autostarted: true, command: started };
  }
  throw new Error(`已拉起 ${started} --mcp http --port ${port}，但 ${Math.round(timeoutMs / 1000)} 秒内 MCP 仍不可达（${mcpUrl}），请确认桌面版已运行并登录，或手动启动 ${manual}`);
}

// MCP streamable HTTP 最小客户端（与桌面版 lceda-pro --mcp http 对话）。
export function createMcpClient(mcpUrl, fetchImpl = fetch) {
  let sessionId = null;
  let nextId = 1;

  async function post(payload) {
    let response;
    try {
      response = await fetchImpl(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      },
        body: JSON.stringify(payload),
      });
    } catch {
      throw new Error(`连不上嘉立创EDA桌面版 MCP（${mcpUrl}）：请确认桌面版已运行并登录，且已启动 lceda-pro --mcp http --port 3030`);
    }
    sessionId = response.headers.get('mcp-session-id') ?? sessionId;
    const text = await response.text();
    if (!response.ok) throw new Error(`MCP 请求失败 HTTP ${response.status}：${text.slice(0, 300)}`);
    if (!text.trim()) return null;
    const raw = text.trimStart().startsWith('event:') || text.trimStart().startsWith('data:')
      ? text.split(/\r?\n/).filter((line) => line.startsWith('data:')).at(-1)?.slice(5).trim() ?? '{}'
      : text;
    const parsed = JSON.parse(raw);
    if (parsed.error) throw new Error(`MCP 错误：${JSON.stringify(parsed.error).slice(0, 300)}`);
    return parsed.result ?? null;
  }

  async function rpc(method, params) {
    const result = await post({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) });
    return result;
  }

  return {
    async initialize() {
      await rpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'eprj3-lens', version: '0.1' },
      });
      // 无状态 MCP 服务器可能拒绝该通知（实测 lceda-pro 返回 -32601），通知失败不影响后续调用。
      try { await post({ jsonrpc: '2.0', method: 'notifications/initialized' }); } catch { /* best effort */ }
    },
    async callCli(path, input) {
      const result = await rpc('tools/call', {
        name: 'lceda-pro.call',
        arguments: { path, input },
      });
      const text = result?.content?.[0]?.text;
      if (!text) throw new Error(`MCP ${path} 无返回内容`);
      const envelope = JSON.parse(text);
      if (!envelope.ok) {
        throw new Error(`EDA CLI ${path} 失败：${envelope.error?.message ?? text.slice(0, 300)}`);
      }
      return envelope.data;
    },
  };
}

async function findSession(client, session) {
  if (session) return session;
  const sessions = await client.callCli('session.list', {});
  const alive = (sessions ?? []).filter((item) => item.status === 'alive');
  const user = alive.find((item) => item.origin === 'user') ?? alive[0];
  if (!user) throw new Error('EDA 桌面版没有可用会话：请先打开桌面版并登录');
  return user.sessionId;
}

async function invoke(client, session, code, args) {
  return client.callCli('invoke', { session, code, args, timeout: 120000 });
}

export async function collectSide(client, session, projectUuid) {
  const raw = await invoke(client, session, COLLECT_SIDE_CODE, { projectUuid });
  const { bomCsv, ...side } = raw;
  return { ...side, bom: { lines: parseBomCsv(bomCsv) } };
}

export async function exportProject(client, session, projectUuid) {
  const begin = await invoke(client, session, EXPORT_BEGIN_CODE, { projectUuid });
  const chunkLength = 262144;
  let base64 = '';
  for (let offset = 0; offset < begin.base64Length; offset += chunkLength) {
    const part = await invoke(client, session, EXPORT_CHUNK_CODE, { offset, length: chunkLength });
    if (!part.chunk) throw new Error('导出工程文件分块回传中断');
    base64 += part.chunk;
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length !== begin.size) {
    throw new Error(`导出工程文件大小不一致：期望 ${begin.size}，实际 ${buffer.length}`);
  }
  return { fileName: begin.fileName, buffer };
}

// 一键采集两版复核数据，返回可直接喂给 --verify / applyVerification 的对象。
export async function collectVerification({ mcpUrl = 'http://127.0.0.1:3030/', session = null, oldUuid, newUuid, fetchImpl, autostart, spawnImpl } = {}) {
  if (!oldUuid || !newUuid) throw new Error('一键复核需要 --old-uuid 与 --new-uuid');
  await ensureMcpReachable({ mcpUrl, autostart, fetchImpl, spawnImpl });
  const client = createMcpClient(mcpUrl, fetchImpl);
  await client.initialize();
  const sessionId = await findSession(client, session);
  const oldSide = await collectSide(client, sessionId, oldUuid);
  const newSide = await collectSide(client, sessionId, newUuid);
  // 采集结束切回旧工程，避免编辑器停在新工程上误改
  await invoke(client, sessionId, 'await eda.dmt_Project.openProject(__CLI__.args.projectUuid); return true;', { projectUuid: oldUuid });
  return {
    schemaVersion: 1,
    source: '嘉立创EDA桌面版 CLI（MCP 一键采集）',
    checkedAt: new Date().toISOString(),
    old: oldSide,
    new: newSide,
  };
}

export async function collectWithExports({ mcpUrl = 'http://127.0.0.1:3030/', session = null, oldUuid, newUuid, fetchImpl, autostart, spawnImpl } = {}) {
  if (!oldUuid || !newUuid) throw new Error('一键复核需要 --old-uuid 与 --new-uuid');
  await ensureMcpReachable({ mcpUrl, autostart, fetchImpl, spawnImpl });
  const client = createMcpClient(mcpUrl, fetchImpl);
  await client.initialize();
  const sessionId = await findSession(client, session);
  const oldExport = await exportProject(client, sessionId, oldUuid);
  const oldSide = await collectSide(client, sessionId, oldUuid);
  const newExport = await exportProject(client, sessionId, newUuid);
  const newSide = await collectSide(client, sessionId, newUuid);
  await invoke(client, sessionId, 'await eda.dmt_Project.openProject(__CLI__.args.projectUuid); return true;', { projectUuid: oldUuid });
  return {
    verification: {
      schemaVersion: 1,
      source: '嘉立创EDA桌面版 CLI（MCP 一键采集）',
      checkedAt: new Date().toISOString(),
      old: oldSide,
      new: newSide,
    },
    oldExport,
    newExport,
  };
}

// 当前打开的工程（init 自动发现用）。getCurrentProjectInfo 是已验证 API；
// 没有打开工程时明确报错，不猜。
export const CURRENT_PROJECT_CODE = `
const info = await eda.dmt_Project.getCurrentProjectInfo();
if (!info || !info.uuid) throw new Error('桌面版当前没有打开的工程，请先打开工程或用 --uuid 指定');
return { projectUuid: info.uuid, projectName: info.friendlyName || info.name || null };
`;

export async function discoverCurrentProject({ mcpUrl = 'http://127.0.0.1:3030/', session = null, fetchImpl, autostart, spawnImpl } = {}) {
  await ensureMcpReachable({ mcpUrl, autostart, fetchImpl, spawnImpl });
  const client = createMcpClient(mcpUrl, fetchImpl);
  await client.initialize();
  const sessionId = await findSession(client, session);
  return invoke(client, sessionId, CURRENT_PROJECT_CODE, {});
}

// 单工程采集：导出工程文件 + DRC/网表/BOM（init 建基线、review 采当前版用）。
export async function collectSingle({ mcpUrl = 'http://127.0.0.1:3030/', session = null, projectUuid, fetchImpl, autostart, spawnImpl } = {}) {
  if (!projectUuid) throw new Error('采集需要 projectUuid');
  await ensureMcpReachable({ mcpUrl, autostart, fetchImpl, spawnImpl });
  const client = createMcpClient(mcpUrl, fetchImpl);
  await client.initialize();
  const sessionId = await findSession(client, session);
  const exported = await exportProject(client, sessionId, projectUuid);
  const side = await collectSide(client, sessionId, projectUuid);
  return { side, export: exported };
}
