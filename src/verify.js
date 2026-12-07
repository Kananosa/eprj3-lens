// EDA CLI 复核结果接入：复核数据由嘉立创EDA桌面版 CLI（或 MCP invoke）
// 在真实工程上运行 DRC / 导出网表后生成 JSON，Lens 只做校验与交叉核对，
// 不自行编造复核结论。没有复核文件时报告仍标 not-run。

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDrc(raw, label) {
  if (!isObject(raw)) throw new Error(`复核文件缺少 ${label} DRC 结果`);
  const errors = raw.errors;
  const warnings = raw.warnings ?? 0;
  if (!Number.isInteger(errors) || errors < 0 || !Number.isInteger(warnings) || warnings < 0) {
    throw new Error(`复核文件 ${label} DRC 的 errors/warnings 必须是非负整数`);
  }
  return {
    errors,
    warnings,
    ...(isObject(raw.rules) ? { rules: raw.rules } : {}),
    ...(isObject(raw.groups) ? { groups: raw.groups } : {}),
  };
}

function normalizeSide(raw, label) {
  if (!isObject(raw)) throw new Error(`复核文件缺少 ${label} 工程复核数据`);
  const nets = raw.netlist?.nets;
  if (!isObject(nets)) throw new Error(`复核文件缺少 ${label} 工程网表（netlist.nets）`);
  const normalizedNets = {};
  for (const [name, endpoints] of Object.entries(nets)) {
    if (!Array.isArray(endpoints) || endpoints.some((endpoint) => typeof endpoint !== 'string')) {
      throw new Error(`复核文件 ${label} 网表网络 ${name} 的端点必须是字符串数组`);
    }
    normalizedNets[name] = [...endpoints].sort();
  }
  return {
    project: raw.project ?? null,
    projectUuid: raw.projectUuid ?? null,
    schDrc: normalizeDrc(raw.schDrc, `${label} 原理图`),
    pcbDrc: normalizeDrc(raw.pcbDrc, `${label} PCB`),
    netlist: {
      components: Number.isInteger(raw.netlist.components) ? raw.netlist.components : null,
      nets: normalizedNets,
    },
  };
}

export function normalizeVerification(raw) {
  if (!isObject(raw)) throw new Error('复核文件必须是 JSON 对象');
  return {
    schemaVersion: 1,
    source: typeof raw.source === 'string' ? raw.source : '嘉立创EDA CLI',
    checkedAt: typeof raw.checkedAt === 'string' ? raw.checkedAt : null,
    old: normalizeSide(raw.old, '旧'),
    new: normalizeSide(raw.new, '新'),
  };
}

function sameEndpoints(a, b) {
  return a.length === b.length && a.every((endpoint, index) => endpoint === b[index]);
}

// 用两版网表交叉核对 Diff 检出的网络变化，给出可核验结论。
export function crossCheckNets(items, verification) {
  const oldNets = verification.old.netlist.nets;
  const newNets = verification.new.netlist.nets;
  const checks = [];

  for (const item of items) {
    if (item.category === 'net.renamed') {
      const [before, after] = item.subject.split(' → ');
      const confirmed = oldNets[before] && newNets[after]
        && sameEndpoints(oldNets[before], newNets[after]) && !newNets[before];
      checks.push({
        itemId: item.id,
        claim: `网络 ${before} 改名为 ${after}`,
        status: confirmed ? 'confirmed' : 'contradicted',
        evidence: confirmed
          ? `网表中 ${after} 端点与旧版 ${before} 完全一致（${newNets[after].join(', ')}），且新版无 ${before}`
          : '网表端点与改名结论不一致，请人工核对',
      });
    } else if (item.category === 'net.label-changed' || item.category === 'net.rewired') {
      const name = item.subject;
      const before = oldNets[name];
      const after = newNets[name];
      if (before && !after) {
        const renamedTo = Object.keys(newNets).find(
          (candidate) => !oldNets[candidate] && sameEndpoints(before, newNets[candidate]),
        );
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 在新版网表中消失`,
          status: renamedTo ? 'confirmed' : 'unverified',
          evidence: renamedTo
            ? `新版网表新增 ${renamedTo}，端点与旧版 ${name} 完全一致（${before.join(', ')}），确认为改名`
            : `新版网表无端点一致的新网络，${name} 可能被删除或拆分，请人工核对`,
        });
      } else if (!before && after) {
        const renamedFrom = Object.keys(oldNets).find(
          (candidate) => !newNets[candidate] && sameEndpoints(oldNets[candidate], after),
        );
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 在新版网表中出现`,
          status: renamedFrom ? 'confirmed' : 'unverified',
          evidence: renamedFrom
            ? `端点与旧版 ${renamedFrom} 完全一致（${after.join(', ')}），确认为 ${renamedFrom} 改名而来`
            : `旧版网表无端点一致的网络，${name} 可能为新增或拆分结果，请人工核对`,
        });
      } else if (before && after && !sameEndpoints(before, after)) {
        const movedOut = before.filter((endpoint) => !after.includes(endpoint));
        const movedIn = after.filter((endpoint) => !before.includes(endpoint));
        const destinations = movedOut.map((endpoint) => {
          const dest = Object.keys(newNets).find((candidate) => newNets[candidate].includes(endpoint));
          return dest ? `${endpoint} → ${dest}` : `${endpoint} → (无)`;
        });
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 连接关系变化`,
          status: 'confirmed',
          evidence: `网表确认：移出 ${destinations.join(', ') || '(无)'}；移入 ${movedIn.join(', ') || '(无)'}；端点 ${before.length} → ${after.length}`,
        });
      } else if (before && after) {
        // Diff 检出的是 PCB 侧端点变化时，原理图网表不变是预期结果，不算矛盾
        checks.push({
          itemId: item.id,
          claim: `网络 ${name} 变化`,
          status: 'unverified',
          evidence: '两版原理图网表中该网络端点完全一致；变化在 PCB 侧（或尚未同步到原理图），请结合 PCB DRC 人工核对',
        });
      }
    }
  }
  return checks;
}

export function applyVerification(result, rawVerification) {
  const verification = normalizeVerification(rawVerification);
  const crossChecks = crossCheckNets(result.items, verification);
  result.verification = {
    status: 'done',
    source: verification.source,
    checkedAt: verification.checkedAt,
    old: verification.old,
    new: verification.new,
    crossChecks,
    note: '复核数据来自嘉立创EDA CLI 在真实工程上的 DRC 与网表导出；交叉核对结论由 Lens 对比两版网表端点得出。',
  };
  return result;
}
