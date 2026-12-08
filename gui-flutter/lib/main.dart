// EPRJ3 Lens Flutter GUI：官方 Material 3 组件 + prism_ui NavigationDock
// 悬浮 nav bar（四页：评审 / Git 比对 / 设置 / 关于）。
// 后端逻辑在 backend.dart：spawn 系统 Node 跑随包 CLI、git clone/log/diff。
import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';
import 'package:prism_ui/icons/glyphs.dart' as prism;
import 'package:prism_ui/prism_ui.dart' as prism;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import 'backend.dart';

const appVersion = '0.1.0';
const seedColor = Color(0xFF6750A4);

void main() => runApp(const LensApp());

/// prism_ui 组件自己显示的字符串（中文）。
class AppUiLocalizations extends prism.UiLocalizations {
  // UiLocalizations 没有 const 构造，这里也不能 const。
  AppUiLocalizations();

  static const delegate = _AppUiLocalizationsDelegate();

  @override
  String get back => '返回';
  @override
  String get cancel => '取消';
  @override
  String get clearSearch => '清除搜索';
  @override
  String get close => '关闭';
  @override
  String get copy => '复制';
  @override
  String get cut => '剪切';
  @override
  String get dialog => '对话框';
  @override
  String get hidePassword => '隐藏密码';
  @override
  String get more => '更多';
  @override
  String get noSearchResults => '无搜索结果';
  @override
  String get paste => '粘贴';
  @override
  String get reset => '重置';
  @override
  String get search => '搜索';
  @override
  String get select => '选择';
  @override
  String get selectAll => '全选';
  @override
  String get showLess => '收起';
  @override
  String get showMore => '展开';
  @override
  String get showPassword => '显示密码';
  @override
  String get sort => '排序';
  @override
  String get submit => '提交';
}

class _AppUiLocalizationsDelegate
    extends LocalizationsDelegate<prism.UiLocalizations> {
  const _AppUiLocalizationsDelegate();

  @override
  bool isSupported(Locale locale) => true;

  @override
  Future<prism.UiLocalizations> load(Locale locale) async =>
      AppUiLocalizations();

  @override
  bool shouldReload(_AppUiLocalizationsDelegate old) => false;
}

class LensApp extends StatefulWidget {
  const LensApp({super.key});

  @override
  State<LensApp> createState() => _LensAppState();
}

class _LensAppState extends State<LensApp> {
  ThemeMode _themeMode = ThemeMode.system;

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((prefs) {
      final saved = prefs.getString('themeMode');
      if (!mounted || saved == null) return;
      setState(() {
        _themeMode = ThemeMode.values.firstWhere(
          (mode) => mode.name == saved,
          orElse: () => ThemeMode.system,
        );
      });
    });
  }

  Future<void> _setThemeMode(ThemeMode mode) async {
    setState(() => _themeMode = mode);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('themeMode', mode.name);
  }

  prism.ThemeData _prismTheme(Brightness brightness) => prism.ThemeData(
        colorScheme: prism.ColorScheme.fromSeed(
          seedColor: seedColor,
          brightness: brightness,
          style: prism.ColorStyle.vivid,
        ),
      );

  @override
  Widget build(BuildContext context) {
    return prism.PrismApp(
      title: 'EPRJ3 Lens',
      theme: _prismTheme(Brightness.light),
      darkTheme: _prismTheme(Brightness.dark),
      themeMode: switch (_themeMode) {
        ThemeMode.system => prism.ThemeMode.system,
        ThemeMode.light => prism.ThemeMode.light,
        ThemeMode.dark => prism.ThemeMode.dark,
      },
      localizationsDelegates: const [AppUiLocalizations.delegate],
      supportedLocales: const [Locale('zh', 'CN'), Locale('en', 'US')],
      builder: (context, child) {
        final size = MediaQuery.sizeOf(context);
        return prism.ViewScope(
          size: size,
          isMobile: size.width < 600,
          child: child!,
        );
      },
      home: MaterialApp(
        title: 'EPRJ3 Lens',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          useMaterial3: true,
          colorScheme: ColorScheme.fromSeed(seedColor: seedColor),
        ),
        darkTheme: ThemeData(
          useMaterial3: true,
          colorScheme: ColorScheme.fromSeed(
            seedColor: seedColor,
            brightness: Brightness.dark,
          ),
        ),
        themeMode: _themeMode,
        home: Shell(themeMode: _themeMode, onThemeMode: _setThemeMode),
      ),
    );
  }
}

class Shell extends StatefulWidget {
  const Shell({super.key, required this.themeMode, required this.onThemeMode});
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeMode;

  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('EPRJ3 Lens')),
      body: Stack(
        children: [
          Positioned.fill(
            child: IndexedStack(
              index: _index,
              children: [
                const ReviewPage(),
                const GitPage(),
                SettingsPage(
                  themeMode: widget.themeMode,
                  onThemeMode: widget.onThemeMode,
                ),
                const AboutPage(),
              ],
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: prism.NavigationDock(
              destinations: const [
                prism.NavigationDockDestination(
                  glyph: prism.Glyphs.eye,
                  label: '评审',
                ),
                prism.NavigationDockDestination(
                  glyph: prism.Glyphs.sort,
                  label: 'Git 比对',
                ),
                prism.NavigationDockDestination(
                  glyph: prism.Glyphs.picker,
                  label: '设置',
                ),
                prism.NavigationDockDestination(
                  glyph: prism.Glyphs.more,
                  label: '关于',
                ),
              ],
              selectedIndex: _index,
              onSelected: (index) => setState(() => _index = index),
            ),
          ),
        ],
      ),
    );
  }
}

/// 页面底部给悬浮 dock 留的空。
const dockPadding = EdgeInsets.fromLTRB(16, 16, 16, 110);

Future<bool> confirmDialog(BuildContext context, String text) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      content: Text(text),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context, false),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(context, true),
          child: const Text('继续'),
        ),
      ],
    ),
  );
  return result ?? false;
}

Future<void> openReport(BuildContext context, String? path) async {
  if (path == null) return;
  final ok = await launchUrl(Uri.file(path));
  if (!ok && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('打不开报告，文件在：$path')),
    );
  }
}

class LogBox extends StatelessWidget {
  const LogBox({super.key, required this.text, this.isError = false});
  final String text;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    if (text.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return Card(
      color: isError ? scheme.errorContainer : null,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: SelectableText(
          text,
          style: TextStyle(
            color: isError ? scheme.onErrorContainer : null,
            fontFamily: 'monospace',
            fontSize: 13,
          ),
        ),
      ),
    );
  }
}

class ReviewPage extends StatefulWidget {
  const ReviewPage({super.key});

  @override
  State<ReviewPage> createState() => _ReviewPageState();
}

class _ReviewPageState extends State<ReviewPage> {
  String? _dir;
  ProjectStatus? _status;
  bool _busy = false;
  String _log = '';
  bool _logError = false;

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((prefs) {
      final saved = prefs.getString('projectDir');
      if (!mounted || saved == null) return;
      setState(() => _dir = saved);
      _refreshStatus();
    });
  }

  void _showLog(String text, {bool error = false}) {
    setState(() {
      _log = text;
      _logError = error;
    });
  }

  void _refreshStatus() {
    if (_dir == null) return;
    try {
      setState(() => _status = readStatus(_dir!));
    } catch (e) {
      _showLog('出错：$e', error: true);
    }
  }

  Future<void> _pickDir() async {
    final picked = await getDirectoryPath(confirmButtonText: '选择工程目录');
    if (picked == null) return;
    setState(() => _dir = picked);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('projectDir', picked);
    _refreshStatus();
  }

  Future<void> _act(String action, {String? confirmText}) async {
    if (_dir == null || _busy) return;
    if (confirmText != null && !await confirmDialog(context, confirmText)) {
      return;
    }
    setState(() => _busy = true);
    _showLog('运行中…（要等桌面版导出和复核，稍等）');
    try {
      final result = await runAction(
        _dir!,
        action,
        force: action == 'init' && (_status?.initialized ?? false),
      );
      if (result.ok) {
        _showLog(result.output.isEmpty
            ? (action == 'review' ? '评审完成。' : '完成。')
            : result.output);
        if (action == 'review' && mounted) {
          await openReport(context, reportPathFor(_dir!));
        }
      } else {
        _showLog('出错：${result.error}', error: true);
      }
    } catch (e) {
      _showLog('出错：$e', error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
      _refreshStatus();
    }
  }

  String get _statusText {
    if (_dir == null) return '选好工程目录后，这里显示基线状态。';
    final status = _status;
    if (status == null) return '';
    if (!status.initialized) {
      return '还没存基线：先在嘉立创EDA里打开工程，再点「① 首次：存基线」。';
    }
    final name = status.projectName ?? status.projectUuid ?? '';
    final at = status.baselineAt;
    return '工程：$name${at != null ? ' · 基线存于 ${at.toLocal()}' : ''}';
  }

  @override
  Widget build(BuildContext context) {
    final hasDir = _dir != null;
    return ListView(
      padding: dockPadding,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    OutlinedButton(
                      onPressed: _busy ? null : _pickDir,
                      child: const Text('选择工程目录'),
                    ),
                    const SizedBox(width: 12),
                    Expanded(child: Text(_dir ?? '还没选工程目录')),
                  ],
                ),
                const SizedBox(height: 12),
                Text(_statusText),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  children: [
                    OutlinedButton(
                      onPressed: _busy || !hasDir
                          ? null
                          : () => _act(
                                'init',
                                confirmText: (_status?.initialized ?? false)
                                    ? '已有基线，重新存会覆盖它。继续？'
                                    : null,
                              ),
                      child: const Text('① 首次：存基线'),
                    ),
                    FilledButton(
                      onPressed:
                          _busy || !hasDir ? null : () => _act('review'),
                      child: const Text('② 评审当前版'),
                    ),
                    OutlinedButton(
                      onPressed: _busy || !hasDir
                          ? null
                          : () => _act(
                                'snapshot',
                                confirmText: '把当前版存为新基线，覆盖旧基线。继续？',
                              ),
                      child: const Text('更新基线'),
                    ),
                    if (hasDir && (_status?.hasReport ?? false))
                      TextButton(
                        onPressed: () =>
                            openReport(context, reportPathFor(_dir!)),
                        child: const Text('打开上次报告'),
                      ),
                  ],
                ),
                const ExpansionTile(
                  title: Text('使用说明'),
                  children: [
                    Padding(
                      padding: EdgeInsets.fromLTRB(16, 0, 16, 16),
                      child: Text(
                        '前置：嘉立创EDA桌面版已运行并登录、工程已打开'
                        '（MCP 没开时程序会自动拉起）；系统 PATH 里有 Node.js 18+。\n'
                        '首次点「存基线」；之后每次改完工程点「评审当前版」，'
                        '报告在系统浏览器打开；评审通过后点「更新基线」'
                        '把当前版存为新基线。',
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        if (_busy) const LinearProgressIndicator(),
        const SizedBox(height: 12),
        LogBox(text: _log, isError: _logError),
      ],
    );
  }
}

class GitPage extends StatefulWidget {
  const GitPage({super.key});

  @override
  State<GitPage> createState() => _GitPageState();
}

class _GitPageState extends State<GitPage> {
  final _cache = GitRepoCache();
  final _addressController = TextEditingController();
  final _oldController = TextEditingController(text: 'HEAD~1');
  final _newController = TextEditingController(text: 'HEAD');
  List<GitRow> _rows = const [];
  // 已选 commit：sha -> 树里自上而下的序号（越小越新）。
  final Map<String, int> _selected = {};
  bool _busy = false;
  String _log = '';
  bool _logError = false;
  String _hint = '在 commit 树上点两个点即自动比对（自动按旧 → 新），点已选中的点取消。';

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((prefs) {
      if (!mounted) return;
      _addressController.text = prefs.getString('gitAddress') ?? '';
      _oldController.text = prefs.getString('gitOld') ?? 'HEAD~1';
      _newController.text = prefs.getString('gitNew') ?? 'HEAD';
    });
  }

  @override
  void dispose() {
    _addressController.dispose();
    _oldController.dispose();
    _newController.dispose();
    super.dispose();
  }

  void _showLog(String text, {bool error = false}) {
    setState(() {
      _log = text;
      _logError = error;
    });
  }

  Future<void> _savePrefs() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('gitAddress', _addressController.text.trim());
    await prefs.setString('gitOld', _oldController.text.trim());
    await prefs.setString('gitNew', _newController.text.trim());
  }

  Future<void> _load() async {
    final address = _addressController.text.trim();
    if (address.isEmpty) {
      _showLog('出错：请先填 git 仓库地址', error: true);
      return;
    }
    await _savePrefs();
    setState(() => _busy = true);
    _showLog('拉取仓库中…（首次 clone 可能要等一会儿）');
    try {
      final rows = await _cache.gitLog(address);
      setState(() {
        _rows = rows;
        _selected.clear();
        _hint = '在 commit 树上点两个点即自动比对（自动按旧 → 新），点已选中的点取消。';
      });
      _showLog('拉取完成，点两个 commit 比对。');
    } catch (e) {
      _showLog('出错：$e', error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _diff(String oldRef, String newRef) async {
    final address = _addressController.text.trim();
    if (address.isEmpty) {
      _showLog('出错：请先填 git 仓库地址', error: true);
      return;
    }
    await _savePrefs();
    setState(() => _busy = true);
    _showLog('比对中…');
    try {
      final result = await _cache.gitDiff(address, oldRef, newRef);
      if (result.ok) {
        _showLog(result.output.isEmpty ? '比对完成，报告已在浏览器打开。' : result.output);
        if (mounted) await openReport(context, result.reportPath);
      } else {
        _showLog('出错：${result.error}', error: true);
      }
    } catch (e) {
      _showLog('出错：$e', error: true);
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          if (_selected.length == 2) {
            _hint = '比对完成。点已选中的点取消，或改选其他 commit。';
          }
        });
      }
    }
  }

  void _toggleCommit(CommitInfo commit, int index) {
    if (_busy) return;
    setState(() {
      if (_selected.containsKey(commit.sha)) {
        _selected.remove(commit.sha);
      } else {
        _selected[commit.sha] = index;
      }
      _hint = _selected.isEmpty
          ? '在 commit 树上点两个点即自动比对（自动按旧 → 新），点已选中的点取消。'
          : _selected.length == 1
              ? '已选一个，再点一个 commit 就开始比对。'
              : '比对中…';
    });
    if (_selected.length == 2) {
      final entries = _selected.entries.toList()
        ..sort((a, b) => b.value.compareTo(a.value));
      _diff(entries.first.key, entries.last.key);
    }
  }

  String? _badgeFor(String sha) {
    if (!_selected.containsKey(sha)) return null;
    if (_selected.length < 2) return '已选';
    final sorted = _selected.entries.toList()
      ..sort((a, b) => b.value.compareTo(a.value));
    return sorted.first.key == sha ? '旧' : '新';
  }

  @override
  Widget build(BuildContext context) {
    var commitIndex = -1;
    return ListView(
      padding: dockPadding,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _addressController,
                        decoration: const InputDecoration(
                          labelText: 'git 仓库地址（https/ssh URL 或本地路径）',
                          border: OutlineInputBorder(),
                        ),
                        onSubmitted: (_) => _busy ? null : _load(),
                      ),
                    ),
                    const SizedBox(width: 8),
                    FilledButton(
                      onPressed: _busy ? null : _load,
                      child: const Text('拉取'),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(_hint),
                ExpansionTile(
                  title: const Text('手动填 ref'),
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: _oldController,
                            decoration: const InputDecoration(
                              labelText: '旧 ref',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: TextField(
                            controller: _newController,
                            decoration: const InputDecoration(
                              labelText: '新 ref',
                              border: OutlineInputBorder(),
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        OutlinedButton(
                          onPressed: _busy
                              ? null
                              : () => _diff(
                                    _oldController.text.trim().isEmpty
                                        ? 'HEAD~1'
                                        : _oldController.text.trim(),
                                    _newController.text.trim().isEmpty
                                        ? 'HEAD'
                                        : _newController.text.trim(),
                                  ),
                          child: const Text('比对'),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                  ],
                ),
              ],
            ),
          ),
        ),
        if (_busy) const LinearProgressIndicator(),
        const SizedBox(height: 12),
        LogBox(text: _log, isError: _logError),
        const SizedBox(height: 12),
        for (final row in _rows)
          Builder(
            builder: (context) {
              final commit = row.commit;
              if (commit == null) {
                return Text(
                  row.graph,
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
                );
              }
              commitIndex += 1;
              final index = commitIndex;
              final badge = _badgeFor(commit.sha);
              final selected = badge != null;
              final graph = row.graph.replaceFirst(RegExp(r'\*(\s*)$'), r'$1');
              return ListTile(
                dense: true,
                selected: selected,
                leading: Text(
                  '$graph●',
                  style: TextStyle(
                    fontFamily: 'monospace',
                    fontSize: 13,
                    color: selected
                        ? Theme.of(context).colorScheme.primary
                        : null,
                  ),
                ),
                title: Text(commit.subject),
                subtitle: Text(
                  [
                    commit.short,
                    commit.date.length >= 16
                        ? commit.date.substring(0, 16).replaceFirst('T', ' ')
                        : commit.date,
                    commit.author,
                    commit.refs,
                  ].where((s) => s.isNotEmpty).join(' · '),
                ),
                trailing: badge == null ? null : Chip(label: Text(badge)),
                onTap: () => _toggleCommit(commit, index),
              );
            },
          ),
      ],
    );
  }
}

class SettingsPage extends StatelessWidget {
  const SettingsPage({
    super.key,
    required this.themeMode,
    required this.onThemeMode,
  });
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeMode;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: dockPadding,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('主题', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                SegmentedButton<ThemeMode>(
                  segments: const [
                    ButtonSegment(
                      value: ThemeMode.system,
                      label: Text('跟随系统'),
                    ),
                    ButtonSegment(value: ThemeMode.light, label: Text('浅色')),
                    ButtonSegment(value: ThemeMode.dark, label: Text('深色')),
                  ],
                  selected: {themeMode},
                  onSelectionChanged: (selection) =>
                      onThemeMode(selection.first),
                ),
                const SizedBox(height: 16),
                Text('Node', style: Theme.of(context).textTheme.titleMedium),
                FutureBuilder<String>(
                  future: nodeVersion(),
                  builder: (context, snapshot) => Text(
                    snapshot.data ?? '检测中…',
                  ),
                ),
                const Text('本应用不打包 Node，运行时调用系统 PATH 里的 node。'),
                const SizedBox(height: 16),
                Text('CLI', style: Theme.of(context).textTheme.titleMedium),
                FutureBuilder<String>(
                  future: ensureCli(),
                  builder: (context, snapshot) => SelectableText(
                    snapshot.hasError
                        ? '${snapshot.error}'
                        : snapshot.data ?? '定位中…',
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class AboutPage extends StatelessWidget {
  const AboutPage({super.key});

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: dockPadding,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'EPRJ3 Lens',
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const Text('嘉立创EDA工程语义 Diff 与 AI 评审助手'),
                const SizedBox(height: 8),
                const Text('版本 $appVersion'),
                const Text('协议 AGPL-3.0-only'),
                const Text('#嘉立创EDA AI生态热身赛'),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  children: [
                    OutlinedButton(
                      onPressed: () => launchUrl(
                        Uri.parse('https://github.com/Kananosa/eprj3-lens'),
                      ),
                      child: const Text('GitHub 仓库'),
                    ),
                    OutlinedButton(
                      onPressed: () => launchUrl(
                        Uri.parse(
                          'https://www.bilibili.com/video/BV1jvk9zTEEj/',
                        ),
                      ),
                      child: const Text('演示视频'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
