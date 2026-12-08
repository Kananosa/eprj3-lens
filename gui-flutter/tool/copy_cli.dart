// 把仓库 src/*.js 拷进 gui-flutter/assets/cli/，供 Flutter assets 打包。
// 在 gui-flutter/ 目录跑：dart tool/copy_cli.dart
import 'dart:io';

import 'package:path/path.dart' as p;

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

Future<void> main() async {
  final srcDir = Directory(p.join(Directory.current.path, '..', 'src'));
  final destDir = Directory(p.join(Directory.current.path, 'assets', 'cli'));
  await destDir.create(recursive: true);
  for (final name in cliFiles) {
    final source = File(p.join(srcDir.path, name));
    if (!source.existsSync()) {
      stderr.writeln('找不到 ${source.path}，请在 gui-flutter/ 目录运行');
      exitCode = 1;
      return;
    }
    await source.copy(p.join(destDir.path, name));
  }
  stdout.writeln('已拷贝 ${cliFiles.length} 个 CLI 文件到 assets/cli/');
}
