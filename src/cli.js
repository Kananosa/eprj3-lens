#!/usr/bin/env node
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { diffProjects, inspectProject, ProjectParseError } from './index.js';
import { renderMarkdown, renderParseErrors } from './report.js';
import { renderHtml } from './html.js';
import { collectVerification, collectWithExports, collectSingle, discoverCurrentProject, extractEpruFromEpro2 } from './collect.js';
import { CONFIG_NAME, defaultConfig, findConfig, loadBaselineVerification, saveBaseline, saveConfig } from './config.js';
import { headCommit, resolveGitDiffArgs, resolveGitReview, tryRepoRoot } from './git.js';
import { startGui } from './gui.js';

const HELP = `EPRJ3 Lens — 嘉立创EDA工程语义 Diff 与 AI 评审助手

日常用法（在工程目录里）：
  eprj3-lens init     首次：记住当前工程并存一份基线快照
  eprj3-lens review   之后：自动导出当前工程，与基线比对并复核出报告
  eprj3-lens review --update-baseline
                      评审后把当前版存为新基线
  eprj3-lens snapshot 只更新基线，不评审
  eprj3-lens gui      本地网页 GUI：浏览器点按钮 init/review/snapshot

前置：嘉立创EDA桌面版已运行并登录、工程已打开，
MCP 没开时程序会自动拉起（--no-autostart 可关）。

显式用法（不依赖配置）：
  eprj3-lens diff <旧工程> <新工程> [--verify <复核JSON>]
  eprj3-lens diff HEAD~1 HEAD
                      工程已进 git 时直接比两个 commit（--project 指定仓库内路径）
  eprj3-lens review --git
                      比基线 commit（缺省 HEAD）与工作区工程，不经桌面版
  eprj3-lens inspect <工程>
  eprj3-lens review --old-uuid <uuid> --new-uuid <uuid> --export-dir <目录>

选项：
  --uuid <uuid>            init：指定工程 uuid（默认自动发现当前打开的工程）
  --force                  init：覆盖已有配置与基线
  --update-baseline        review：评审后更新基线
  --format markdown|json|html
                           输出格式，默认 markdown；html 为单文件高亮报告（左清单右板图）
  --out <文件>             写入文件而不是标准输出
  --fail-on high|medium|low|none
                           达到指定风险等级时退出码 1，默认 none
  --mcp-url <url>          桌面版 MCP 地址，默认 http://127.0.0.1:3030/
  --no-autostart           MCP 连不上时不自动拉起 lceda-pro
  --port <端口>            gui：本地服务端口，默认系统分配
  --no-open                gui：不自动打开浏览器
  -h, --help               显示帮助
`;

function parseArgs(argv) {
  const positional = [];
  const options = {
    format: 'markdown', out: null, failOn: 'none', verify: null,
    oldUuid: null, newUuid: null, mcpUrl: null,
    session: null, exportDir: null, verifyOut: null, uuid: null, force: false, updateBaseline: false,
    project: null, git: false, autostart: true, port: 0, open: true,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--format') options.format = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--fail-on') options.failOn = argv[++index];
    else if (arg === '--verify') options.verify = argv[++index];
    else if (arg === '--old-uuid') options.oldUuid = argv[++index];
    else if (arg === '--new-uuid') options.newUuid = argv[++index];
    else if (arg === '--mcp-url') options.mcpUrl = argv[++index];
    else if (arg === '--session') options.session = argv[++index];
    else if (arg === '--export-dir') options.exportDir = argv[++index];
    else if (arg === '--verify-out') options.verifyOut = argv[++index];
    else if (arg === '--uuid') options.uuid = argv[++index];
    else if (arg === '--force') options.force = true;
    else if (arg === '--update-baseline') options.updateBaseline = true;
    else if (arg === '--project') options.project = argv[++index];
    else if (arg === '--git') options.git = true;
    else if (arg === '--no-autostart') options.autostart = false;
    else if (arg === '--port') options.port = Number(argv[++index]);
    else if (arg === '--no-open') options.open = false;
    else if (arg === '-h' || arg === '--help') options.help = true;
    else positional.push(arg);
  }
  return { positional, options };
}

async function emit(text, out) {
  if (out) await writeFile(out, text, 'utf8');
  else process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

async function main() {
  const { positional, options } = parseArgs(process.argv.slice(2));
  const [command, ...args] = positional;
  if (options.help || !command) {
    process.stdout.write(HELP);
    return;
  }
  if (!['markdown', 'json', 'html'].includes(options.format)) {
    throw new Error(`不支持的输出格式：${options.format}`);
  }
  if (!['high', 'medium', 'low', 'none'].includes(options.failOn)) {
    throw new Error(`不支持的 --fail-on 值：${options.failOn}`);
  }

  if (command === 'gui') {
    if (args.length !== 0) throw new Error('gui 不接受工程路径，在工程目录里运行即可');
    if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
      throw new Error(`--port 不合法：${options.port}`);
    }
    const { url } = await startGui({ port: options.port, open: options.open });
    process.stdout.write(`EPRJ3 Lens GUI 已启动：${url}\n在浏览器里点按钮操作；Ctrl+C 停止。\n`);
    return;
  }

  if (command === 'inspect') {
    if (args.length !== 1) throw new Error('inspect 需要一个工程路径');
    const result = await inspectProject(args[0]);
    await emit(JSON.stringify(result, null, 2), options.out);
    return;
  }

  const emitResult = async (result) => {
    const text = options.format === 'json'
      ? JSON.stringify(result, null, 2)
      : options.format === 'html'
        ? renderHtml(result)
        : renderMarkdown(result);
    await emit(text, options.out);
    const order = { none: Infinity, high: 3, medium: 2, low: 1 };
    const maxSeverity = Math.max(0, ...result.items.map((item) => ({ high: 3, medium: 2, low: 1 })[item.severity]));
    if (maxSeverity >= order[options.failOn]) process.exitCode = 1;
  };

  if (command === 'diff') {
    if (args.length !== 2) throw new Error('diff 需要旧工程和新工程两个路径，或两个 git ref');
    let verification = null;
    if (options.verify) {
      verification = JSON.parse(await readFile(options.verify, 'utf8'));
    }
    const exists = async (file) => { try { await access(file); return true; } catch { return false; } };
    const bothPaths = await exists(args[0]) && await exists(args[1]);
    const gitDiff = bothPaths && !options.project
      ? null
      : await resolveGitDiffArgs(args[0], args[1], { project: options.project });
    if (gitDiff) {
      try {
        await emitResult(await diffProjects(gitDiff.oldPath, gitDiff.newPath, { verification }));
      } finally {
        await gitDiff.cleanup();
      }
    } else {
      await emitResult(await diffProjects(args[0], args[1], { verification }));
    }
    return;
  }

  const requireConfig = async () => {
    const found = await findConfig();
    if (!found) throw new Error(`当前目录及上级没有 ${CONFIG_NAME}，请先在工程目录运行 eprj3-lens init`);
    return found;
  };

  const recordBaselineCommit = async (dir, config) => {
    const root = await tryRepoRoot(dir);
    if (!root) return;
    const commit = await headCommit(root);
    if (commit) {
      config.baselineCommit = commit;
      await saveConfig(dir, config);
    }
  };

  const takeSnapshot = async (dir, config) => {
    const { side, export: exported } = await collectSingle({
      mcpUrl: options.mcpUrl ?? config.mcpUrl,
      session: options.session,
      projectUuid: config.projectUuid,
      autostart: options.autostart,
    });
    const epru = extractEpruFromEpro2(exported.buffer);
    await saveBaseline(dir, config, { epruContent: epru.content, side });
    return side;
  };

  if (command === 'init') {
    const existing = await findConfig();
    if (existing && existing.dir === process.cwd() && !options.force) {
      throw new Error(`已有 ${existing.configPath}，覆盖请加 --force`);
    }
    let { uuid: projectUuid } = options;
    let projectName = null;
    if (!projectUuid) {
      const discovered = await discoverCurrentProject({
        mcpUrl: options.mcpUrl ?? 'http://127.0.0.1:3030/',
        session: options.session,
        autostart: options.autostart,
      });
      projectUuid = discovered.projectUuid;
      projectName = discovered.projectName;
    }
    const config = defaultConfig({
      projectUuid,
      projectName,
      mcpUrl: options.mcpUrl ?? 'http://127.0.0.1:3030/',
    });
    const side = await takeSnapshot(process.cwd(), config);
    const configPath = await saveConfig(process.cwd(), config);
    await recordBaselineCommit(process.cwd(), config);
    process.stdout.write(`已记住工程「${side.project ?? projectName ?? projectUuid}」，基线快照已存。\n配置：${configPath}\n之后改完工程运行 eprj3-lens review 即可。\n`);
    return;
  }

  if (command === 'snapshot') {
    const { config, dir } = await requireConfig();
    const side = await takeSnapshot(dir, config);
    await recordBaselineCommit(dir, config);
    process.stdout.write(`基线已更新为当前版「${side.project ?? config.projectUuid}」。\n`);
    return;
  }

  if (command === 'review' && options.git) {
    if (args.length !== 0) throw new Error('review --git 不接受工程路径；工程位置用 --project 指定');
    const found = await findConfig();
    const gitReview = await resolveGitReview({
      project: options.project ?? found?.config.projectPath ?? null,
      baselineCommit: found?.config.baselineCommit ?? null,
    });
    try {
      await emitResult(await diffProjects(gitReview.oldPath, gitReview.newPath));
    } finally {
      await gitReview.cleanup();
    }
    return;
  }

  if (command === 'review' && !options.oldUuid && !options.newUuid) {
    if (args.length !== 0) throw new Error('review 无参数时不接受工程路径；显式比对请用 diff 或 review --old-uuid/--new-uuid');
    const { config, dir } = await requireConfig();
    const baseline = await loadBaselineVerification(dir, config);
    const { side, export: exported } = await collectSingle({
      mcpUrl: options.mcpUrl ?? config.mcpUrl,
      session: options.session,
      projectUuid: config.projectUuid,
      autostart: options.autostart,
    });
    const epru = extractEpruFromEpro2(exported.buffer);
    const currentPath = path.resolve(dir, '.eprj3-lens', 'current.epru');
    await mkdir(path.dirname(currentPath), { recursive: true });
    await writeFile(currentPath, epru.content);
    const verification = {
      schemaVersion: 1,
      source: '嘉立创EDA桌面版 CLI（MCP 一键采集）',
      checkedAt: new Date().toISOString(),
      old: baseline.side,
      new: side,
    };
    await emitResult(await diffProjects(path.resolve(dir, config.baseline), currentPath, { verification }));
    if (options.updateBaseline) {
      await saveBaseline(dir, config, { epruContent: epru.content, side });
      await recordBaselineCommit(dir, config);
      process.stderr.write('基线已更新为当前版。\n');
    }
    return;
  }

  if (command === 'review') {
    if (!options.oldUuid || !options.newUuid) {
      throw new Error('review 需要 --old-uuid 与 --new-uuid（桌面版中的工程 uuid）');
    }
    if (args.length !== 0 && args.length !== 2) {
      throw new Error('review 需要旧工程和新工程两个路径，或用 --export-dir 自动导出');
    }
    if (args.length === 0 && !options.exportDir) {
      throw new Error('review 未给工程路径时必须用 --export-dir 自动导出两版工程');
    }
    const collectOptions = {
      mcpUrl: options.mcpUrl ?? 'http://127.0.0.1:3030/',
      session: options.session,
      oldUuid: options.oldUuid,
      newUuid: options.newUuid,
      autostart: options.autostart,
    };
    let oldPath = args[0];
    let newPath = args[1];
    let verification;
    if (options.exportDir) {
      const collected = await collectWithExports(collectOptions);
      verification = collected.verification;
      await mkdir(options.exportDir, { recursive: true });
      const writeExport = async (label, exported) => {
        const epro2Path = path.join(options.exportDir, `${label}-${exported.fileName}`);
        await writeFile(epro2Path, exported.buffer);
        const epru = extractEpruFromEpro2(exported.buffer);
        const epruPath = path.join(options.exportDir, `${label}-${epru.name}`);
        await writeFile(epruPath, epru.content);
        return epruPath;
      };
      const exportedOld = await writeExport('old', collected.oldExport);
      const exportedNew = await writeExport('new', collected.newExport);
      oldPath = oldPath ?? exportedOld;
      newPath = newPath ?? exportedNew;
    } else {
      verification = await collectVerification(collectOptions);
    }
    if (options.verifyOut) {
      await writeFile(options.verifyOut, `${JSON.stringify(verification, null, 2)}\n`, 'utf8');
    }
    await emitResult(await diffProjects(oldPath, newPath, { verification }));
    return;
  }

  throw new Error(`未知命令：${command}`);
}

main().catch(async (error) => {
  const { options } = parseArgs(process.argv.slice(2));
  if (error instanceof ProjectParseError) {
    const text = options.format === 'json'
      ? JSON.stringify({ ok: false, errors: error.errors }, null, 2)
      : renderParseErrors(error.errors);
    await emit(text, options.out);
  } else {
    process.stderr.write(`${error.message}\n\n${HELP}`);
  }
  process.exitCode = 2;
});
