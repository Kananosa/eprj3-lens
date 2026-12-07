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
