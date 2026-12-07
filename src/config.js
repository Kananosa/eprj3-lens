// 项目配置：init 时写入 .eprj3-lens.json，之后 review 无参数运行。
// 基线快照（导出工程 + 复核数据）存在配置同目录的 .eprj3-lens/ 下。
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const CONFIG_NAME = '.eprj3-lens.json';
export const STATE_DIR = '.eprj3-lens';

export function defaultConfig({ projectUuid, projectName = null, mcpUrl = 'http://127.0.0.1:3030/' }) {
  if (!projectUuid) throw new Error('配置缺少 projectUuid');
  return {
    schemaVersion: 1,
    projectUuid,
    projectName,
    mcpUrl,
    baseline: `${STATE_DIR}/baseline.epru`,
    baselineVerification: `${STATE_DIR}/baseline-verify.json`,
    baselineCommit: null,
    projectPath: null,
  };
}

export function parseConfig(text, source = CONFIG_NAME) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${source} 不是合法 JSON，请修正或删除后重新 init`);
  }
  if (!data || typeof data !== 'object' || !data.projectUuid) {
    throw new Error(`${source} 缺少 projectUuid，请修正或删除后重新 init`);
  }
  return {
    schemaVersion: 1,
    projectName: null,
    mcpUrl: 'http://127.0.0.1:3030/',
    baseline: `${STATE_DIR}/baseline.epru`,
    baselineVerification: `${STATE_DIR}/baseline-verify.json`,
    baselineCommit: null,
    projectPath: null,
    ...data,
  };
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

// 从 startDir 向上找配置文件，返回 { config, configPath, dir } 或 null。
export async function findConfig(startDir = process.cwd()) {
  let dir = path.resolve(startDir);
  for (;;) {
    const configPath = path.join(dir, CONFIG_NAME);
    if (await exists(configPath)) {
      const config = parseConfig(await readFile(configPath, 'utf8'), configPath);
      return { config, configPath, dir };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export async function saveConfig(dir, config) {
  const configPath = path.join(dir, CONFIG_NAME);
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return configPath;
}

// 把基线快照写到配置指定位置（路径相对配置目录）。
export async function saveBaseline(dir, config, { epruContent, side, checkedAt = new Date().toISOString() }) {
  const baselinePath = path.resolve(dir, config.baseline);
  const verifyPath = path.resolve(dir, config.baselineVerification);
  await mkdir(path.dirname(baselinePath), { recursive: true });
  await mkdir(path.dirname(verifyPath), { recursive: true });
  await writeFile(baselinePath, epruContent);
  await writeFile(verifyPath, `${JSON.stringify({ schemaVersion: 1, checkedAt, side }, null, 2)}\n`, 'utf8');
  return { baselinePath, verifyPath };
}

export async function loadBaselineVerification(dir, config) {
  const verifyPath = path.resolve(dir, config.baselineVerification);
  let data;
  try {
    data = JSON.parse(await readFile(verifyPath, 'utf8'));
  } catch {
    throw new Error(`基线复核数据不存在或损坏：${verifyPath}，请重新 init`);
  }
  if (!data.side) throw new Error(`基线复核数据缺少 side：${verifyPath}，请重新 init`);
  return data;
}
