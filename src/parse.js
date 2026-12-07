import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const RECORD_EXTENSIONS = new Map([
  ['.esch2', 'schematic'],
  ['.epcb2', 'pcb'],
  ['.epan2', 'panel'],
  ['.ecfg', 'config'],
  ['.evar', 'variant'],
]);

export class ProjectParseError extends Error {
  constructor(errors) {
    super(`工程解析失败，共 ${errors.length} 个错误`);
    this.name = 'ProjectParseError';
    this.errors = errors;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function parseRecordLine(line, file, lineNumber) {
  const text = line.trim();
  if (!text) return null;

  const separator = text.indexOf('||');
  try {
    if (separator === -1) {
      const payload = JSON.parse(text.replace(/\|$/, ''));
      if (!isObject(payload) || typeof payload.type !== 'string') {
        throw new Error('记录缺少 type 字段');
      }
      return {
        type: payload.type,
        id: payload.id ?? null,
        ticket: Number.isFinite(payload.ticket) ? payload.ticket : null,
        payload,
        file,
        line: lineNumber,
      };
    }

    const outer = JSON.parse(text.slice(0, separator));
    let innerText = text.slice(separator + 2);
    if (innerText.endsWith('|')) innerText = innerText.slice(0, -1);
    const payload = innerText === '' ? '' : JSON.parse(innerText);

    if (!isObject(outer) || typeof outer.type !== 'string') {
      throw new Error('记录外层缺少 type 字段');
    }
    if (payload !== '' && !isObject(payload)) {
      throw new Error('记录内层不是对象');
    }
    return {
      type: outer.type,
      id: outer.id ?? payload?.id ?? null,
      ticket: Number.isFinite(outer.ticket) ? outer.ticket : null,
      payload,
      file,
      line: lineNumber,
    };
  } catch (error) {
    return {
      error: {
        code: 'INVALID_RECORD',
        file,
        line: lineNumber,
        message: error.message,
      },
    };
  }
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function resolveProjectRoot(inputPath) {
  const absolute = path.resolve(inputPath);
  const info = await stat(absolute);
  if (info.isFile()) {
    const ext = path.extname(absolute).toLowerCase();
    if (ext !== '.eprj3' && ext !== '.epru') {
      throw new ProjectParseError([{
        code: 'INVALID_PROJECT_PATH',
        file: absolute,
        line: null,
        message: '文件路径必须指向 .eprj3 工程索引或 .epru 工程文件',
      }]);
    }
    return { root: path.dirname(absolute), indexFile: absolute };
  }

  const entries = await readdir(absolute, { withFileTypes: true });
  let indexes = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.eprj3'))
    .map((entry) => path.join(absolute, entry.name))
    .sort();
  if (indexes.length === 0) {
    // .epro2 解压目录：全部文档记录在一个 .epru 文件里
    indexes = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.epru'))
      .map((entry) => path.join(absolute, entry.name))
      .sort();
  }
  if (indexes.length === 0) {
    throw new ProjectParseError([{
      code: 'MISSING_PROJECT_INDEX',
      file: absolute,
      line: null,
      message: '工程目录中没有 .eprj3 索引文件',
    }]);
  }
  if (indexes.length > 1) {
    throw new ProjectParseError([{
      code: 'AMBIGUOUS_PROJECT_INDEX',
      file: absolute,
      line: null,
      message: `工程目录中有多个 .eprj3 索引文件：${indexes.map((file) => path.basename(file)).join(', ')}`,
    }]);
  }
  return { root: absolute, indexFile: indexes[0] };
}

function documentKind(relativePath, docType) {
  if (docType === 'SCH_PAGE') return 'schematic';
  if (docType === 'PCB') return 'pcb';
  if (docType === 'PANEL') return 'panel';
  if (['SYMBOL', 'DEVICE', 'FOOTPRINT', 'BLOB'].includes(docType)) return 'library';
  const ext = path.extname(relativePath).toLowerCase();
  if (RECORD_EXTENSIONS.has(ext)) return RECORD_EXTENSIONS.get(ext);
  const first = relativePath.split(path.sep)[0];
  if (first === 'sch') return 'schematic';
  if (first === 'pcb') return 'pcb';
  if (first === 'panel') return 'panel';
  return 'other';
}

function normalizeRecords(records, errors) {
  const byKey = new Map();
  let deleted = false;

  for (const record of records) {
    if (record.type === 'DELETE_DOC') {
      deleted = true;
      continue;
    }
    const key = `${record.type}\u0000${record.id ?? `line:${record.line}`}`;
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, record);
      continue;
    }

    const previousTicket = previous.ticket ?? -Infinity;
    const ticket = record.ticket ?? -Infinity;
    if (ticket > previousTicket) {
      byKey.set(key, record);
    } else if (ticket === previousTicket && stableStringify(previous.payload) !== stableStringify(record.payload)) {
      errors.push({
        code: 'CONFLICTING_RECORD',
        file: record.file,
        line: record.line,
        message: `${record.type}/${record.id ?? '(no id)'} 在相同 ticket=${record.ticket} 下有冲突内容，首次出现于第 ${previous.line} 行`,
      });
    }
  }

  return {
    deleted,
    records: [...byKey.values()].filter((record) => record.payload !== ''),
  };
}

export async function parseProject(inputPath) {
  const { root, indexFile } = await resolveProjectRoot(inputPath);
  const files = await walk(root);
  const errors = [];
  const warnings = [];
  const documents = [];

  for (const file of files) {
    const relativePath = path.relative(root, file);
    const ext = path.extname(file).toLowerCase();
    const isEpru = ext === '.epru';
    if (file === indexFile && !isEpru) continue;
    // .epru 是整工程文件，只解析选定的那一个，不能把同目录其他工程也算进来
    if (isEpru && file !== indexFile) continue;
    if (!RECORD_EXTENSIONS.has(ext) && !isEpru) continue;

    const text = await readFile(file, 'utf8');
    const rawRecords = [];
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      const parsed = parseRecordLine(line, relativePath, index + 1);
      if (!parsed) return;
      if (parsed.error) errors.push(parsed.error);
      else rawRecords.push(parsed);
    });

    const segments = [];
    let current = null;
    for (const record of rawRecords) {
      if (record.type === 'DOCHEAD' || current === null) {
        current = [];
        segments.push(current);
      }
      current.push(record);
    }

    // DOCHEAD 之前的记录（如被重排到文件头的 META）属于第一个文档，
    // 不能自成一个片段，否则文档路径变化会让同一器件被误报为增删。
    if (segments.length > 1 && !segments[0].some((record) => record.type === 'DOCHEAD')) {
      segments[1] = [...segments[0], ...segments[1]];
      segments.shift();
    }

    segments.forEach((segment, segmentIndex) => {
      const normalized = normalizeRecords(segment, errors);
      if (normalized.deleted) return;
      const head = normalized.records.find((record) => record.type === 'DOCHEAD');
      const meta = normalized.records.find((record) => record.type === 'META');
      const docType = head?.payload?.docType ?? null;
      documents.push({
        path: segments.length > 1 ? `${relativePath}#${segmentIndex + 1}` : relativePath,
        sourcePath: relativePath,
        kind: documentKind(relativePath, docType),
        title: meta?.payload?.title ?? path.basename(file, ext),
        docType,
        uuid: head?.payload?.uuid ?? null,
        meta: meta?.payload ?? null,
        records: normalized.records,
      });
    });
  }

  if (documents.length === 0) {
    warnings.push({
      code: 'NO_DESIGN_DOCUMENTS',
      file: path.relative(root, indexFile),
      line: null,
      message: '没有找到原理图、PCB 或拼板文档',
    });
  }
  if (errors.length > 0) throw new ProjectParseError(errors);

  return {
    root,
    name: path.basename(indexFile, '.eprj3'),
    indexFile: path.relative(root, indexFile),
    documents: documents.sort((a, b) => a.path.localeCompare(b.path)),
    warnings,
  };
}
