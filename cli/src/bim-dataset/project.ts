import { createHash } from 'node:crypto';
import { openProjectText } from '../utils/project-package.js';
import { parseCsvText } from '../utils/csv-text.js';
import { spatialEvidence, type SourceNode } from './spatial.js';
import { geometryEvidence } from './geometry.js';
import { buildIfcProjectCandidates } from './ifc-project.js';
import profiles from './revit-profile.json';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const round6 = (value: number) => Number(value.toFixed(6));
const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const statuses = ['present', 'absent', 'unset', 'unsupported', 'owner-unavailable', 'extraction-failed'];
const relations = { instanceOf: '类型', hostedBy: '宿主', belongsToLevel: '所属楼层' };
const derivedRelation = '派生来源';
type Table = keyof typeof profiles;
const typedKinds = ['area', 'volume', 'angle', 'number', 'integer', 'boolean', 'text',
  'flow', 'velocity', 'pressure', 'friction', 'roughness', 'power', 'powerDensity',
  'thermalResistance', 'heatTransferCoefficient', 'thermalMass', 'coolingLoadDensity', 'heatingLoadDensity', 'airflowDensity'] as const;
type TypedKind = typeof typedKinds[number];
type ParameterProfile = {
  label: string; instance: string[]; type: string[];
  typedInstance?: Record<string, TypedKind>; typedType?: Record<string, TypedKind>;
  textInstance?: Record<string, string>; textType?: Record<string, string>;
  typedInstanceSince7?: Record<string, TypedKind>; typedTypeSince7?: Record<string, TypedKind>;
};
const typedUnits: Record<TypedKind, string> = {
  area: 'm2', volume: 'm3', angle: 'rad', number: '1', integer: 'count', boolean: 'bool', text: 'text',
  flow: 'm3/s', velocity: 'm/s', pressure: 'Pa', friction: 'Pa/m', roughness: 'm', power: 'W', powerDensity: 'W/m2',
  thermalResistance: 'm2K/W', heatTransferCoefficient: 'W/m2K', thermalMass: 'J/m2K',
  coolingLoadDensity: 'W/m2', heatingLoadDensity: 'W/m2', airflowDensity: 'm3/s/m2',
};
const isTypedKind = (value: string): value is TypedKind => (typedKinds as readonly string[]).includes(value);
const engineeringKinds = new Set<TypedKind>(['flow', 'velocity', 'pressure', 'friction', 'roughness', 'power', 'powerDensity']);
const since7Kinds = new Set<TypedKind>(['thermalResistance', 'heatTransferCoefficient', 'thermalMass',
  'coolingLoadDensity', 'heatingLoadDensity', 'airflowDensity']);
const numericUnitQuestions: Record<string, string> = {
  area: '（平方米 m²）', volume: '（立方米 m³）', angle: '（弧度 rad）', number: '（无量纲数值）', integer: '（整数计数）',
  flow: '（立方米每秒 m³/s）', velocity: '（米每秒 m/s）', pressure: '（帕斯卡 Pa）', friction: '（帕斯卡每米 Pa/m）',
  roughness: '（米 m）', power: '（瓦特 W）', powerDensity: '（瓦特每平方米 W/m²）',
  thermalResistance: '（平方米开尔文每瓦 m²K/W）', heatTransferCoefficient: '（瓦特每平方米开尔文 W/(m²·K)）',
  thermalMass: '（焦耳每平方米开尔文 J/(m²·K)）', coolingLoadDensity: '（瓦特每平方米 W/m²）',
  heatingLoadDensity: '（瓦特每平方米 W/m²）', airflowDensity: '（立方米每秒每平方米 (m³/s)/m²）',
};
const sharedKeyPattern = /^shared:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const derivationsByTable: Record<string, string> = {
  stair: 'stair-placement', stair_run: 'stair-placement', stair_landing: 'stair-placement',
  opening: 'slab-opening', connector: 'connector-port',
};
const squareMetresPerSquareFoot = 0.09290304;
const cubicMetresPerCubicFoot = 0.028316846592;
const linkFileStatuses = new Set(['Invalid', 'Loaded', 'Unloaded', 'Imported', 'NotFound', 'CanBeUpgraded', 'InClosedWorkset', 'LocallyUnloaded']);
const linkCategory = '链接模型';
function isIdentityTransform(transform: any) {
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9;
  return transform.originM.every((value: number) => close(value, 0)) &&
    close(transform.basisX[0], 1) && close(transform.basisX[1], 0) && close(transform.basisX[2], 0) &&
    close(transform.basisY[0], 0) && close(transform.basisY[1], 1) && close(transform.basisY[2], 0) &&
    close(transform.basisZ[0], 0) && close(transform.basisZ[1], 0) && close(transform.basisZ[2], 1);
}
const nonNegativeInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const finiteTriple = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n));

function closeEnough(actual: number, expected: number) {
  return Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected));
}

/** Validate the canonical SI value of a non-length native numeric parameter. */
function validTypedQuantity(p: Record<string, any>, kind: TypedKind) {
  if (p.unit !== typedUnits[kind]) throw new Error('参数单位、数值或类型绑定无效');
  if (p.status !== 'present') return false;
  if (typeof p.raw !== 'number' || !Number.isFinite(p.raw)) throw new Error('参数单位、数值或类型绑定无效');
  switch (kind) {
    case 'area':
      if (typeof p.value !== 'number' || !closeEnough(p.raw * squareMetresPerSquareFoot, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'volume':
      if (typeof p.value !== 'number' || !closeEnough(p.raw * cubicMetresPerCubicFoot, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'angle':
    case 'number':
      if (typeof p.value !== 'number' || !closeEnough(p.raw, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'integer':
      if (!Number.isSafeInteger(p.raw) || p.value !== p.raw) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'boolean':
      if ((p.raw !== 0 && p.raw !== 1) || p.value !== (p.raw === 1)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'flow':
      if (typeof p.value !== 'number' || !closeEnough(p.raw * 0.028316846592, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'velocity':
    case 'roughness':
      if (typeof p.value !== 'number' || !closeEnough(p.raw * 0.3048, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'pressure':
      if (typeof p.value !== 'number' || !closeEnough(p.raw / 0.3048, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'friction':
      if (typeof p.value !== 'number' || !closeEnough(p.raw / 0.09290304, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'power':
      if (typeof p.value !== 'number' || !closeEnough(p.raw * 0.09290304, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'powerDensity':
      if (typeof p.value !== 'number' || !closeEnough(p.raw, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'thermalResistance':
    case 'heatTransferCoefficient':
    case 'thermalMass':
    case 'coolingLoadDensity':
    case 'heatingLoadDensity':
      if (typeof p.value !== 'number' || !closeEnough(p.raw, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'airflowDensity':
      if (typeof p.value !== 'number' || !closeEnough(p.raw * 0.3048, p.value)) throw new Error('参数单位、数值或类型绑定无效');
      break;
    case 'text':
      throw new Error('参数单位、数值或类型绑定无效');
  }
  return true;
}

/**
 * Only whitelisted built-in text properties reach candidates, and only after a conservative
 * token filter. The raw private snapshot keeps the original value; shared text stays raw-only.
 */
export function normalizeTextCandidate(raw: string): string | undefined {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(raw)) return undefined;
  const normalized = raw.trim().replace(/[ \t]+/g, ' ');
  if (!normalized || [...normalized].length > 64) return undefined;
  if (/[\\/@]|:\/\/|www\.|mailto:/i.test(normalized)) return undefined;
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(normalized)) return undefined;
  if (/\d{7,}/.test(normalized)) return undefined;
  if (/\.(?:rvt|ifc|dwg|dxf|txt|pdf|json|exe|dll|zip)\b/i.test(normalized)) return undefined;
  return normalized;
}

export type GraphNode = { object: string; category: string; edges: Record<string, string> };
type Node = GraphNode;
export type Candidate = {
  kind: import('./routes.js').RouteKind | 'attribute' | 'conversion' | 'relation' | 'count' | 'two-hop' | 'filtered-count' |
    'room-side' | 'missing-room' | 'neighbor-count' | 'boundary-count' | 'room-chain' |
    'footprint-area' | 'projection-area' | 'higher-level' | 'text-attribute' | 'link-status' | 'link-offset';
  evidence: object;
  question: string;
  answer: string | number;
};

// Require both same-category and same-level distractors, so neither filter alone is sufficient.
function filteredCounts(graph: Node[]): Candidate[] {
  const items = graph.filter(n => n.edges.belongsToLevel).map(n => ({
    object: n.object, category: n.category, level: n.edges.belongsToLevel,
  }));
  const result: Candidate[] = [];
  // Mix the source's table-ordered rows deterministically.
  const mixed = items.map(item => ({ item, key: hash(item.object) })).sort((a, b) => a.key.localeCompare(b.key));
  for (let i = 0; i < mixed.length; i += 24) {
    const rows = mixed.slice(i, i + 24).map(entry => entry.item);
    const target = rows.find(t => rows.some(r => r.category === t.category && r.level !== t.level) &&
      rows.some(r => r.level === t.level && r.category !== t.category));
    if (!target) continue;
    result.push({ kind: 'filtered-count', evidence: { rows },
      question: '在所列对象中，所属楼层为 ' + target.level + ' 且类别为“' + target.category + '”的对象有几个？',
      answer: rows.filter(r => r.level === target.level && r.category === target.category).length });
  }
  return result;
}

function ids(csv: string) {
  const data = parseCsvText(csv);
  const result = new Set(data.rows.map(row => row.id));
  if (data.duplicateHeaders?.includes('id') || result.size !== data.rows.length || ![...result].every(valid))
    throw new Error('CSV 对象 ID 缺失或重复');
  return result;
}

/** Build review candidates only. No raw labels, identifiers or source text in output. */
export function buildProjectCandidates(path: string, projectGroup: string) {
  if (!valid(projectGroup)) throw new Error('需要同源项目组');
  const read = openProjectText(path);
  function required(name: string) {
    const text = read(name);
    if (text === undefined) throw new Error('缺少项目文件 ' + name);
    return text;
  }
  const meta = JSON.parse(required('project_metadata.json'));
  const rawContextManifest = read('dataset_context/manifest.json');
  if (rawContextManifest === undefined) {
    const rawEvidence = read('engineering_evidence.json');
    if (rawEvidence !== undefined) {
      return buildIfcProjectCandidates(read, meta, rawEvidence, projectGroup, { csvIds: ids, filteredCounts });
    }
    throw new Error('缺少项目文件 dataset_context/manifest.json');
  }
  const manifest = JSON.parse(rawContextManifest);
  const text = required('dataset_context/objects.jsonl');
  const contextVersion = manifest.version;
  const v3 = contextVersion >= 3;
  const v4 = contextVersion >= 4;
  const v5 = contextVersion >= 5;
  const v6 = contextVersion >= 6;
  const v7 = contextVersion >= 7;
  if (![1, 2, 3, 4, 5, 6, 7].includes(contextVersion) || manifest.source !== 'revit-host' || !valid(meta.engineering_revision) ||
      manifest.modelRevision !== meta.engineering_revision || manifest.objectsSha256 !== hash(text) ||
      !Array.isArray(manifest.tables) || !manifest.tables.every((t: unknown) => valid(t) &&
        (contextVersion === 1 ? t === 'door' || t === 'window' : Object.hasOwn(profiles, t))) ||
      !Number.isSafeInteger(manifest.priorWarnings) || manifest.priorWarnings < 0)
    throw new Error('增强导出版本、清单或摘要不一致');
  if (v3) {
    const coverage = manifest.coverage;
    const linkedInstances = manifest.linkedInstances;
    if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage) || typeof coverage.basis !== 'string' ||
        !nonNegativeInteger(coverage.nativeRows) || !nonNegativeInteger(coverage.derivedRows) ||
        !nonNegativeInteger(coverage.failedRows) || coverage.failedRows !== manifest.failed ||
        coverage.nativeRows + coverage.derivedRows + coverage.failedRows !== manifest.count ||
        !coverage.byDerivation || typeof coverage.byDerivation !== 'object' || Array.isArray(coverage.byDerivation) ||
        !Object.entries(coverage.byDerivation).every(([kind, count]) =>
          ['stair-placement', 'slab-opening', 'connector-port'].includes(kind) && nonNegativeInteger(count)) ||
        (Object.values(coverage.byDerivation) as number[]).reduce((sum, count) => sum + count, 0) !== coverage.derivedRows ||
        !coverage.tables || typeof coverage.tables !== 'object' || Array.isArray(coverage.tables) ||
        !Object.entries(coverage.tables).every(([table, stats]: [string, any]) => Object.hasOwn(profiles, table) &&
          stats && typeof stats === 'object' && ['examined', 'emitted', 'filtered', 'failed'].every(key => nonNegativeInteger(stats[key]))) ||
        !Array.isArray(coverage.unprofiledTables) || !coverage.unprofiledTables.every(valid) ||
        !Array.isArray(linkedInstances) || !linkedInstances.every((link: any) => link && typeof link === 'object' &&
          valid(link.revitUniqueId) && typeof link.linkedFileStatus === 'string' && !!link.linkedFileStatus &&
          typeof link.isLoaded === 'boolean' &&
          (link.transform === undefined || link.transform === null ||
            (typeof link.transform === 'object' && finiteTriple(link.transform.originM) &&
              finiteTriple(link.transform.basisX) && finiteTriple(link.transform.basisY) && finiteTriple(link.transform.basisZ)))))
      throw new Error('增强导出版本、清单或摘要不一致');
  }
  const bindings = new Set(parseCsvText(required('_IdMap.csv')).rows.map(r => JSON.stringify([r.directory, r.id, r.uuid])));
  const rawPlacements = read('_PlacementMap.csv');
  const placementBindings = new Set(rawPlacements === undefined ? [] :
    parseCsvText(rawPlacements).rows.map(r => JSON.stringify([r.directory, r.id, r.uuid])));
  const files = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const aliases = new Map<string, string>();
  function alias(uid: string) {
    if (!aliases.has(uid)) aliases.set(uid, 'E' + (aliases.size + 1));
    return aliases.get(uid)!;
  }
  const candidates: Candidate[] = [];
  const graph: Node[] = [];
  const sources = new Map<string, SourceNode>();
  const sharedKeys = new Map<string, string>();
  const byTable: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const groups = new Map<string, string[]>();
  let failed = 0, missingRelations = 0, nativeRows = 0, derivedRows = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const { scope, table, id } = row.object;
    const uid = row.revitUniqueId;
    const origin = v3 ? row.origin : 'element';
    if (v3 && origin !== 'element' && origin !== 'derived') throw new Error('无效的对象来源类型');
    if (origin === 'derived' && row.status !== 'observed') throw new Error('无效的对象状态');
    const binding = JSON.stringify([scope, id, uid]);
    if (!valid(scope) || !valid(id) || !valid(uid) || !manifest.tables.includes(table) ||
        !(bindings.has(binding) || (v3 && origin === 'derived' && placementBindings.has(binding))))
      throw new Error('对象来源绑定无效');
    const file = scope + '/' + table + '.csv';
    if (!files.has(file)) files.set(file, ids(required(file)));
    if (seen.has(uid) || !files.get(file)!.delete(id)) throw new Error('对象重复或缺少 CSV 记录');
    seen.add(uid);
    byTable[table] = (byTable[table] ?? 0) + 1;
    if (row.status === 'extraction-failed') { failed++; continue; }
    const derived = origin === 'derived';
    if (row.status !== 'observed' || (derived ? !(row.parameters === undefined ||
        (Array.isArray(row.parameters) && row.parameters.length === 0)) : !Array.isArray(row.parameters)))
      throw new Error('无效的对象状态');
    if (derived) derivedRows++; else nativeRows++;
    const object = alias(uid);
    const profile = profiles[table as Table] as unknown as ParameterProfile;
    const category = profile.label;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(object);
    const edges: Record<string, string> = {};
    if (derived) {
      if (row.derivation !== derivationsByTable[table] || !valid(row.derivedFrom) || row.derivedFrom === uid)
        throw new Error('无效的派生对象来源');
      edges.derivedFrom = alias(row.derivedFrom);
      sources.set(uid, { ref: row.object, alias: object, level: edges.belongsToLevel });
      graph.push({ object, category, edges });
      candidates.push({ kind: 'relation', evidence: { object, category, edges },
        question: object + ' 的' + derivedRelation + '标识是什么？', answer: edges.derivedFrom });
      continue;
    }
    if (!row.relations || typeof row.relations !== 'object') throw new Error('无效的关系目标');
    for (const key of Object.keys(relations)) {
      const target = row.relations[key];
      if (target === null) { missingRelations++; continue; }
      if (!valid(target) || target === uid) throw new Error('无效的关系目标');
      edges[key] = alias(target);
    }
    sources.set(uid, { ref: row.object, alias: object, level: edges.belongsToLevel });
    graph.push({ object, category, edges });
    for (const [key, label] of Object.entries(relations)) {
      if (edges[key]) candidates.push({ kind: 'relation', evidence: { object, category, edges },
        question: object + ' 的' + label + '标识是什么？', answer: edges[key] });
    }
    if (!v3) {
      const expected = new Set((['instance', 'type'] as const).flatMap(owner =>
        profile[owner].map(key => owner + '/' + key)));
      const shared = new Set<string>();
      for (const p of row.parameters) {
        if (!['instance', 'type'].includes(p.owner) || !valid(p.key) || !statuses.includes(p.status))
          throw new Error('参数格式无效');
        const bindingKey = p.owner + '/' + p.key;
        let key = p.key;
        if (contextVersion === 2 && sharedKeyPattern.test(key)) {
          if (shared.has(bindingKey)) throw new Error('重复共享参数');
          shared.add(bindingKey);
          if (!sharedKeys.has(key)) sharedKeys.set(key, 'S' + (sharedKeys.size + 1));
          key = sharedKeys.get(key)!;
        } else if (!expected.delete(bindingKey)) {
          throw new Error('意外或重复的参数');
        }
        counts[p.status] = (counts[p.status] ?? 0) + 1;
        if (p.status !== 'present') {
          if (p.feet !== null || p.metres !== null) throw new Error('缺失参数携带数值');
          continue;
        }
        if (!Number.isFinite(p.feet) || !Number.isFinite(p.metres) || Math.abs(p.feet * 0.3048 - p.metres) > 1e-9 ||
            (p.owner === 'type' && !edges.instanceOf)) throw new Error('参数单位、数值或类型绑定无效');
        const source = { object, category, owner: p.owner, key };
        const label = object + (p.owner === 'type' ? ' 类型' : ' 实例') + '参数 ' + key;
        candidates.push({ kind: 'attribute', evidence: { ...source, metres: p.metres },
          question: label + ' 的值是多少米？', answer: p.metres },
        { kind: 'conversion', evidence: { ...source, feet: p.feet },
          question: label + ' 换算为毫米是多少？', answer: Number((p.metres * 1000).toFixed(6)) });
      }
      if (expected.size) throw new Error('参数状态不完整');
      continue;
    }
    const expected = new Map<string, string>();
    for (const owner of ['instance', 'type'] as const) {
      for (const key of profile[owner]) expected.set(owner + '/' + key, 'length');
      for (const [key, kind] of Object.entries((owner === 'instance' ? profile.typedInstance : profile.typedType) ?? {})) {
        if (!isTypedKind(kind) || expected.has(owner + '/' + key)) throw new Error('参数清单无效');
        if (!v5 && engineeringKinds.has(kind)) continue;
        expected.set(owner + '/' + key, kind);
      }
      if (v4) {
        const text = (owner === 'instance' ? profile.textInstance : profile.textType) ?? {};
        for (const [key, role] of Object.entries(text)) {
          if ((role !== 'attribute' && role !== 'raw') || expected.has(owner + '/' + key)) throw new Error('参数清单无效');
          expected.set(owner + '/' + key, 'text');
        }
      }
      if (v7) {
        for (const [key, kind] of Object.entries((owner === 'instance' ? profile.typedInstanceSince7 : profile.typedTypeSince7) ?? {})) {
          if (!isTypedKind(kind) || expected.has(owner + '/' + key)) throw new Error('参数清单无效');
          expected.set(owner + '/' + key, kind);
        }
      }
    }
    const shared = new Set<string>();
    const sharedKinds = new Map<string, string>();
    for (const p of row.parameters) {
      if (!p || typeof p !== 'object' || !['instance', 'type'].includes(p.owner) || !valid(p.key) || !statuses.includes(p.status))
        throw new Error('参数格式无效');
      const ownerKey = p.owner + '/' + p.key;
      let key = p.key;
      let kind: string;
      if (sharedKeyPattern.test(key)) {
        if (shared.has(ownerKey)) throw new Error('重复共享参数');
        shared.add(ownerKey);
        kind = p.kind === undefined ? 'length' : p.kind;
        if (kind !== 'length' && !isTypedKind(kind)) throw new Error('参数格式无效');
        if (!v5 && isTypedKind(kind) && engineeringKinds.has(kind)) throw new Error('参数格式无效');
        if (!v7 && isTypedKind(kind) && since7Kinds.has(kind)) throw new Error('参数格式无效');
        if (sharedKinds.has(p.key) && sharedKinds.get(p.key) !== kind) throw new Error('共享参数类型冲突');
        sharedKinds.set(p.key, kind);
        if (!sharedKeys.has(p.key)) sharedKeys.set(p.key, 'S' + (sharedKeys.size + 1));
        key = sharedKeys.get(p.key)!;
      } else {
        const expectedKind = expected.get(ownerKey);
        if (!expectedKind) throw new Error('意外或重复的参数');
        expected.delete(ownerKey);
        kind = p.kind === undefined ? 'length' : p.kind;
        if (kind !== expectedKind) throw new Error('参数单位、数值或类型绑定无效');
      }
      counts[p.status] = (counts[p.status] ?? 0) + 1;
      if (kind === 'length') {
        if (p.status !== 'present') {
          if (p.feet !== null || p.metres !== null || p.raw !== undefined || p.value !== undefined)
            throw new Error('缺失参数携带数值');
          continue;
        }
        if (!Number.isFinite(p.feet) || !Number.isFinite(p.metres) || Math.abs(p.feet * 0.3048 - p.metres) > 1e-9 ||
            (p.owner === 'type' && !edges.instanceOf)) throw new Error('参数单位、数值或类型绑定无效');
        const source = { object, category, owner: p.owner, key };
        const label = object + (p.owner === 'type' ? ' 类型' : ' 实例') + '参数 ' + key;
        candidates.push({ kind: 'attribute', evidence: { ...source, metres: p.metres },
          question: label + ' 的值是多少米？', answer: p.metres },
        { kind: 'conversion', evidence: { ...source, feet: p.feet },
          question: label + ' 换算为毫米是多少？', answer: Number((p.metres * 1000).toFixed(6)) });
        continue;
      }
      if (kind === 'text') {
        if (!v4 || p.unit !== 'text') throw new Error('参数单位、数值或类型绑定无效');
        if (p.status !== 'present') {
          if (p.raw !== null || p.value !== null || p.feet !== undefined || p.metres !== undefined)
            throw new Error('缺失参数携带数值');
          continue;
        }
        if (p.raw !== null || typeof p.value !== 'string' || (p.owner === 'type' && !edges.instanceOf))
          throw new Error('参数单位、数值或类型绑定无效');
        const sharedEntry = sharedKeyPattern.test(p.key);
        const role = sharedEntry ? 'raw'
          : (p.owner === 'instance' ? profile.textInstance?.[p.key] : profile.textType?.[p.key]);
        if (role !== 'attribute') continue;
        const normalized = normalizeTextCandidate(p.value);
        if (normalized === undefined) continue;
        const source = { object, category, owner: p.owner, key };
        const label = object + (p.owner === 'type' ? ' 类型' : ' 实例') + '参数 ' + key;
        candidates.push({ kind: 'text-attribute', evidence: { ...source, quantity: 'text', value: normalized },
          question: label + ' 的文本值是什么？', answer: normalized });
        continue;
      }
      if (!isTypedKind(kind)) throw new Error('参数单位、数值或类型绑定无效');
      if (p.status !== 'present') {
        if (p.raw !== null || p.value !== null || p.feet !== undefined || p.metres !== undefined)
          throw new Error('缺失参数携带数值');
        validTypedQuantity(p, kind);
        continue;
      }
      if ((p.owner === 'type' && !edges.instanceOf) || !validTypedQuantity(p, kind))
        throw new Error('参数单位、数值或类型绑定无效');
      // Booleans remain in the private source snapshot; only numeric quantities get review candidates.
      if (!Object.hasOwn(numericUnitQuestions, kind)) continue;
      const source = { object, category, owner: p.owner, key };
      const label = object + (p.owner === 'type' ? ' 类型' : ' 实例') + '参数 ' + key;
      candidates.push({ kind: 'attribute', evidence: { ...source, quantity: kind, unit: p.unit, value: p.value },
        question: label + ' 的值是多少' + numericUnitQuestions[kind] + '？', answer: p.value });
    }
    if (expected.size) throw new Error('参数状态不完整');
  }
  if (!seen.size || seen.size !== manifest.count || failed !== manifest.failed ||
      [...files.values()].some(set => set.size) || !manifest.statuses ||
      Object.keys(manifest.statuses).length !== Object.keys(counts).length ||
      Object.entries(counts).some(([k, n]) => manifest.statuses[k] !== n) ||
      (v3 && (nativeRows !== manifest.coverage.nativeRows || derivedRows !== manifest.coverage.derivedRows ||
        failed !== manifest.coverage.failedRows)))
    throw new Error('对象或参数统计不一致，或没有支持的对象记录');
  const linkRecords: Record<string, unknown>[] = [];
  if (v6) {
    const linkIds = new Set<string>();
    for (const link of manifest.linkedInstances as Array<any>) {
      const uid = link.revitUniqueId;
      if (linkIds.has(uid) || seen.has(uid)) throw new Error('链接实例标识重复或与对象冲突');
      linkIds.add(uid);
      const object = alias(uid);
      const edges: Record<string, string> = {};
      if (valid(link.typeUniqueId)) {
        if (link.typeUniqueId === uid) throw new Error('无效的链接类型目标');
        edges.instanceOf = alias(link.typeUniqueId);
      }
      graph.push({ object, category: linkCategory, edges });
      if (!groups.has(linkCategory)) groups.set(linkCategory, []);
      groups.get(linkCategory)!.push(object);
      if (edges.instanceOf) candidates.push({ kind: 'relation', evidence: { object, category: linkCategory, edges },
        question: object + ' 的' + relations.instanceOf + '标识是什么？', answer: edges.instanceOf });
      const knownStatus = linkFileStatuses.has(link.linkedFileStatus);
      if (knownStatus) candidates.push({ kind: 'link-status', evidence: { object, category: linkCategory, status: link.linkedFileStatus },
        question: object + ' 的链接文件状态是什么？', answer: link.linkedFileStatus });
      let offsetM: number | null = null;
      if (link.transform) {
        offsetM = round6(Math.hypot(...link.transform.originM));
        candidates.push({ kind: 'link-offset', evidence: { object, category: linkCategory, translationM: [...link.transform.originM] },
          question: object + ' 的链接实例平移向量的长度是多少米？', answer: offsetM });
      }
      linkRecords.push({ object, category: linkCategory, type: edges.instanceOf ?? null, fileStatus: knownStatus ? link.linkedFileStatus : null,
        isLoaded: link.isLoaded, hasTransform: !!link.transform,
        nonIdentityTransform: link.transform ? !isIdentityTransform(link.transform) : null, offsetM });
    }
  }
  // Only follow actual observed hosts, never infer level from the child's CSV directory.
  const nodes = new Map(graph.map(node => [node.object, node]));
  let edgeCount = 0, resolvedEdges = 0;
  for (const node of graph) {
    for (const target of Object.values(node.edges)) {
      edgeCount++;
      if (nodes.has(target)) resolvedEdges++;
    }
    const host = nodes.get(node.edges.hostedBy);
    if (host?.edges.belongsToLevel) candidates.push({
      kind: 'two-hop', evidence: { nodes: [
        { ...node, edges: { hostedBy: host.object } }, host,
      ] },
      question: node.object + ' 的宿主所属楼层标识是什么？', answer: host.edges.belongsToLevel,
    });
  }
  for (const [category, objects] of groups) {
    for (let i = 0; i < objects.length; i += 32) {
      const block = objects.slice(i, i + 32);
      candidates.push({ kind: 'count', evidence: { category, objects: block },
        question: '本清单列出了多少个不同的' + category + '实例？', answer: block.length });
    }
  }
  const raw = read('engineering_evidence.json');
  const spatial = spatialEvidence(raw, meta.engineering_revision, sources);
  const geometry = geometryEvidence(read, meta.units, sources, spatial.geometryInputs);
  for (const candidate of geometry.candidates) candidates.push(candidate);
  for (const candidate of spatial.candidates) candidates.push(candidate);
  for (const candidate of filteredCounts(graph)) candidates.push(candidate);
  const byKind: Record<string, number> = {};
  for (const { kind } of candidates) byKind[kind] = (byKind[kind] ?? 0) + 1;
  const linkedInstances = v3 ? manifest.linkedInstances as Array<any> : [];
  return {
    manifest: { version: 4, source: 'revit-host' as const, contextVersion: manifest.version, byTable, edgeCount, resolvedEdges, geometry: geometry.summary,
      spatial: spatial.summary, evidenceSha256: raw === undefined ? null : hash(raw), byKind,
      sharedKeys: sharedKeys.size, split: 'review-only', trainingPermission: 'pending', projectGroup: hash(projectGroup.trim()),
      revisionDigest: hash(meta.engineering_revision), objectsSha256: hash(text), count: seen.size, failed, missingRelations,
      statuses: counts, priorWarnings: manifest.priorWarnings, candidates: candidates.length,
      ...(v3 ? { coverage: manifest.coverage, derivedRows,
        linkedInstances: { total: linkedInstances.length, loaded: linkedInstances.filter(link => link.isLoaded).length,
          withNonIdentityTransform: linkedInstances.filter(link => link.transform && !isIdentityTransform(link.transform)).length } } : {}),
      ...(v6 ? { linkNodes: linkRecords } : {}) },
    candidates, graph, spatial: spatial.records, geometry: geometry.records,
  };
}
