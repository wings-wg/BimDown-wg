import { isDeepStrictEqual } from 'node:util';

type PointSource = 'paired' | 'wallOffset' | 'calculation' | 'insertion';

function validatePoints(entry: any, field: string, table: string) {
  const check = entry?.pointCheck;
  if (entry?.status !== 'observed') {
    if (check !== undefined) throw new Error('无空间目标时不能携带点位');
    return;
  }
  if (check?.status === 'unavailable' || check?.status === 'extraction-failed') {
    if ('samples' in check || 'source' in check) throw new Error('无可用点位时不能携带样本');
    return;
  }
  const source: PointSource = check?.source;
  if (check?.status !== 'observed' || !['paired', 'wallOffset', 'calculation', 'insertion'].includes(source) ||
      (['fromRoom', 'toRoom'].includes(field) && source !== 'paired' && source !== 'wallOffset') ||
      (['door', 'window'].includes(table) && source === 'insertion') ||
      !Array.isArray(check.samples) || check.samples.length !== (source === 'paired' || source === 'wallOffset' ? 2 : 1))
    throw new Error('空间点位来源或数量无效');
  for (const sample of check.samples) {
    if (typeof sample?.inside !== 'boolean' || !Array.isArray(sample.xyzFeet) ||
        sample.xyzFeet.length !== 3 || !sample.xyzFeet.every(Number.isFinite))
      throw new Error('空间点位坐标或包含结果无效');
  }
  return source;
}

const valid = (id: unknown): id is string => typeof id === 'string' && !!id.trim();

/** One registry per document placement. Check the whole snapshot before allocating any review IDs. */
export function nativeIdentities(manifest: any, text: string) {
  const roles = new Map<string, string>();
  const rows = new Map<string, string>();
  const reverse = new Map<string, Set<string>>();
  const phaseOrder = new Map<string, number>();
  const outcomes = () => ({ anyInside: 0, allOutside: 0 });
  const pointChecks = { paired: outcomes(), wallOffset: outcomes(), calculation: outcomes(), insertion: outcomes(), unavailable: 0, failed: 0 };
  const phaseChecks = { active: 0, inactive: 0, failed: 0, failedReferences: 0 };
  const fields = ['room', 'fromRoom', 'toRoom', 'space'];
  const targets = new Set<string>();
  function claim(id: unknown, role: string) {
    if (!valid(id) || (roles.has(id) && roles.get(id) !== role))
      throw new Error('原生身份冲突或引用无效（阶段、分组、装配、类型、族、房间或空间）');
    roles.set(id, role);
  }
  if (manifest.version >= 17) {
    if (!Array.isArray(manifest.phaseOrder) || !manifest.members || typeof manifest.members !== 'object' ||
        Array.isArray(manifest.members)) throw new Error('缺少阶段或成员目录');
    for (const id of manifest.phaseOrder) {
      claim(id, 'phase');
      if (phaseOrder.has(id)) throw new Error('阶段身份重复');
      phaseOrder.set(id, phaseOrder.size);
    }
    for (const [id, members] of Object.entries(manifest.members)) {
      if (!valid(id) || !Array.isArray(members) || !members.every(valid) || members.includes(id) ||
          !members.length || new Set(members).size !== members.length) throw new Error('分组或装配成员无效');
      reverse.set(id, new Set(members));
    }
  }
  const spatial = new Map<string, string>();
  if (manifest.version >= 18) {
    const catalog = manifest.spatialTargets;
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) throw new Error('缺少空间目标目录');
    for (const [id, target] of Object.entries<any>(catalog)) {
      if (!['room', 'mep-space'].includes(target?.kind) || typeof target.name !== 'string')
        throw new Error('空间目标类别或名称无效');
      claim(id, target.kind);
      spatial.set(id, target.name);
    }
  }
  const forward = new Map<string, Set<string>>();
  const objects = new Map<string, any>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const id = row.revitUniqueId, table = row.object?.table;
    if (!valid(id) || !valid(table) || rows.has(id)) throw new Error('对象身份重复或无效');
    rows.set(id, table);
    if (manifest.version < 12) continue;
    claim(id, table === 'space' ? 'room' : 'element');
    if (row.status !== 'observed' || row.origin !== 'element') continue;
    objects.set(id, row.membership);
    const lifecycle = row.lifecycle;
    const created = lifecycle?.phaseCreated, demolished = lifecycle?.phaseDemolished;
    for (const phase of [created, demolished]) {
      if (phase?.status !== 'observed') continue;
      claim(phase.revitUniqueId, 'phase');
      if (manifest.version >= 17 && !phaseOrder.has(phase.revitUniqueId)) throw new Error('阶段不在文档阶段目录');
    }
    if (created?.status === 'observed' && demolished?.status === 'observed' &&
        phaseOrder.get(created.revitUniqueId)! > phaseOrder.get(demolished.revitUniqueId)!)
      throw new Error('拆除阶段早于创建阶段');
    const option = lifecycle?.designOption;
    if (option?.status === 'observed') claim(option.revitUniqueId, 'option');
    for (const role of ['group', 'assembly']) {
      const entry = row.membership?.[role];
      if (entry?.status !== 'observed') continue;
      const owner = entry.revitUniqueId;
      claim(owner, role);
      const members = reverse.get(owner);
      if (manifest.version >= 17 && (!members?.has(id) || members.size !== entry.memberCount))
        throw new Error('分组或装配反向成员不一致');
      if (!forward.has(owner)) forward.set(owner, new Set());
      forward.get(owner)!.add(id);
      if (entry.memberCount !== undefined && forward.get(owner)!.size > entry.memberCount)
        throw new Error('分组或装配成员超过声明数量');
    }
    if (row.relations?.instanceOf != null) claim(row.relations.instanceOf, 'type');
    if (row.typeIdentity?.status === 'observed') {
      if (row.typeIdentity.revitUniqueId !== row.relations?.instanceOf) throw new Error('类型身份与 instanceOf 关系不一致');
      const family = row.typeIdentity.family;
      if (family?.status === 'observed') claim(family.revitUniqueId, 'family');
    }
    const containment = row.containment;
    if (containment?.status !== 'evaluated') {
      if (manifest.version >= 19 && containment?.phases !== undefined) throw new Error('不适用归属携带阶段记录');
      continue;
    }
    const phase = containment.phase;
    if (phase?.status === 'observed' && (created?.status !== 'observed' || created.revitUniqueId !== phase.revitUniqueId))
      throw new Error('归属阶段与创建阶段冲突');
    const checkTarget = (field: string, entry: any) => {
      claim(entry.revitUniqueId, field === 'space' ? 'mep-space' : 'room');
      if (manifest.version >= 18 && (!spatial.has(entry.revitUniqueId) || spatial.get(entry.revitUniqueId) !== entry.name))
        throw new Error('空间目标缺失或名称不一致');
      targets.add(entry.revitUniqueId);
    };
    for (const field of fields) {
      const entry = containment[field];
      if (manifest.version >= 20) validatePoints(entry, field, table);
      if (phase?.status !== 'observed' && entry?.status !== 'extraction-failed') throw new Error('缺少归属阶段');
      if (entry?.status === 'observed') checkTarget(field, entry);
    }
    if (manifest.version < 19) continue;
    const samples = containment.phases;
    if (!Array.isArray(samples) || samples.length !== phaseOrder.size) throw new Error('归属阶段记录不完整');
    const start = phaseOrder.get(created?.revitUniqueId);
    const end = demolished?.status === 'none' ? Infinity : phaseOrder.get(demolished?.revitUniqueId);
    for (const [i, sample] of samples.entries()) {
      if (phaseOrder.get(sample?.phaseId) !== i) throw new Error('归属阶段顺序不一致');
      const status = sample.status;
      if (status !== 'extraction-failed' && start !== undefined && end !== undefined) {
        const expected = i === start ? (i === end ? 'Temporary' : 'New')
          : i > start && i < end ? 'Existing' : 'not-applicable';
        if (status !== expected) throw new Error('归属阶段与构件生命周期不一致');
      }
      if (status === 'not-applicable' || status === 'extraction-failed') {
        if (fields.some(field => field in sample)) throw new Error('无效阶段携带空间引用');
        if (status === 'extraction-failed') phaseChecks.failed++;
        else phaseChecks.inactive++;
        continue;
      }
      if (!['New', 'Existing', 'Temporary'].includes(status)) throw new Error('归属阶段状态无效');
      phaseChecks.active++;
      for (const field of fields) {
        const entry = sample[field];
        if (manifest.version >= 20) {
          const source = validatePoints(entry, field, table);
          if (sample.phaseId === phase?.revitUniqueId && !isDeepStrictEqual(entry?.pointCheck, containment[field]?.pointCheck))
            throw new Error('创建阶段点位不一致');
          if (source) {
            const hit = entry.pointCheck.samples.some((sample: { inside: boolean }) => sample.inside);
            pointChecks[source][hit ? 'anyInside' : 'allOutside']++;
          } else if (entry?.pointCheck?.status === 'unavailable') pointChecks.unavailable++;
          else if (entry?.pointCheck?.status === 'extraction-failed') pointChecks.failed++;
        }
        if (!['observed', 'none', 'extraction-failed'].includes(entry?.status)) throw new Error('阶段空间引用无效');
        if (entry.status === 'observed') checkTarget(field, entry);
        else if ('revitUniqueId' in entry || 'name' in entry) throw new Error('未观测阶段引用携带目标');
        if (entry.status === 'extraction-failed') phaseChecks.failedReferences++;
        if (sample.phaseId === phase?.revitUniqueId && (entry.status !== containment[field]?.status ||
            entry.revitUniqueId !== containment[field]?.revitUniqueId || entry.name !== containment[field]?.name))
          throw new Error('创建阶段空间引用不一致');
      }
    }
  }
  for (const [owner, members] of reverse) {
    if (!forward.has(owner)) throw new Error('分组或装配目录没有对应归属');
    for (const id of members) {
      const entry = objects.get(id)?.[roles.get(owner)!];
      if (objects.has(id) && entry?.status !== 'extraction-failed' && entry?.revitUniqueId !== owner)
        throw new Error('分组或装配正向成员不一致');
    }
  }
  return { rows, summary: { phaseOrderVerified: manifest.version >= 17, verifiedContainers: reverse.size,
    ...(manifest.version >= 20 ? { pointChecks } : {}),
    ...(manifest.version >= 19 ? { phaseChecks } : {}),
    verifiedSpatialTargets: [...targets].filter(id => spatial.has(id)).length,
    unresolvedSpatialTargets: [...targets].filter(id => !objects.has(id) && !spatial.has(id)).length } };
}
