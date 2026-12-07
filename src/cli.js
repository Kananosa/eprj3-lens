#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { diffProjects, inspectProject, ProjectParseError } from './index.js';
import { renderMarkdown, renderParseErrors } from './report.js';

const HELP = `EPRJ3 Lens — 嘉立创EDA .eprj3 工程语义 Diff

用法：
  eprj3-lens diff <旧工程目录或.eprj3文件> <新工程目录或.eprj3文件> [选项]
  eprj3-lens inspect <工程目录或.eprj3文件>

选项：
  --format markdown|json   输出格式，默认 markdown
  --out <文件>             写入文件而不是标准输出
  --verify <文件>          嘉立创EDA CLI 复核结果 JSON（DRC/网表），报告将呈现复核与交叉核对结论
  --fail-on high|medium|low|none
                           达到指定风险等级时以退出码 1 结束，默认 none
  -h, --help               显示帮助
`;

function parseArgs(argv) {
  const positional = [];
  const options = { format: 'markdown', out: null, failOn: 'none', verify: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--format') options.format = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--fail-on') options.failOn = argv[++index];
    else if (arg === '--verify') options.verify = argv[++index];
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

  if (command === 'diff') {
    if (args.length !== 2) throw new Error('diff 需要旧工程和新工程两个路径');
    let verification = null;
    if (options.verify) {
      verification = JSON.parse(await readFile(options.verify, 'utf8'));
    }
    const result = await diffProjects(args[0], args[1], { verification });
    const text = options.format === 'json'
      ? JSON.stringify(result, null, 2)
      : renderMarkdown(result);
    await emit(text, options.out);

    const order = { none: Infinity, high: 3, medium: 2, low: 1 };
    const maxSeverity = Math.max(0, ...result.items.map((item) => ({ high: 3, medium: 2, low: 1 })[item.severity]));
    if (maxSeverity >= order[options.failOn]) process.exitCode = 1;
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
