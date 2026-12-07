#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { diffProjects, inspectProject, ProjectParseError } from './index.js';
import { renderMarkdown, renderParseErrors } from './report.js';
import { collectVerification, collectWithExports, extractEpruFromEpro2 } from './collect.js';

const HELP = `EPRJ3 Lens — 嘉立创EDA .eprj3 工程语义 Diff

用法：
  eprj3-lens diff <旧工程目录或.eprj3文件> <新工程目录或.eprj3文件> [选项]
  eprj3-lens inspect <工程目录或.eprj3文件>
  eprj3-lens review <旧工程> <新工程> --old-uuid <uuid> --new-uuid <uuid> [选项]
  eprj3-lens review --old-uuid <uuid> --new-uuid <uuid> --export-dir <目录> [选项]

review 是一键复核：经桌面版 MCP 在两版工程上运行 DRC、导出网表与 BOM，
生成复核数据并与语义 Diff 一起出报告；带 --export-dir 时还自动导出两版
工程文件到该目录再 Diff。前置条件：嘉立创EDA桌面版已运行并登录，
MCP server 可达（lceda-pro --mcp http --port 3030）。

选项：
  --format markdown|json   输出格式，默认 markdown
  --out <文件>             写入文件而不是标准输出
  --verify <文件>          嘉立创EDA CLI 复核结果 JSON（DRC/网表/BOM），报告将呈现复核与交叉核对结论
  --old-uuid <uuid>        review：旧工程在桌面版中的 projectUuid
  --new-uuid <uuid>        review：新工程在桌面版中的 projectUuid
  --mcp-url <url>          review：桌面版 MCP 地址，默认 http://127.0.0.1:3030/
  --session <id>           review：指定编辑器会话 id，默认自动选 user 会话
  --export-dir <目录>      review：自动导出两版工程文件到该目录
  --verify-out <文件>      review：把采集到的复核 JSON 另存到该文件
  --fail-on high|medium|low|none
                           达到指定风险等级时以退出码 1 结束，默认 none
  -h, --help               显示帮助
`;

function parseArgs(argv) {
  const positional = [];
  const options = {
    format: 'markdown', out: null, failOn: 'none', verify: null,
    oldUuid: null, newUuid: null, mcpUrl: 'http://127.0.0.1:3030/',
    session: null, exportDir: null, verifyOut: null,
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
  if (!['markdown', 'json'].includes(options.format)) {
    throw new Error(`不支持的输出格式：${options.format}`);
  }
  if (!['high', 'medium', 'low', 'none'].includes(options.failOn)) {
    throw new Error(`不支持的 --fail-on 值：${options.failOn}`);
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
      : renderMarkdown(result);
    await emit(text, options.out);
    const order = { none: Infinity, high: 3, medium: 2, low: 1 };
    const maxSeverity = Math.max(0, ...result.items.map((item) => ({ high: 3, medium: 2, low: 1 })[item.severity]));
    if (maxSeverity >= order[options.failOn]) process.exitCode = 1;
  };

  if (command === 'diff') {
    if (args.length !== 2) throw new Error('diff 需要旧工程和新工程两个路径');
    let verification = null;
    if (options.verify) {
      verification = JSON.parse(await readFile(options.verify, 'utf8'));
    }
    await emitResult(await diffProjects(args[0], args[1], { verification }));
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
      mcpUrl: options.mcpUrl,
      session: options.session,
      oldUuid: options.oldUuid,
      newUuid: options.newUuid,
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
