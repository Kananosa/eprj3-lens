// EPRJ3 Lens Flutter GUI 后端：移植自 Tauri 版 Rust 白名单命令。
//
// 不打包 Node：spawn 系统 PATH 里的 `node`，跑随包附带的 CLI。
// CLI 的 src/*.js 在构建前由 tool/copy_cli.dart 拷进 assets/cli/ 打进
// Flutter assets，运行时释放到临时目录再执行（见 ensureCli）。
// git 地址与 ref 都先校验防参数注入，规则与 Rust 版一致。
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart' show rootBundle;
import 'package:path/path.dart' as p;

const configName = '.eprj3-lens.json';
const stateDir = '.eprj3-lens';
const reportName = 'report.html';
const runTimeout = Duration(minutes: 5);

/// 随包附带的 CLI 文件清单，与仓库 src/ 一一对应；
/// 新增 src 文件时这里和 tool/copy_cli.dart 都要补。
const cliFiles = [
  'board.js',
  'cli.js',
  'collect.js',
  'config.js',
  'diff.js',
  'git.js',
  'gui.js',
  'html.js',
  'index.js',
  'model.js',
  'parse.js',
  'report.js',
  'schpins.js',
  'verify.js',
];

class RunResult {
  const RunResult({required this.ok, this.output = '', this.error});
  final bool ok;
  final String output;
  final String? error;
}

class ProjectStatus {
  const ProjectStatus({
    required this.initialized,
    this.configDir,
    this.projectName,
    this.projectUuid,
    this.baselineAt,
    this.hasReport = false,
  });
  final bool initialized;
  final String? configDir;
  final String? projectName;
  final String? projectUuid;
  final DateTime? baselineAt;
  final bool hasReport;
}

class CommitInfo {
  const CommitInfo({
    required this.sha,
    required this.short,
    required this.subject,
    required this.author,
    required this.date,
    required this.refs,
  });
  final String sha;
  final String short;
  final String subject;
  final String author;
  final String date;
  final String refs;
}

/// commit 树的一行：graph 是 `git log --graph` 的线条前缀，
/// commit 为 null 时是纯连接线行。
class GitRow {
  const GitRow({required this.graph, this.commit});
  final String graph;
  final CommitInfo? commit;
}

class GitDiffResult {
  const GitDiffResult({required this.ok, this.output = '', this.error, this.reportPath});
  final bool ok;
  final String output;
  final String? error;
  final String? reportPath;
}

/// 从 start 向上找 .eprj3-lens.json，和 CLI 的 findConfig 语义一致。
String? findConfigDir(String start) {
  var dir = Directory(start).absolute;
  while (true) {
    if (File(p.join(dir.path, configName)).existsSync()) return dir.path;
    final parent = dir.parent;
    if (parent.path == dir.path) return null;
    dir = parent;
  }
}

ProjectStatus readStatus(String dir) {
  final configDir = findConfigDir(dir);
  if (configDir == null) return const ProjectStatus(initialized: false);
  final text = File(p.join(configDir, configName)).readAsStringSync();
  Object? decoded;
  try {
    decoded = jsonDecode(text);
  } catch (_) {
    throw '$configName 不是合法 JSON，请修正或删除后重新 init';
  }
  final config = decoded is Map ? decoded : const <String, Object?>{};
  final baselineRel = config['baseline'] is String
      ? config['baseline'] as String
      : '.eprj3-lens/baseline.epru';
  DateTime? baselineAt;
  try {
    baselineAt = File(p.join(configDir, baselineRel)).lastModifiedSync();
  } catch (_) {
    baselineAt = null;
  }
  return ProjectStatus(
    initialized: true,
    configDir: configDir,
    projectName: config['projectName'] as String?,
    projectUuid: config['projectUuid'] as String?,
    baselineAt: baselineAt,
    hasReport: File(p.join(configDir, stateDir, reportName)).existsSync(),
  );
}

String? reportPathFor(String dir) {
  final configDir = findConfigDir(dir);
  if (configDir == null) return null;
  final report = p.join(configDir, stateDir, reportName);
  return File(report).existsSync() ? report : null;
}

Future<RunResult> runCommand(
  String program,
  String dir,
  List<String> args, {
  required String notFound,
}) async {
  Process process;
  try {
    process = await Process.start(
      program,
      args,
      workingDirectory: dir,
      // git clone/fetch 不弹终端凭据提示，失败直接报错回界面。
      environment: const {'GIT_TERMINAL_PROMPT': '0'},
      includeParentEnvironment: true,
    );
  } on ProcessException catch (e) {
    return RunResult(
      ok: false,
      error: e.errorCode == 2 || e.message.contains('No such file')
          ? notFound
          : '启动 $program 失败：${e.message}',
    );
  }
  final stdoutFuture = process.stdout.transform(utf8.decoder).join();
  final stderrFuture = process.stderr.transform(utf8.decoder).join();
  int exitCode;
  try {
    exitCode = await process.exitCode.timeout(runTimeout);
  } on TimeoutException {
    process.kill(ProcessSignal.sigkill);
    return const RunResult(ok: false, error: '运行超时（5 分钟），已停止');
  }
  final stdout = (await stdoutFuture).trim();
  final stderr = (await stderrFuture).trim();
  if (exitCode == 0) return RunResult(ok: true, output: stdout);
  final message = stderr.isNotEmpty ? stderr : stdout;
  return RunResult(
    ok: false,
    output: stdout,
    error: message.isEmpty ? '命令退出码 $exitCode' : message,
  );
}

String? _cliPath;

/// 定位 CLI 入口：环境变量优先；其次把 assets 里的 CLI 释放到临时目录；
/// 开发期 assets 未拷时回退仓库相对路径 ../src/cli.js。
Future<String> ensureCli() async {
  if (_cliPath != null) return _cliPath!;
  final custom = Platform.environment['EPRJ3_LENS_CLI'];
  if (custom != null && File(custom).existsSync()) return _cliPath = custom;
  try {
    final dir = Directory(p.join(Directory.systemTemp.path, 'eprj3-lens-cli'));
    await dir.create(recursive: true);
    for (final name in cliFiles) {
      final content = await rootBundle.loadString('assets/cli/$name');
      await File(p.join(dir.path, name)).writeAsString(content);
    }
    // CLI 是 ESM，释放目录要带 type:module 标记 node 才会按模块跑。
    await File(p.join(dir.path, 'package.json'))
        .writeAsString('{"type":"module"}\n');
    return _cliPath = p.join(dir.path, 'cli.js');
  } catch (_) {
    // assets 里没有 CLI（没跑 tool/copy_cli.dart），试开发期相对路径。
    final candidates = [
      p.join(Directory.current.path, '..', 'src', 'cli.js'),
      p.join(Directory.current.path, 'src', 'cli.js'),
      p.join(p.dirname(Platform.resolvedExecutable), '..', 'src', 'cli.js'),
    ];
    for (final candidate in candidates) {
      if (File(candidate).existsSync()) return _cliPath = candidate;
    }
    throw '找不到打包的 CLI（assets/cli/cli.js），请重新安装，'
        '或先跑 dart tool/copy_cli.dart，或设置 EPRJ3_LENS_CLI';
  }
}

Future<RunResult> runNodeCli(String dir, List<String> args) async {
  final cli = await ensureCli();
  return runCommand(
    'node',
    dir,
    [cli, ...args],
    notFound: '找不到 node：本应用不打包 Node，请先安装 Node.js 18+ 并确认 node 在 PATH 里',
  );
}

Future<RunResult> runGit(String dir, List<String> args) => runCommand(
      'git',
      dir,
      args,
      notFound: '找不到 git：git 比对需要本机安装 git',
    );

Future<String> nodeVersion() async {
  final result = await runCommand(
    'node',
    Directory.systemTemp.path,
    const ['--version'],
    notFound: '未检测到 node',
  );
  return result.ok ? result.output : '未检测到 node（需 Node.js 18+ 在 PATH 里）';
}

/// 地址校验：拒绝以 - 开头（防 git 参数注入）、空白/控制字符、
/// ext:: 等任意命令传输协议；带 scheme 时只允许常见 git 协议。
String validateAddress(String raw) {
  final address = raw.trim();
  if (address.isEmpty) throw '请先填 git 仓库地址（https/ssh URL 或本地路径）';
  if (address.length > 1000 || address.startsWith('-')) {
    throw '仓库地址不合法：$address';
  }
  if (Directory(address).existsSync()) return address;
  if (address.runes.any((r) => r <= 0x20 || r == 0x7f)) {
    throw '仓库地址不能含空白或控制字符';
  }
  final schemeEnd = address.indexOf('://');
  if (schemeEnd > 0) {
    final scheme = address.substring(0, schemeEnd);
    if (!const {'https', 'http', 'ssh', 'git', 'file'}.contains(scheme)) {
      throw '不支持的仓库地址协议：$scheme';
    }
  } else if (address.contains('::')) {
    throw '不支持这种仓库地址（ext:: 等传输协议已禁用）';
  }
  return address;
}

/// ref 校验：只允许 git ref 合法字符，拒绝以 - 开头防参数注入。
String validateRef(String raw) {
  final gitRef = raw.trim();
  final validChars = RegExp(r'^[A-Za-z0-9._\-/~^@{}]+$');
  if (gitRef.isEmpty ||
      gitRef.length > 200 ||
      gitRef.startsWith('-') ||
      !validChars.hasMatch(gitRef) ||
      gitRef.contains('..') ||
      gitRef.startsWith('/') ||
      gitRef.endsWith('/')) {
    throw 'ref 不合法：$raw';
  }
  return gitRef;
}

/// git 比对的 clone 缓存：同一地址复用临时 clone（列 log 与比对共用），
/// 地址变化时删掉旧临时目录重新 clone。本地路径不 clone、不删。
class GitRepoCache {
  String? _address;
  String? _dir;
  Directory? _tempRoot;

  bool get isRemoteClone => _tempRoot != null;

  Future<String> ensureRepo(String rawAddress) async {
    final address = validateAddress(rawAddress);
    if (_address == address && _dir != null) {
      if (_tempRoot != null) {
        await runGit(_dir!, const ['fetch', '--all', '--tags', '--prune', '--quiet']);
      }
      return _dir!;
    }
    if (_tempRoot != null) {
      try {
        await _tempRoot!.delete(recursive: true);
      } catch (_) {}
    }
    _address = null;
    _dir = null;
    _tempRoot = null;
    if (Directory(address).existsSync()) {
      final check = await runGit(address, const ['rev-parse', '--git-dir']);
      if (!check.ok) throw '本地路径不是 git 仓库：$address';
      _address = address;
      _dir = address;
      return address;
    }
    final tempRoot = await Directory.systemTemp.createTemp('eprj3-lens-git-');
    final dest = p.join(tempRoot.path, 'repo');
    final clone = await runGit(tempRoot.path, [
      'clone',
      '--no-checkout',
      '--quiet',
      '--',
      address,
      dest,
    ]);
    if (!clone.ok) {
      try {
        await tempRoot.delete(recursive: true);
      } catch (_) {}
      throw 'clone 仓库失败，请确认地址和访问权限：${clone.error ?? ''}';
    }
    _address = address;
    _dir = dest;
    _tempRoot = tempRoot;
    return dest;
  }

  Future<List<GitRow>> gitLog(String address) async {
    final dir = await ensureRepo(address);
    // \x1f 是 unit separator，提交信息里不会出现，用来切 graph 前缀和字段。
    final result = await runGit(dir, const [
      'log',
      '--graph',
      '--all',
      '--date-order',
      '-n',
      '100',
      '--format=%x1f%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%D',
    ]);
    if (!result.ok) {
      throw '读不了 commit 列表（仓库可能还没有提交）：${result.error ?? ''}';
    }
    return result.output.split('\n').where((l) => l.isNotEmpty).map((line) {
      final sep = line.indexOf('\x1f');
      if (sep < 0) return GitRow(graph: line);
      final fields = line.substring(sep + 1).split('\x1f');
      String get(int i) => i < fields.length ? fields[i] : '';
      return GitRow(
        graph: line.substring(0, sep),
        commit: CommitInfo(
          sha: get(0),
          short: get(1),
          subject: get(2),
          author: get(3),
          date: get(4),
          refs: get(5),
        ),
      );
    }).toList();
  }

  /// 把 ref 解析成 commit SHA；clone 里非默认分支只有 origin/<分支>，
  /// 本地解析不到时再试 origin/ 前缀。WORKTREE 只对本地仓库有意义，原样传。
  Future<String> _resolveRef(String dir, String gitRef) async {
    if (gitRef == 'WORKTREE') {
      if (isRemoteClone) throw '远程仓库不能用 WORKTREE，请选两个 commit';
      return gitRef;
    }
    for (final candidate in [gitRef, 'origin/$gitRef']) {
      final result = await runGit(
        dir,
        ['rev-parse', '--verify', '--quiet', '$candidate^{commit}'],
      );
      if (result.ok && result.output.isNotEmpty) return result.output;
    }
    throw 'ref 不存在：$gitRef';
  }

  Future<GitDiffResult> gitDiff(String address, String rawOld, String rawNew) async {
    final oldRef = validateRef(rawOld);
    final newRef = validateRef(rawNew);
    final dir = await ensureRepo(address);
    final oldSha = await _resolveRef(dir, oldRef);
    final newSha = await _resolveRef(dir, newRef);
    final reportPath = p.join(
      Directory.systemTemp.path,
      'eprj3-lens-report-${DateTime.now().millisecondsSinceEpoch}.html',
    );
    final result = await runNodeCli(dir, [
      'diff',
      oldSha,
      newSha,
      '--format',
      'html',
      '--out',
      reportPath,
    ]);
    if (!result.ok) {
      return GitDiffResult(ok: false, output: result.output, error: result.error);
    }
    return GitDiffResult(
      ok: true,
      output: result.output,
      reportPath: File(reportPath).existsSync() ? reportPath : null,
    );
  }
}

/// 跑 init/review/snapshot，与 Tauri 版 run_action 语义一致。
Future<RunResult> runAction(String dir, String action, {bool force = false}) async {
  switch (action) {
    case 'init':
      return runNodeCli(dir, ['init', if (force) '--force']);
    case 'snapshot':
      return runNodeCli(dir, const ['snapshot']);
    case 'review':
      final configDir = findConfigDir(dir);
      if (configDir == null) {
        return const RunResult(ok: false, error: '还没存基线，请先点「① 首次：存基线」');
      }
      final reportDir = Directory(p.join(configDir, stateDir));
      await reportDir.create(recursive: true);
      return runNodeCli(dir, [
        'review',
        '--format',
        'html',
        '--out',
        p.join(reportDir.path, reportName),
      ]);
    default:
      return RunResult(ok: false, error: '不支持的操作：$action');
  }
}
