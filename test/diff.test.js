import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { diffProjects, ProjectParseError } from '../src/index.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const base = path.join(root, '..', 'examples', 'base');
const changed = path.join(root, '..', 'examples', 'changed');

test('识别器件、BOM、网络和 PCB 语义变化', async () => {
  const result = await diffProjects(base, changed);
  const categories = new Set(result.items.map((item) => item.category));

  assert.ok(categories.has('component.changed'));
  assert.ok(categories.has('bom.added'));
  assert.ok(categories.has('bom.removed'));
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
  assert.ok(result.items.some((item) => item.summary.includes('原理图器件 C4') && item.summary.includes('0603 → 0805')));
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
  const labelItems = result.items.filter((item) => item.category === 'net.label-changed');
  assert.ok(labelItems.some((item) => item.subject === 'TIMING' && item.summary.includes('2 变为 0')));
  assert.ok(labelItems.some((item) => item.subject === 'TIMING_NODE' && item.summary.includes('0 变为 2')));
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
