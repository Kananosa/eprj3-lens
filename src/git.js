// Git 联动：工程文件已进 git 时，直接从两个 ref 取工程内容做语义 Diff，
// 不用手动导出。目录型工程（.eprj3 索引 + sch/pcb 子目录）整棵树取出；
// 单文件工程（.epru/.epro2）取该文件。特殊 ref WORKTREE 指工作区现状。
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const WORKTREE = 'WORKTREE';

async function git(cwd, args, { buffer = false } = {}) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      encoding: buffer ? 'buffer' : 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('未找到 git 命令，Git 联动需要本机安装 git');
    const stderr = error.stderr ? String(error.stderr).trim() : '';
    const wrapped = new Error(stderr || `git ${args[0]} 失败`);
    wrapped.gitStderr = stderr;
    throw wrapped;
  }
}

export async function repoRoot(cwd = process.cwd()) {
  try {
    return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    throw new Error(`当前目录不在 git 仓库里：${cwd}`);
  }
}

export async function tryRepoRoot(cwd = process.cwd()) {
  try {
    return await repoRoot(cwd);
  } catch {
    return null;
  }
}

// ref 存在则返回 commit sha，否则 null。WORKTREE 视为存在。
export async function resolveRef(root, ref) {
  if (ref === WORKTREE) return WORKTREE;
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
  } catch {
    return null;
  }
}

export async function headCommit(root) {
  return resolveRef(root, 'HEAD');
}

async function listTree(root, ref) {
  const out = await git(root, ['ls-tree', '-r', '--name-only', '-z', ref]);
  return out.split('\0').filter(Boolean);
}

// 从文件清单里找工程候选：.eprj3 索引所在目录、.epru/.epro2 单文件。
export function projectCandidates(files) {
  const candidates = new Set();
  for (const file of files) {
    if (file.endsWith('.eprj3')) candidates.add(path.posix.dirname(file));
    else if (file.endsWith('.epru') || file.endsWith('.epro2')) candidates.add(file);
  }
  return [...candidates].sort();
}

async function discoverProject(root, ref) {
  const files = ref === WORKTREE
    ? (await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean)
    : await listTree(root, ref);
  const candidates = projectCandidates(files);
  if (candidates.length === 0) {
    throw new Error(`git ${ref} 里没有找到工程（.eprj3 目录/.epru/.epro2），请用 --project 指定仓库内路径`);
  }
  if (candidates.length > 1) {
    throw new Error(`git ${ref} 里有多个工程候选：${candidates.join('、')}，请用 --project 指定一个`);
  }
  return candidates[0];
}

// 把 ref 上的工程（projectPath 为仓库相对路径，'.' 指仓库根）取出到临时目录，
// 返回 { path, cleanup }。WORKTREE 直接指向工作区文件，不复制。
export async function extractProjectAtRef(root, ref, projectPath) {
  const rel = projectPath === '.' ? '' : projectPath.replace(/\/+$/, '');
  if (ref === WORKTREE) {
    const abs = rel ? path.join(root, rel) : root;
    return { path: abs, cleanup: async () => {} };
  }
  const sha = await resolveRef(root, ref);
  if (!sha) throw new Error(`git ref 不存在：${ref}`);
  const files = (await listTree(root, sha)).filter(
    (file) => !rel || file === rel || file.startsWith(`${rel}/`),
  );
  if (files.length === 0) {
    throw new Error(`git ${ref} 里没有路径：${projectPath}（不在仓库或该版本尚不存在）`);
  }
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-git-'));
  try {
    for (const file of files) {
      const content = await git(root, ['show', `${sha}:${file}`], { buffer: true });
      const dest = path.join(temp, file);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, content);
    }
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
  return {
    path: rel ? path.join(temp, rel) : temp,
    cleanup: () => rm(temp, { recursive: true, force: true }),
  };
}

// 解析 diff 的两个参数为 git 形态：
//   diff HEAD~1 HEAD [--project <仓库内路径>]
//   diff HEAD~1:<路径> HEAD:<路径>
// 返回 { oldPath, newPath, cleanup }；参数不是 git 形态时返回 null（走普通路径 Diff）。
export async function resolveGitDiffArgs(argA, argB, { cwd = process.cwd(), project = null } = {}) {
  const splitSpec = (arg) => {
    const index = arg.indexOf(':');
    if (index <= 0) return { ref: arg, path: null };
    return { ref: arg.slice(0, index), path: arg.slice(index + 1) || null };
  };
  const a = splitSpec(argA);
  const b = splitSpec(argB);
  const root = await tryRepoRoot(cwd);
  if (!root) {
    if (project || a.path || b.path) {
      throw new Error(`当前目录不在 git 仓库里：${cwd}，无法按 ref 取工程`);
    }
    return null;
  }
  const [shaA, shaB] = await Promise.all([resolveRef(root, a.ref), resolveRef(root, b.ref)]);
  if (!shaA || !shaB) {
    if (project || a.path || b.path) {
      throw new Error(`git ref 不存在：${!shaA ? a.ref : b.ref}`);
    }
    return null;
  }
  const projectPath = project ?? a.path ?? b.path ?? await discoverProject(root, b.ref === WORKTREE ? a.ref : b.ref);
  const oldSide = await extractProjectAtRef(root, a.ref, a.path ?? projectPath);
  let newSide;
  try {
    newSide = await extractProjectAtRef(root, b.ref, b.path ?? projectPath);
  } catch (error) {
    await oldSide.cleanup();
    throw error;
  }
  return {
    oldPath: oldSide.path,
    newPath: newSide.path,
    cleanup: async () => { await oldSide.cleanup(); await newSide.cleanup(); },
  };
}

// review --git：比基线 commit（配置记录的 baselineCommit，缺省 HEAD）与工作区工程。
// 不经桌面版/MCP，复核状态为未运行，报告如实标注。
export async function resolveGitReview({ cwd = process.cwd(), project = null, baselineCommit = null } = {}) {
  const root = await repoRoot(cwd);
  const baseRef = baselineCommit ?? 'HEAD';
  if (!await resolveRef(root, baseRef)) {
    throw new Error(baselineCommit
      ? `配置记录的基线 commit 不存在：${baselineCommit}，请重新 init 或删除该字段`
      : 'git 仓库还没有任何 commit，无法与 HEAD 比对；先提交一版工程');
  }
  const projectPath = project ?? await discoverProject(root, baseRef);
  const oldSide = await extractProjectAtRef(root, baseRef, projectPath);
  return {
    oldPath: oldSide.path,
    newPath: projectPath === '.' ? root : path.join(root, projectPath),
    baseRef,
    projectPath,
    cleanup: oldSide.cleanup,
  };
}
