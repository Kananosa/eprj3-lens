import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  diffProjects, ProjectParseError, parseBomCsv, extractEpruFromEpro2, collectVerification,
  collectSingle, discoverCurrentProject, defaultConfig, parseConfig, findConfig, saveConfig, saveBaseline, loadBaselineVerification,
} from '../src/index.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const base = path.join(root, '..', 'examples', 'base');
const changed = path.join(root, '..', 'examples', 'changed');

test('识别器件、BOM、网络和 PCB 语义变化', async () => {
  const result = await diffProjects(base, changed);
  const categories = new Set(result.items.map((item) => item.category));

  assert.ok(categories.has('component.changed'));
  // BOM 行变化能归因到器件变化时合并进器件条目，不再单独报
  assert.ok(!categories.has('bom.added'));
  assert.ok(!categories.has('bom.removed'));
  assert.ok(result.items.some((item) => item.summary.includes('BOM 行新增：4.7k / 0603')));
  assert.ok(categories.has('net.renamed'));
  assert.ok(categories.has('net.rewired'));
  assert.ok(categories.has('pcb.moved'));
  assert.ok(categories.has('pcb.rotated'));
  assert.ok(categories.has('pcb.layer-changed'));
  assert.ok(categories.has('pcb.removed'));
  assert.ok(result.items.some((item) => item.summary.includes('R7') && item.summary.includes('10k → 4.7k')));
  // 原理图器件是原地变化，不能因为记录重排被误报为新增+删除。
  assert.ok(!categories.has('component.added'));
  assert.ok(!categories.has('component.removed'));
  assert.ok(result.items.some((item) => item.summary.includes('器件 C4 发生变化（原理图+PCB）') && item.summary.includes('0603 → 0805')));
  assert.ok(!result.items.some((item) => item.subject === 'U1'));
  assert.ok(result.items.some((item) => item.category === 'net.renamed' && item.severity === 'high'));
  assert.ok(result.items.every((item) => /^D\d{3}$/.test(item.id)));
});

test('记录顺序和 ticket 变化不产生语义 Diff', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const copy = path.join(temp, 'copy');
  await cp(base, copy, { recursive: true });
  const schematic = path.join(copy, 'sch', 'Main', 'Main.esch2');
  const [head, ...records] = (await readFile(schematic, 'utf8')).trim().split('\n');
  const lines = [head, ...records.reverse()];
  await writeFile(
    schematic,
    `${lines.map((line) => line.replace(/"ticket":\d+/, '"ticket":999')).join('\n')}\n`,
    'utf8',
  );

  const result = await diffProjects(base, copy);
  assert.equal(result.summary.total, 0);
});

test('META 重排到 DOCHEAD 之前不产生语义 Diff', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const copy = path.join(temp, 'copy');
  await cp(base, copy, { recursive: true });
  const schematic = path.join(copy, 'sch', 'Main', 'Main.esch2');
  const [head, meta, ...records] = (await readFile(schematic, 'utf8')).trim().split('\n');
  await writeFile(schematic, `${[meta, head, ...records].join('\n')}\n`, 'utf8');

  const result = await diffProjects(base, copy);
  assert.equal(result.summary.total, 0);
});

test('截断记录返回带文件和行号的解析错误', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const copy = path.join(temp, 'broken');
  await cp(base, copy, { recursive: true });
  const schematic = path.join(copy, 'sch', 'Main', 'Main.esch2');
  const text = await readFile(schematic, 'utf8');
  await writeFile(schematic, `${text}{"type":"COMPONENT","ticket":99,"id":"broken"}||{"designator":\n`, 'utf8');

  await assert.rejects(
    () => diffProjects(base, copy),
    (error) => {
      assert.ok(error instanceof ProjectParseError);
      assert.equal(error.errors[0].code, 'INVALID_RECORD');
      assert.match(error.errors[0].file, /Main\.esch2$/);
      assert.ok(error.errors[0].line > 1);
      return true;
    },
  );
});

test('相同 ticket 的冲突记录不会被静默合并', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const copy = path.join(temp, 'conflict');
  await cp(base, copy, { recursive: true });
  const schematic = path.join(copy, 'sch', 'Main', 'Main.esch2');
  const text = await readFile(schematic, 'utf8');
  await writeFile(
    schematic,
    `${text}{"type":"COMPONENT","ticket":11,"id":"c-r7"}||{"designator":"R7","value":"1k","footprint":"0603","x":1600,"y":1000}|\n`,
    'utf8',
  );

  await assert.rejects(
    () => diffProjects(base, copy),
    (error) => error instanceof ProjectParseError
      && error.errors.some((item) => item.code === 'CONFLICTING_RECORD'),
  );
});

test('.epru 工程文件可解析，文件名不同不产生误报', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const content = [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"sch-uuid-1"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"P1"}|',
    '{"type":"COMPONENT","ticket":10,"id":"c-r1"}||{"designator":"R1","value":"10k","footprint":"0603","x":100,"y":100}|',
    '{"type":"ATTR","ticket":20,"id":"a-net-1"}||{"key":"NET","value":"TIMING","parentId":"flag-1"}|',
    '{"type":"ATTR","ticket":21,"id":"a-net-2"}||{"key":"NET","value":"TIMING","parentId":"flag-2"}|',
    '{"type":"DOCHEAD","ticket":1}||{"docType":"PCB","uuid":"pcb-uuid-1"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"PCB1"}|',
    '{"type":"COMPONENT","ticket":10,"id":"p-r1"}||{"designator":"R1","x":1000,"y":1000,"rotation":0,"layerId":1}|',
    '',
  ].join('\n');
  const oldFile = path.join(temp, '旧工程.epru');
  const newFile = path.join(temp, '新工程-副本.epru');
  await writeFile(oldFile, content, 'utf8');
  await writeFile(newFile, content, 'utf8');

  const result = await diffProjects(oldFile, newFile);
  assert.equal(result.summary.total, 0);
});

test('无 uuid 文档的通用记录不因文件名不同拆成两条', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const make = (value) => [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"sch-uuid-1"}|',
    '{"type":"DOCHEAD","ticket":1}||{"docType":"PANEL"}|',
    `{"type":"ELE_PLACEHOLDER","ticket":10,"id":"placeholder1"}||{"value":"${value}"}|`,
    '',
  ].join('\n');
  const oldFile = path.join(temp, 'baseline.epru');
  const newFile = path.join(temp, 'copy.epru');
  await writeFile(oldFile, make('a'), 'utf8');
  await writeFile(newFile, make('b'), 'utf8');
  const result = await diffProjects(oldFile, newFile);
  const records = result.items.filter((item) => item.category === 'records.changed');
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].changes.changed, ['placeholder1']);
});

test('原理图网络标签计数变化被报告（改名/改接痕迹）', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const make = (net) => [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"sch-uuid-1"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"P1"}|',
    `{"type":"ATTR","ticket":20,"id":"a-net-1"}||{"key":"NET","value":"${net}","parentId":"flag-1"}|`,
    `{"type":"ATTR","ticket":21,"id":"a-net-2"}||{"key":"NET","value":"${net}","parentId":"flag-2"}|`,
    '',
  ].join('\n');
  const oldFile = path.join(temp, 'a.epru');
  const newFile = path.join(temp, 'b.epru');
  await writeFile(oldFile, make('TIMING'), 'utf8');
  await writeFile(newFile, make('TIMING_NODE'), 'utf8');

  const result = await diffProjects(oldFile, newFile);
  // 标签计数并入同名网络的删除/新增条目，不再单独报
  assert.ok(!result.items.some((item) => item.category === 'net.label-changed'));
  assert.ok(result.items.some((item) => item.subject === 'TIMING' && item.summary.includes('标签数量从 2 变为 0')));
  assert.ok(result.items.some((item) => item.subject === 'TIMING_NODE' && item.summary.includes('标签数量从 0 变为 2')));
});

test('EDA CLI 复核：网表交叉核对确认改名与改接', async () => {
  const verification = {
    source: '嘉立创EDA桌面版 CLI',
    checkedAt: '2026-12-07T13:28:34+08:00',
    old: {
      project: '旧工程',
      schDrc: { errors: 0, warnings: 2, rules: { SHOWDANDLING: 1, CHECKFLOATPIN: 1 } },
      pcbDrc: { errors: 0, warnings: 0 },
      netlist: { components: 21, nets: { TIMING: ['C2.1', 'R7.2'], LED_K: ['LED1.2', 'R9.1'], GND: ['C1.2'] } },
    },
    new: {
      project: '新工程',
      schDrc: { errors: 0, warnings: 4 },
      pcbDrc: { errors: 17, warnings: 0, groups: { 'Connection Error': 12 } },
      netlist: { components: 21, nets: { TIMING_NODE: ['C2.1', 'R7.2'], LED_K: ['R9.1'], GND: ['C1.2', 'LED1.2'] } },
    },
  };
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const make = (nets) => [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"sch-uuid-1"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"P1"}|',
    ...nets.map((net, i) => `{"type":"ATTR","ticket":${20 + i},"id":"a-net-${i}"}||{"key":"NET","value":"${net}","parentId":"flag-${i}"}|`),
    '',
  ].join('\n');
  const oldFile = path.join(temp, 'a.epru');
  const newFile = path.join(temp, 'b.epru');
  await writeFile(oldFile, make(['TIMING', 'TIMING', 'LED_K', 'LED_K', 'GND']), 'utf8');
  await writeFile(newFile, make(['TIMING_NODE', 'TIMING_NODE', 'LED_K', 'GND', 'GND']), 'utf8');

  const result = await diffProjects(oldFile, newFile, { verification });
  assert.equal(result.verification.status, 'done');
  assert.equal(result.verification.new.pcbDrc.errors, 17);
  const checks = result.verification.crossChecks;
  assert.ok(checks.some((check) => check.status === 'confirmed' && check.evidence.includes('TIMING 改名')));
  assert.ok(checks.some((check) => check.status === 'confirmed' && check.evidence.includes('LED1.2 → GND')));
});

test('无复核数据时仍标 not-run，非法复核数据报错', async () => {
  const result = await diffProjects(base, changed);
  assert.equal(result.verification.status, 'not-run');
  await assert.rejects(
    () => diffProjects(base, changed, { verification: { old: {}, new: {} } }),
    /复核文件/,
  );
});

test('原理图引脚级推断：改名与改接按引脚判定，NC 脚标不确定', async () => {
  // 符号：2 脚器件，局部坐标 (-20,0)=1 脚、(20,0)=2 脚
  const symbol = [
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SYMBOL","uuid":"sym-r"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"R"}|',
    '{"type":"PIN","ticket":3,"id":"e7"}||{"partId":"R.1","x":-20,"y":0}|',
    '{"type":"ATTR","ticket":4,"id":"a1"}||{"parentId":"e7","key":"Pin Number","value":"1"}|',
    '{"type":"PIN","ticket":5,"id":"e3"}||{"partId":"R.1","x":20,"y":0}|',
    '{"type":"ATTR","ticket":6,"id":"a2"}||{"parentId":"e3","key":"Pin Number","value":"2"}|',
  ];
  const component = (id, refdes, x) => [
    `{"type":"COMPONENT","ticket":10,"id":"${id}"}||{"partId":"R.1","x":${x},"y":0,"rotation":0,"isMirror":false}|`,
    `{"type":"ATTR","ticket":11,"id":"${id}-d"}||{"parentId":"${id}","key":"Designator","value":"${refdes}"}|`,
    `{"type":"ATTR","ticket":12,"id":"${id}-s"}||{"parentId":"${id}","key":"Symbol","value":"sym-r"}|`,
  ];
  const stub = (wireId, pinX, net) => [
    `{"type":"WIRE","ticket":20,"id":"${wireId}"}||{"zIndex":1}|`,
    `{"type":"LINE","ticket":21,"id":"${wireId}-l"}||{"startX":${pinX},"startY":0,"endX":${pinX + 30},"endY":0,"lineGroup":"${wireId}"}|`,
    `{"type":"ATTR","ticket":22,"id":"${wireId}-n"}||{"parentId":"${wireId}","key":"NET","value":"${net}","x":${pinX + 10},"y":0}|`,
  ];
  const make = (timingNet, ledNet) => [
    ...symbol,
    '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"sch-1"}|',
    '{"type":"META","ticket":2,"id":"META"}||{"title":"P1"}|',
    ...component('c-r7', 'R7', 100),   // 引脚 80 / 120
    ...component('c-led1', 'LED1', 300), // 引脚 280 / 320
    ...component('c-r9', 'R9', 500),  // 引脚 480 / 520（2 脚无导线，NC）
    ...stub('w-timing', 120, timingNet),
    ...stub('w-led', 320, ledNet),
    ...stub('w-r9', 480, 'LED_K'),
    '',
  ].join('\n');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-'));
  const oldFile = path.join(temp, 'a.epru');
  const newFile = path.join(temp, 'b.epru');
  await writeFile(oldFile, make('TIMING', 'LED_K'), 'utf8');
  await writeFile(newFile, make('TIMING_NODE', 'GND'), 'utf8');

  const result = await diffProjects(oldFile, newFile);
  assert.ok(result.items.some(
    (item) => item.category === 'net.renamed' && item.subject === 'TIMING → TIMING_NODE'
      && item.summary.includes('R7.2'),
  ));
  assert.ok(result.items.some(
    (item) => item.category === 'net.rewired' && item.summary.includes('LED1.2 从 LED_K 改接到 GND')
      && item.severity === 'high',
  ));
  // 引脚判定已解释的网络不再重复报标签计数
  assert.ok(!result.items.some((item) => item.category === 'net.label-changed'));

  const { inspectProject } = await import('../src/index.js');
  const inspected = await inspectProject(oldFile);
  assert.equal(inspected.schPinNets['R7.2'], 'TIMING');
  assert.equal(inspected.schPinNets['LED1.2'], 'LED_K');
  assert.ok(inspected.schPinUncertain.some(
    (item) => item.endpoint === 'R9.2' && item.reason === 'no-wire',
  ));
});

test('BOM 导出解析：桌面版 TSV 内容与逗号 CSV 均可读', () => {
  const tsv = 'No.\tQuantity\tComment\tDesignator\tFootprint\tValue\tManufacturer Part\tManufacturer\tSupplier Part\tSupplier\n'
    + '1\t2\t10kΩ\tR6,R8\tR0603\t10kΩ\t0603WAF1002T5E\tUNI-ROYAL\tC25804\tLCSC\n'
    + '2\t1\tKT-0603R\tLED1\tLED-SMD_L1.6-W0.8-R-RD\t\tKT-0603R\tKENTO\tC2286\tLCSC\n';
  const lines = parseBomCsv(tsv);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].designators, ['R6', 'R8']);
  assert.equal(lines[0].quantity, 2);
  assert.equal(lines[0].supplierPart, 'C25804');
  assert.equal(lines[1].value, null);
  const csv = 'Quantity,Designator,Footprint,Value,Supplier Part\n1,"R1,R2",R0603,5.1k,C23186\n';
  assert.deepEqual(parseBomCsv(csv)[0].designators, ['R1', 'R2']);
  assert.throws(() => parseBomCsv(''), /为空/);
  assert.throws(() => parseBomCsv('A\tB\n1\t2\n'), /Designator/);
});

test('BOM 复核：导出 BOM 交叉核对增删行', async () => {
  const side = (bomLines) => ({
    schDrc: { errors: 0, warnings: 0 },
    pcbDrc: { errors: 0, warnings: 0 },
    netlist: { components: 2, nets: {} },
    bom: { lines: bomLines },
  });
  const verification = {
    old: side([
      { quantity: 1, designators: ['R7'], footprint: 'R0603', value: '10k', supplierPart: null },
      { quantity: 1, designators: ['C4'], footprint: 'C0603', value: '100nF', supplierPart: null },
    ]),
    new: side([
      { quantity: 1, designators: ['R7'], footprint: 'R0603', value: '4.7k', supplierPart: null },
      { quantity: 1, designators: ['C4'], footprint: 'C0805', value: '100nF', supplierPart: null },
    ]),
  };
  const result = await diffProjects(base, changed, { verification });
  const bomChecks = result.verification.crossChecks.filter((check) => check.claim.startsWith('BOM'));
  assert.equal(bomChecks.length, 4);
  assert.ok(bomChecks.every((check) => check.status === 'confirmed'));
  assert.equal(result.verification.old.bom.lines.length, 2);
});

test('一键采集：mock MCP 串起 DRC/网表/BOM 并切回旧工程', async () => {
  const calls = [];
  const sideData = (uuid) => ({
    project: uuid,
    projectUuid: uuid,
    schDrc: { errors: 0, warnings: 1, rules: {} },
    pcbDrc: { errors: 0, warnings: 0, groups: {} },
    netlist: { components: 1, nets: { GND: ['R1.2'] } },
    bomCsv: 'Quantity\tDesignator\tFootprint\tValue\tSupplier Part\n1\tR1\tR0603\t10k\tC1\n',
  });
  const fetchImpl = async (url, init) => {
    const payload = JSON.parse(init.body);
    const respond = (result) => ({
      ok: true,
      headers: { get: () => 'mcp-session-1' },
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }),
    });
    if (payload.method === 'initialize') return respond({ serverInfo: { name: 'mock' } });
    if (payload.method === 'notifications/initialized') {
      return { ok: true, headers: { get: () => null }, text: async () => '' };
    }
    const { path: cliPath, input } = payload.params.arguments;
    calls.push(cliPath);
    let data;
    if (cliPath === 'session.list') {
      data = [{ sessionId: 's1', status: 'alive', origin: 'user' }];
    } else if (input.code.includes('getBomFile')) {
      data = sideData(input.args.projectUuid);
    } else {
      data = true;
    }
    return respond({ content: [{ type: 'text', text: JSON.stringify({ ok: true, path: cliPath, data }) }] });
  };
  const verification = await collectVerification({ oldUuid: 'old-uuid', newUuid: 'new-uuid', fetchImpl });
  assert.equal(verification.old.bom.lines[0].designators[0], 'R1');
  assert.equal(verification.new.projectUuid, 'new-uuid');
  assert.deepEqual(calls, ['session.list', 'invoke', 'invoke', 'invoke']);
});

test('导出工程 zip 中提取 .epru 条目', async () => {
  const { deflateRawSync } = await import('node:zlib');
  const content = Buffer.from('{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"}|\n', 'utf8');
  const compressed = deflateRawSync(content);
  const name = Buffer.from('Demo.epru', 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  eocd.writeUInt32LE(local.length + name.length + compressed.length, 16);
  const zip = Buffer.concat([local, name, compressed, central, name, eocd]);
  const extracted = extractEpruFromEpro2(zip);
  assert.equal(extracted.name, 'Demo.epru');
  assert.equal(extracted.content.toString('utf8'), content.toString('utf8'));
  assert.throws(() => extractEpruFromEpro2(Buffer.from('not a zip')), /zip/);
});

test('配置：init 写入后可向上查找，基线快照可回读', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lens-config-'));
  const sub = path.join(dir, 'a', 'b');
  await import('node:fs/promises').then((fs) => fs.mkdir(sub, { recursive: true }));
  const config = defaultConfig({ projectUuid: 'uuid-1', projectName: 'Demo' });
  await saveConfig(dir, config);
  await saveBaseline(dir, config, {
    epruContent: Buffer.from('baseline'),
    side: { projectUuid: 'uuid-1', schDrc: { errors: 0, warnings: 0 } },
  });
  const found = await findConfig(sub);
  assert.equal(found.dir, dir);
  assert.equal(found.config.projectUuid, 'uuid-1');
  const baseline = await loadBaselineVerification(dir, found.config);
  assert.equal(baseline.side.projectUuid, 'uuid-1');
  assert.throws(() => parseConfig('not json'), /合法 JSON/);
  assert.throws(() => parseConfig('{}'), /projectUuid/);
  assert.equal(await findConfig(os.tmpdir()), null);
});

test('自动发现当前工程与单工程采集（mock MCP）', async () => {
  const fetchImpl = async (url, init) => {
    const payload = JSON.parse(init.body);
    const respond = (result) => ({
      ok: true,
      headers: { get: () => 'mcp-session-1' },
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }),
    });
    if (payload.method === 'initialize') return respond({ serverInfo: { name: 'mock' } });
    if (payload.method === 'notifications/initialized') {
      return { ok: true, headers: { get: () => null }, text: async () => '' };
    }
    const { path: cliPath, input } = payload.params.arguments;
    let data;
    if (cliPath === 'session.list') data = [{ sessionId: 's1', status: 'alive', origin: 'user' }];
    else if (input.code.includes('getCurrentProjectInfo') && !input.code.includes('openProject')) {
      data = { projectUuid: 'uuid-9', projectName: 'Demo' };
    } else if (input.code.includes('getProjectFile')) {
      const bytes = Buffer.from('fake-epro2');
      data = { fileName: 'Demo.epro2', size: bytes.length, base64Length: bytes.toString('base64').length };
    } else if (input.code.includes('__lensExport')) {
      const b64 = Buffer.from('fake-epro2').toString('base64');
      data = { offset: 0, chunk: b64.slice(input.args.offset, input.args.offset + input.args.length), total: b64.length };
    } else if (input.code.includes('getBomFile')) {
      data = {
        project: 'Demo', projectUuid: input.args.projectUuid,
        schDrc: { errors: 0, warnings: 0, rules: {} },
        pcbDrc: { errors: 0, warnings: 0, groups: {} },
        netlist: { components: 0, nets: {} },
        bomCsv: 'Quantity\tDesignator\tFootprint\tValue\n1\tR1\tR0603\t10k\n',
      };
    } else data = true;
    return respond({ content: [{ type: 'text', text: JSON.stringify({ ok: true, path: cliPath, data }) }] });
  };
  const discovered = await discoverCurrentProject({ fetchImpl });
  assert.equal(discovered.projectUuid, 'uuid-9');
  const single = await collectSingle({ projectUuid: 'uuid-9', fetchImpl });
  assert.equal(single.side.projectUuid, 'uuid-9');
  assert.equal(single.export.buffer.toString(), 'fake-epro2');
});

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveGitDiffArgs, resolveGitReview, diffProjects as diffProjectsGit } from '../src/index.js';

const execFileAsync = promisify(execFile);
async function gitIn(cwd, ...args) {
  await execFileAsync('git', args, { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
}
async function makeGitRepo() {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-git-'));
  await gitIn(temp, 'init', '-q');
  await gitIn(temp, 'config', 'user.email', 'test@example.com');
  await gitIn(temp, 'config', 'user.name', 'Test');
  await cp(base, path.join(temp, 'board'), { recursive: true });
  await gitIn(temp, 'add', '-A');
  await gitIn(temp, 'commit', '-qm', 'base');
  await cp(changed, path.join(temp, 'board'), { recursive: true, force: true });
  await gitIn(temp, 'add', '-A');
  await gitIn(temp, 'commit', '-qm', 'changed');
  return temp;
}

test('Git 联动：diff 两个 ref 自动发现仓库内工程', async () => {
  const repo = await makeGitRepo();
  const gitDiff = await resolveGitDiffArgs('HEAD~1', 'HEAD', { cwd: repo });
  assert.ok(gitDiff);
  try {
    const result = await diffProjectsGit(gitDiff.oldPath, gitDiff.newPath);
    assert.ok(result.summary.total > 0);
    assert.ok(result.items.some((item) => item.summary.includes('R7')));
  } finally {
    await gitDiff.cleanup();
  }
  const spec = await resolveGitDiffArgs('HEAD~1:board', 'HEAD:board', { cwd: repo });
  assert.ok(spec);
  await spec.cleanup();
  await assert.rejects(
    () => resolveGitDiffArgs('nope:board', 'HEAD:board', { cwd: repo }),
    /git ref 不存在/,
  );
  await assert.rejects(
    () => resolveGitDiffArgs('HEAD~1', 'HEAD', { cwd: repo, project: 'missing' }),
    /没有路径/,
  );
});

test('Git 联动：review 比 HEAD 与工作区', async () => {
  const repo = await makeGitRepo();
  await cp(base, path.join(repo, 'board'), { recursive: true, force: true });
  const review = await resolveGitReview({ cwd: repo });
  try {
    assert.equal(review.projectPath, 'board');
    const result = await diffProjectsGit(review.oldPath, review.newPath);
    assert.ok(result.summary.total > 0);
  } finally {
    await review.cleanup();
  }
});

import { EventEmitter } from 'node:events';
import { ensureMcpReachable } from '../src/index.js';

function fakeChild({ fail = null } = {}) {
  const child = new EventEmitter();
  child.unref = () => { child.unreffed = true; };
  queueMicrotask(() => child.emit(fail ? 'error' : 'spawn', fail ?? undefined));
  return child;
}

test('MCP 自动拉起：已在跑不重复拉起，连不上时 spawn 并轮询', async () => {
  let spawns = 0;
  const up = await ensureMcpReachable({
    fetchImpl: async () => ({ ok: true }),
    spawnImpl: () => { spawns += 1; return fakeChild(); },
  });
  assert.equal(up.autostarted, false);
  assert.equal(spawns, 0);

  let reachable = false;
  const spawned = [];
  const started = await ensureMcpReachable({
    mcpUrl: 'http://127.0.0.1:4040/',
    fetchImpl: async () => { if (!reachable) throw new Error('ECONNREFUSED'); return { ok: true }; },
    spawnImpl: (command, args, opts) => {
      spawned.push({ command, args, opts });
      reachable = true;
      return fakeChild();
    },
    pollMs: 1,
  });
  assert.equal(started.autostarted, true);
  assert.equal(started.command, 'lceda-pro');
  assert.deepEqual(spawned[0].args, ['--mcp', 'http', '--port', '4040']);
  assert.equal(spawned[0].opts.detached, true);
});

test('MCP 自动拉起：lceda-pro 不存在时 fallback easyeda-pro，全失败明确报错', async () => {
  let reachable = false;
  const enoent = Object.assign(new Error('spawn lceda-pro ENOENT'), { code: 'ENOENT' });
  const started = await ensureMcpReachable({
    fetchImpl: async () => { if (!reachable) throw new Error('down'); return { ok: true }; },
    spawnImpl: (command) => {
      if (command === 'lceda-pro') return fakeChild({ fail: enoent });
      reachable = true;
      return fakeChild();
    },
    pollMs: 1,
  });
  assert.equal(started.command, 'easyeda-pro');

  await assert.rejects(
    ensureMcpReachable({
      fetchImpl: async () => { throw new Error('down'); },
      spawnImpl: () => fakeChild({ fail: enoent }),
      pollMs: 1,
    }),
    /自动拉起 MCP 失败.*手动启动 lceda-pro --mcp http --port 3030/,
  );
  await assert.rejects(
    ensureMcpReachable({
      autostart: false,
      fetchImpl: async () => { throw new Error('down'); },
      spawnImpl: () => { throw new Error('不该 spawn'); },
    }),
    /连不上.*lceda-pro --mcp http --port 3030/,
  );
  await assert.rejects(
    ensureMcpReachable({
      mcpUrl: 'https://example.ts.net/',
      fetchImpl: async () => { throw new Error('down'); },
      spawnImpl: () => { throw new Error('不该 spawn'); },
    }),
    /非本机地址无法自动拉起/,
  );
});

import { renderHtml } from '../src/index.js';

test('HTML 高亮报告：左清单右板图，增删移改标记齐全', async () => {
  const result = await diffProjects(base, changed);
  assert.ok(result.board.old.components.length > 0);
  assert.ok(result.board.new.components.length > 0);
  const html = renderHtml(result);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<svg viewBox=/);
  // 移动箭头（C4）、删除打叉（D1）、改动高亮（R7/C4）
  assert.match(html, /class="move-arrow" data-refdes="C4"/);
  assert.match(html, /state-removed" data-refdes="D1"/);
  assert.match(html, /state-(changed|moved)" data-refdes="R7"/);
  // 清单条目可点击闪烁，且不引用外部资源
  assert.match(html, /class="item severity-\w+ on-board" data-refdes="C4"/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.match(html, /复核清单/);
});

import { renderMarkdown } from '../src/index.js';

test('重复项合并与报告分组：同一改动只报一条，按类/器件分组', async () => {
  const result = await diffProjects(base, changed);
  // 改名双检出、原理图/PCB 同器件、BOM 影子合并后 15 → 8
  assert.equal(result.summary.total, 8);
  assert.equal(result.items.filter((item) => item.category === 'net.renamed').length, 1);
  assert.equal(result.items.filter((item) => item.category === 'component.changed' && item.subject === 'C4').length, 1);
  const markdown = renderMarkdown(result);
  assert.match(markdown, /### 器件与 PCB 布局（\d+ 项）/);
  assert.match(markdown, /### 网络变化（\d+ 项）/);
  assert.match(markdown, /#### C4（\d+ 项）/);
  const html = renderHtml(result);
  assert.match(html, /<details class="group"/);
  assert.match(html, /器件与 PCB 布局（\d+ 项）/);
  assert.match(html, /<details class="subgroup"/);
});

import { createGuiServer } from '../src/index.js';

test('本地网页 GUI：页面/状态/token/按钮动作/报告', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'eprj3-lens-gui-'));
  const calls = [];
  const runCommand = async (args) => {
    calls.push(args);
    const outIndex = args.indexOf('--out');
    if (outIndex !== -1) await writeFile(args[outIndex + 1], '<!DOCTYPE html><title>报告</title>');
    return { ok: true, output: '完成', error: null };
  };
  const server = createGuiServer({ cwd: temp, runCommand });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await (await fetch(`${baseUrl}/`)).text();
    assert.match(page, /首次：存基线/);
    assert.match(page, /评审当前版/);
    assert.match(page, /更新基线/);
    const token = page.match(/const token = "([0-9a-f]+)"/)[1];

    let status = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.equal(status.initialized, false);

    // 无 token 的 POST 被拒（防其他网站借浏览器发请求）
    const denied = await fetch(`${baseUrl}/api/init`, { method: 'POST', body: '{}' });
    assert.equal(denied.status, 403);
    assert.equal(calls.length, 0);

    // 没基线时 review 直接报错，不跑命令
    const early = await fetch(`${baseUrl}/api/review`, {
      method: 'POST', headers: { 'x-lens-token': token }, body: '{}',
    });
    assert.equal(early.status, 500);
    assert.match((await early.json()).error, /先点「首次：存基线」/);

    // init 按钮透传 --force
    const init = await fetch(`${baseUrl}/api/init`, {
      method: 'POST', headers: { 'x-lens-token': token }, body: JSON.stringify({ force: true }),
    });
    assert.equal(init.status, 200);
    assert.deepEqual(calls.at(-1), ['init', '--force']);

    // 有配置后 review 生成 HTML 报告并可经 /report 呈现
    await saveConfig(temp, defaultConfig({ projectUuid: 'uuid-1', projectName: '演示工程' }));
    status = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.equal(status.initialized, true);
    assert.equal(status.projectName, '演示工程');
    const review = await fetch(`${baseUrl}/api/review`, {
      method: 'POST', headers: { 'x-lens-token': token }, body: '{}',
    });
    assert.equal(review.status, 200);
    assert.deepEqual(calls.at(-1).slice(0, 3), ['review', '--format', 'html']);
    const report = await (await fetch(`${baseUrl}/report`)).text();
    assert.match(report, /<title>报告<\/title>/);

    const snapshot = await fetch(`${baseUrl}/api/snapshot`, {
      method: 'POST', headers: { 'x-lens-token': token }, body: '{}',
    });
    assert.equal(snapshot.status, 200);
    assert.deepEqual(calls.at(-1), ['snapshot']);
  } finally {
    server.close();
  }
});
