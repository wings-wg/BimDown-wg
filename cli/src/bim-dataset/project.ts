import { spatialSites, verifySpatialLink, type VerifiedVerticalCandidateRecord } from './linked-spaces.js';
import {
  buildSpatialReviewChecklist,
  type SpatialCorrespondenceDiagnosis,
  type SpatialReviewChecklist,
} from './spatial-correspondence.js';
import { nativeIdentities } from './native-identities.js';
import { mepTopology } from './mep-topology.js';
import { createHash } from 'node:crypto';
import { openProjectText } from '../utils/project-package.js';
import { parseCsvText } from '../utils/csv-text.js';
import { spatialEvidence, type SourceNode } from './spatial.js';
import { geometryEvidence } from './geometry.js';
import { buildIfcProjectCandidates } from './ifc-project.js';
import { materialProjection } from './materials.js';
import profiles from './revit-profile.json';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const round6 = (value: number) => Number(value.toFixed(6));
const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const statuses = ['present', 'absent', 'unset', 'unsupported', 'owner-unavailable', 'extraction-failed'];
const relations = { instanceOf: '类型', hostedBy: '宿主', belongsToLevel: '所属楼层' };
const derivedRelation = '派生来源';
type Table = keyof typeof profiles;
const typedKinds = ['current', 'frequency', 'area', 'volume', 'angle', 'number', 'integer', 'boolean', 'text',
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
  current: 'A', frequency: 'Hz', area: 'm2', volume: 'm3', angle: 'rad', number: '1', integer: 'count', boolean: 'bool', text: 'text',
  flow: 'm3/s', velocity: 'm/s', pressure: 'Pa', friction: 'Pa/m', roughness: 'm', power: 'W', powerDensity: 'W/m2',
  thermalResistance: 'm2K/W', heatTransferCoefficient: 'W/m2K', thermalMass: 'J/m2K',
  coolingLoadDensity: 'W/m2', heatingLoadDensity: 'W/m2', airflowDensity: 'm3/s/m2',
};
const isTypedKind = (value: string): value is TypedKind => (typedKinds as readonly string[]).includes(value);
const engineeringKinds = new Set<TypedKind>(['flow', 'velocity', 'pressure', 'friction', 'roughness', 'power', 'powerDensity']);
const since7Kinds = new Set<TypedKind>(['thermalResistance', 'heatTransferCoefficient', 'thermalMass',
  'coolingLoadDensity', 'heatingLoadDensity', 'airflowDensity']);
const numericUnitQuestions: Record<string, string> = {
  current: '（安培 A）', frequency: '（赫兹 Hz）', area: '（平方米 m²）', volume: '（立方米 m³）', angle: '（弧度 rad）', number: '（无量纲数值）', integer: '（整数计数）',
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

function validateExportQuality(coverage: any, tables: string[], byTable: Record<string, number>, sharedRecords: number) {
  const { execution, requestedTables, sharedParameters: survey } = coverage;
  if (!survey || !['examined', 'recorded', 'unsupportedSpec', 'unsupportedStorage', 'classificationFailed']
    .every(key => nonNegativeInteger(survey[key])) || survey.recorded !== sharedRecords ||
    survey.examined !== survey.recorded + survey.unsupportedSpec + survey.unsupportedStorage + survey.classificationFailed)
    throw new Error('共享参数覆盖统计不一致');

  if (!execution || typeof execution !== 'object' || Array.isArray(execution) ||
      !Array.isArray(requestedTables) || !requestedTables.every(valid) ||
      new Set(requestedTables).size !== requestedTables.length ||
      [...requestedTables, ...tables, ...Object.keys(coverage.tables), ...coverage.unprofiledTables]
        .some(table => !Object.hasOwn(execution, table)))
    throw new Error('导出表执行清单不完整');
  for (const [table, result] of Object.entries(execution) as [string, any][]) {
    const stats = coverage.tables[table];
    if (!valid(table) || !result || result.requested !== requestedTables.includes(table) ||
        result.profiled !== Object.hasOwn(profiles, table) || result.contextRows !== (byTable[table] ?? 0))
      throw new Error('导出表执行统计不一致');
    if (result.rawRows === null) {
      if (!['failed', 'not-run'].includes(result.state) || stats || result.contextRows !== 0 ||
          tables.includes(table) || coverage.unprofiledTables.includes(table))
        throw new Error('未完成表的执行统计不一致');
      continue;
    }
    if (!nonNegativeInteger(result.rawRows) || result.state !== (result.rawRows ? 'completed' : 'empty') ||
        result.profiled !== tables.includes(table) || result.profiled === coverage.unprofiledTables.includes(table))
      throw new Error('导出表执行统计不一致');
    // Opening exporter counts native elements separately from derived slab holes.
    if (result.profiled && (!stats || (table === 'opening'
      ? stats.emitted + (coverage.byDerivation['slab-opening'] ?? 0) !== result.rawRows
      : stats.emitted !== result.rawRows)))
      throw new Error('导出表原始行数统计不一致');
  }
}

const finiteTriple = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n));

function closeEnough(actual: number, expected: number) {
  return Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected));
}

// Keep Revit's signed 64-bit ElementId out of JS Number and review evidence.
function validReference(p: Record<string, any>) {
  if (p.raw !== undefined || p.value !== undefined || p.feet !== undefined || p.metres !== undefined) return false;
  if (p.reason !== 'resolved' && (p.target !== null || p.targetKind !== null)) return false;
  const id = p.elementId;
  if (id !== null && (typeof id !== 'string' || !/^(0|-?[1-9][0-9]{0,18})$/.test(id) ||
      BigInt(id) < -9223372036854775808n || BigInt(id) > 9223372036854775807n)) return false;
  switch (p.reason) {
    case 'no-value': return p.status === 'unset' && id === null;
    case 'invalid-id': return p.status === 'unset' && id === '-1';
    case 'special-id': return p.status === 'unsupported' && id !== null && id !== '-1' && BigInt(id) <= 0n;
    case 'read-error': return p.status === 'extraction-failed' && id === null;
    case 'unresolved': return p.status === 'extraction-failed' && id !== null && BigInt(id) > 0n;
    case 'resolved': return p.status === 'present' && id !== null && BigInt(id) > 0n && valid(p.target) &&
      ['element', 'level', 'material', 'family-type', 'element-type'].includes(p.targetKind);
    default: return false;
  }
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
    case 'current':
    case 'frequency':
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
    'footprint-area' | 'projection-area' | 'higher-level' | 'text-attribute' | 'link-status' | 'link-offset' | 'vertical-overlap' |
    'change-kind' | 'change-field' | 'change-impact' | 'change-count';
  evidence: object;
  question: string;
  answer: string | number | boolean;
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

type Transform = { originM: number[]; basisX: number[]; basisY: number[]; basisZ: number[] };
type PlacementSummary = {
  spatialCheck?: ReturnType<typeof verifySpatialLink>;
  path: string[]; state: string; hostOffsetM: number | null;
  documentId?: string; warnings?: number; count?: number; failed?: number;
  byTable?: Record<string, number>; manifestSha256?: string;
  materialSummary?: ReturnType<typeof materialProjection>['summary'];
  coordination?: { phases: number; designOptions: number; worksets: number };
  membership?: { groups: number; assemblies: number };
  typeSummary?: { types: number; families: number };
  mep?: ReturnType<ReturnType<typeof mepTopology>['project']>;
  containment?: { rooms: number; spaces: number };
};
type Placement = { path: string[]; rawPath: string[]; documents: string[]; transform: Transform | null };
type PendingLink = { sites: ReturnType<typeof spatialSites>; link: any; object: string; parent: Placement };
type SnapshotContext = { coordination: Map<string, number>; nextId: number; shared: Map<string, string>; pending: PendingLink[] };

// Revit link bases may be mirrored, but cannot scale or shear the model.
function rigidLink(t: Transform) {
  const axes = [t.basisX, t.basisY, t.basisZ];
  return axes.every((a, i) => axes.every((b, j) =>
    Math.abs(a.reduce((sum, v, k) => sum + v * b[k], 0) - (i === j ? 1 : 0)) <= 1e-8));
}

function compose(parent: Transform, local: Transform): Transform {
  const rotate = (v: number[]) => parent.basisX.map((x, i) =>
    x * v[0] + parent.basisY[i] * v[1] + parent.basisZ[i] * v[2]);
  const result = {
    originM: rotate(local.originM).map((v, i) => v + parent.originM[i]),
    basisX: rotate(local.basisX), basisY: rotate(local.basisY), basisZ: rotate(local.basisZ),
  };
  if (!Object.values(result).every(finiteTriple)) throw new Error('组合变换无效');
  return result;
}

/** Build review candidates only. No raw labels, identifiers or source text in output. */
export function buildProjectCandidates(path: string, projectGroup: string) {
  if (!valid(projectGroup)) throw new Error('需要同源项目组');
  const read = openProjectText(path);
  const context: SnapshotContext = { coordination: new Map(), nextId: 1, shared: new Map(), pending: [] };
  const root = readSnapshot(read, projectGroup, context);
  if (root.manifest.contextVersion !== 9 && !context.pending.length) return root;

  const documents = new Map<string, string>();
  const placements: PlacementSummary[] = [];
  const verticalRecords: VerifiedVerticalCandidateRecord[] = [];
  const spatialDiagnoses: SpatialCorrespondenceDiagnosis[] = [];
  // The queue grows when a child document contains further links.
  for (const { link, object, parent, sites } of context.pending) {
    const content = link.content;
    const state = content?.state;
    const path = [...parent.path, object];
    const rawPath = [...parent.rawPath, link.revitUniqueId];
    if (link.transform && !rigidLink(link.transform)) throw new Error('链接变换基向量无效');
    const transform = !link.transform || (parent.path.length && !parent.transform) ? null :
      parent.transform ? compose(parent.transform, link.transform) : link.transform as Transform;
    const hostOffsetM = transform ? round6(Math.hypot(...transform.originM)) : null;
    if (hostOffsetM !== null && !Number.isFinite(hostOffsetM)) throw new Error('链接平移无效');
    const observation = { path, state, hostOffsetM };
    if (!['exported', 'no-rows'].includes(state)) {
      if (content?.documentId !== undefined || content?.manifestSha256 !== undefined)
        throw new Error('不可用链接携带文档引用');
      if (state === 'unloaded' ? link.isLoaded !== false : state === 'unknown' ? link.isLoaded !== null :
          link.isLoaded !== true || !['cycle', 'depth-limit', 'extraction-failed'].includes(state))
        throw new Error('链接内容与加载状态冲突');
      placements.push(observation);
      continue;
    }
    const { documentId, manifestSha256, warnings, sourceRevision } = content;
    if (!sourceRevision || typeof sourceRevision.hadUnsavedChanges !== 'boolean' ||
        !(sourceRevision.versionGuid === null || valid(sourceRevision.versionGuid)) ||
        !(sourceRevision.numberOfSaves === null || nonNegativeInteger(sourceRevision.numberOfSaves)))
      throw new Error('链接文档版本信息无效');
    if (link.isLoaded !== true || !valid(documentId) || !/^D[1-9][0-9]*$/.test(documentId) ||
        !nonNegativeInteger(warnings) || path.length > 4 || parent.documents.includes(documentId) ||
        (documents.has(documentId) && documents.get(documentId) !== manifestSha256))
      throw new Error('链接文档身份、层级或摘要冲突');
    const childRead = (name: string) => read('dataset_context/documents/' + documentId + '/' + name);
    const raw = childRead('dataset_context/manifest.json');
    if (!raw || hash(raw) !== manifestSha256) throw new Error('链接文档清单摘要无效');
    const childManifest = JSON.parse(raw);
    if (childManifest.version !== root.manifest.contextVersion || (childManifest.version >= 10 && childManifest.linksEnabled !== true) || (childManifest.count === 0) !== (state === 'no-rows'))
      throw new Error('链接文档版本或行数无效');
    documents.set(documentId, manifestSha256);
    // Use exactly the checked manifest, including for directory input.
    const child = readSnapshot(name => name === 'dataset_context/manifest.json' ? raw : childRead(name), projectGroup, context,
      { path, rawPath, transform, documents: [...parent.documents, documentId] });
    const spatialCheck = verifySpatialLink(sites, spatialSites(childManifest), link, {
      placementPath: rawPath,
      documentId,
      linkedRevision: childManifest.modelRevision,
      onVerticalRecord: rec => verticalRecords.push(rec),
      onDiagnosis: diag => spatialDiagnoses.push(diag),
    });
    placements.push({ ...observation, ...(spatialCheck ? { spatialCheck } : {}), documentId, warnings, count: child.manifest.count,
      failed: child.manifest.failed, byTable: child.manifest.byTable, manifestSha256,
      ...('materialSummary' in child.manifest ? { materialSummary: child.manifest.materialSummary } : {}),
      ...('coordination' in child.manifest ? { coordination: child.manifest.coordination } : {}),
      ...('membership' in child.manifest ? { membership: child.manifest.membership } : {}),
      ...('typeSummary' in child.manifest ? { typeSummary: child.manifest.typeSummary } : {}),
      ...('mep' in child.manifest ? { mep: child.manifest.mep } : {}),
      ...('identityChecks' in child.manifest ? { identityChecks: child.manifest.identityChecks } : {}),
      ...('containment' in child.manifest ? { containment: child.manifest.containment } : {}) });
    for (const node of child.graph) {
      node.edges.inLink = object;
      root.graph.push(node);
      root.candidates.push({ kind: 'relation', evidence: node,
        question: node.object + ' 的所属链接标识是什么？', answer: object });
    }
    for (const candidate of child.candidates) root.candidates.push(candidate);
  }
  for (const rec of verticalRecords) {
    if (rec.intersectionStatus === 'indeterminate' || rec.hasV23Conflict) continue;
    root.candidates.push({
      kind: 'vertical-overlap',
      evidence: {
        pairDigest: rec.pairDigest,
        sourceKind: rec.sourceKind,
        targetKind: rec.targetKind,
        gridIndex: rec.gridIndex,
        parallelToHostZ: rec.parallelToHostZ,
        unit: 'm',
        coordinateBasis: 'relative-to-min-endpoint',
        sourceIntervals: rec.sourceIntervals,
        targetIntervals: rec.targetIntervals,
      },
      question: `配对 ${rec.pairDigest}（网格索引 ${rec.gridIndex}）的源对象与目标对象在给定竖向直线上的同轴区间交集总长度是多少（米 m，不代表三维交叠体积）？`,
      answer: rec.overlapM,
    });
  }
  const nodes = new Set(root.graph.map(node => node.object));
  root.manifest.edgeCount = root.manifest.resolvedEdges = 0;
  for (const node of root.graph) for (const target of Object.values(node.edges)) {
    root.manifest.edgeCount++;
    if (nodes.has(target)) root.manifest.resolvedEdges++;
  }
  root.manifest.sharedKeys = context.shared.size;
  root.manifest.candidates = root.candidates.length;
  root.manifest.byKind = {};
  for (const { kind } of root.candidates) root.manifest.byKind[kind] = (root.manifest.byKind[kind] ?? 0) + 1;
  const spatialReviewChecklist: SpatialReviewChecklist | undefined = spatialDiagnoses.length > 0
    ? buildSpatialReviewChecklist(root.manifest.projectGroup, spatialDiagnoses)
    : undefined;
  return {
    ...root,
    manifest: { ...root.manifest, linkedDocuments: documents.size, placements },
    ...(spatialReviewChecklist ? { spatialReviewChecklist } : {}),
  };
}

function readSnapshot(read: ReturnType<typeof openProjectText>, projectGroup: string, context: SnapshotContext,
  placement: Placement = { path: [], rawPath: [], documents: [], transform: null }) {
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
  const v8 = contextVersion >= 8;
  const v10 = contextVersion >= 10;
  const v12 = contextVersion >= 12;
  const v13 = contextVersion >= 13;
  const v14 = contextVersion >= 14;
  const v15 = contextVersion >= 15;
  const linksEnabled = contextVersion === 9 || (v10 && manifest.linksEnabled === true);
  if (v10 && (typeof manifest.linksEnabled !== 'boolean' || !manifest.sharedDefinitions ||
      typeof manifest.sharedDefinitions !== 'object' || Array.isArray(manifest.sharedDefinitions) ||
      !Object.keys(manifest.sharedDefinitions).every(key => sharedKeyPattern.test(key))))
    throw new Error('共享参数定义清单无效');
  if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24].includes(contextVersion) || manifest.source !== 'revit-host' || !valid(meta.engineering_revision) ||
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
          (typeof link.isLoaded === 'boolean' || (v8 && link.isLoaded === null)) &&
          (!v8 || (['observed', 'unavailable', 'extraction-failed'].includes(link.transformStatus) &&
            (link.transformStatus === 'observed') === (link.transform != null))) &&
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
  const identities = v12 ? nativeIdentities(manifest, text) : undefined;
  const aliases = new Map<string, string>();
  function alias(uid: string) {
    if (!aliases.has(uid)) aliases.set(uid, 'E' + context.nextId++);
    return aliases.get(uid)!;
  }
  const candidates: Candidate[] = [];
  let materials: ReturnType<typeof materialProjection> | undefined;
  if (contextVersion >= 11) {
    const raw = required('dataset_context/materials.json');
    if (hash(raw) !== manifest.materialsSha256) throw new Error('材料目录摘要不一致');
    materials = materialProjection(JSON.parse(raw), alias, candidates);
  }
  // v12: local, document-scoped aliases for coordination metadata. Raw names and IDs stay private.
  const phaseAliases = new Map<string, string>(), phaseNames = new Map<string, string>();
  const optionAliases = new Map<string, string>(), optionNames = new Map<string, string>();
  const worksetAliases = new Map<string, string>(), worksetSignatures = new Map<string, string>();
  const groupAliases = new Map<string, string>(), groupSignatures = new Map<string, string>();
  const assemblyAliases = new Map<string, string>(), assemblySignatures = new Map<string, string>();
  const typeFamilies = new Map<string, string>();
  const typeObjects = new Set<string>(), familyObjects = new Set<string>();
  const roomTargets = new Set<string>(), spaceTargets = new Set<string>();
  function coordinationAlias(aliases: Map<string, string>, known: Map<string, string>, prefix: string,
    key: string, signature: string, field: string) {
    if (known.has(key) && known.get(key) !== signature) throw new Error('协作元数据名称或类型冲突：' + field);
    known.set(key, signature);
    if (!aliases.has(key)) {
      const n = (context.coordination.get(prefix) ?? 0) + 1;
      context.coordination.set(prefix, n);
      aliases.set(key, prefix + n);
    }
    return aliases.get(key)!;
  }
  const topology = contextVersion >= 16 ? mepTopology(() => 'E' + context.nextId++, alias) : undefined;
  const graph: Node[] = [];
  const sources = new Map<string, SourceNode>();
  const sharedKeys = context.shared;
  const byTable: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const groups = new Map<string, string[]>();
  const referenceReasons: Record<string, number> = {};
  const targetIds = new Map<string, string>();
  const elementIds = new Map<string, string>();
  let sharedRecords = 0;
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
    if ((row.status === 'extraction-failed' || origin === 'derived') &&
        ['lifecycle', 'membership', 'typeIdentity', 'containment', 'mep'].some(field => Object.hasOwn(row, field)))
      throw new Error('派生或提取失败对象携带原生元数据');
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
    if (v12) {
      const lifecycle = row.lifecycle;
      if (!lifecycle || typeof lifecycle !== 'object' || Array.isArray(lifecycle)) throw new Error('生命周期元数据无效');
      const addLifecycle = (field: string, label: string) => {
        if (!edges[field]) return;
        candidates.push({ kind: 'relation', evidence: { object, category, edges },
          question: object + ' 的' + label + '标识是什么？', answer: edges[field] });
      };
      for (const [field, label] of [['phaseCreated', '创建阶段'], ['phaseDemolished', '拆除阶段']] as const) {
        const entry = lifecycle[field];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
            !['observed', 'none', 'extraction-failed'].includes(entry.status)) throw new Error('生命周期阶段记录无效');
        if (entry.status !== 'observed') {
          if (entry.revitUniqueId !== undefined || entry.name !== undefined) throw new Error('未观测阶段携带标识或名称');
          continue;
        }
        if (!valid(entry.revitUniqueId) || entry.revitUniqueId === uid || typeof entry.name !== 'string')
          throw new Error('生命周期阶段来源无效');
        edges[field] = coordinationAlias(phaseAliases, phaseNames, 'P', entry.revitUniqueId, entry.name, field);
        addLifecycle(field, label);
      }
      const option = lifecycle.designOption;
      if (!option || typeof option !== 'object' || Array.isArray(option) ||
          !['observed', 'none', 'extraction-failed'].includes(option.status)) throw new Error('设计选项记录无效');
      if (option.status === 'observed') {
        if (!valid(option.revitUniqueId) || option.revitUniqueId === uid || typeof option.name !== 'string')
          throw new Error('设计选项来源无效');
        edges.designOption = coordinationAlias(optionAliases, optionNames, 'O', option.revitUniqueId, option.name, 'designOption');
        addLifecycle('designOption', '设计选项');
      } else if (option.revitUniqueId !== undefined || option.name !== undefined) throw new Error('未观测设计选项携带标识或名称');
      const workset = lifecycle.workset;
      if (!workset || typeof workset !== 'object' || Array.isArray(workset) ||
          !['observed', 'not-workshared', 'none', 'extraction-failed'].includes(workset.status)) throw new Error('工作集记录无效');
      if (workset.status === 'observed') {
        if (!Number.isSafeInteger(workset.id) || workset.id < 0 || typeof workset.name !== 'string' || !valid(workset.kind) ||
            typeof workset.isOpen !== 'boolean' || typeof workset.isEditable !== 'boolean') throw new Error('工作集来源无效');
        edges.workset = coordinationAlias(worksetAliases, worksetSignatures, 'W', String(workset.id),
          workset.name + '\u0000' + workset.kind, 'workset');
        addLifecycle('workset', '工作集');
      } else if (workset.id !== undefined || workset.name !== undefined || workset.kind !== undefined)
        throw new Error('未观测工作集携带标识或名称');
    }
    if (v13) {
      const membership = row.membership;
      if (!membership || typeof membership !== 'object' || Array.isArray(membership)) throw new Error('分组或装配元数据无效');
      const group = membership.group;
      if (!group || typeof group !== 'object' || Array.isArray(group) ||
          !['observed', 'none', 'extraction-failed'].includes(group.status)) throw new Error('分组记录无效');
      if (group.status === 'observed') {
        if (!valid(group.revitUniqueId) || group.revitUniqueId === uid || typeof group.name !== 'string')
          throw new Error('分组来源无效');
        edges.group = coordinationAlias(groupAliases, groupSignatures, 'G', group.revitUniqueId,
          group.name, 'group');
        candidates.push({ kind: 'relation', evidence: { object, category, edges },
          question: object + ' 的分组标识是什么？', answer: edges.group });
      } else if (group.revitUniqueId !== undefined || group.name !== undefined)
        throw new Error('未观测分组携带标识或名称');
      const assembly = membership.assembly;
      if (!assembly || typeof assembly !== 'object' || Array.isArray(assembly) ||
          !['observed', 'none', 'extraction-failed'].includes(assembly.status)) throw new Error('装配记录无效');
      if (assembly.status === 'observed') {
        if (!valid(assembly.revitUniqueId) || assembly.revitUniqueId === uid || typeof assembly.name !== 'string' ||
            !Number.isSafeInteger(assembly.memberCount) || assembly.memberCount < 1) throw new Error('装配来源无效');
        edges.assembly = coordinationAlias(assemblyAliases, assemblySignatures, 'A', assembly.revitUniqueId,
          assembly.name + '\u0000' + assembly.memberCount, 'assembly');
        candidates.push({ kind: 'relation', evidence: { object, category, edges },
          question: object + ' 的装配标识是什么？', answer: edges.assembly });
      } else if (assembly.revitUniqueId !== undefined || assembly.name !== undefined || assembly.memberCount !== undefined)
        throw new Error('未观测装配携带标识或名称');
    }
    if (v14) {
      const identity = row.typeIdentity;
      if (!identity || typeof identity !== 'object' || Array.isArray(identity) ||
          !['observed', 'unavailable', 'extraction-failed'].includes(identity.status)) throw new Error('类型身份元数据无效');
      if (identity.status !== 'observed') {
        if (identity.revitUniqueId !== undefined || identity.name !== undefined || identity.family !== undefined)
          throw new Error('未观测类型身份携带标识或名称');
      } else {
        if (!valid(identity.revitUniqueId) || identity.revitUniqueId === uid || typeof identity.name !== 'string')
          throw new Error('类型身份来源无效');
        const typeObject = alias(identity.revitUniqueId);
        if (edges.instanceOf !== typeObject) throw new Error('类型身份与 instanceOf 关系不一致');
        const family = identity.family;
        if (!family || typeof family !== 'object' || Array.isArray(family) ||
            !['observed', 'name-only', 'none', 'extraction-failed'].includes(family.status)) throw new Error('族身份记录无效');
        let familyObject: string | undefined;
        if (family.status === 'observed') {
          if (!valid(family.revitUniqueId) || family.revitUniqueId === identity.revitUniqueId || family.revitUniqueId === uid ||
              typeof family.name !== 'string') throw new Error('族身份来源无效');
          familyObject = alias('family-uid:' + family.revitUniqueId);
        } else if (family.status === 'name-only') {
          if (!valid(family.name) || family.revitUniqueId !== undefined) throw new Error('族名称来源无效');
          familyObject = alias(JSON.stringify(['family-name', table, family.name]));
        } else if (family.revitUniqueId !== undefined || family.name !== undefined) throw new Error('未观测族携带标识或名称');
        const signature = JSON.stringify([identity.name, family.status, familyObject, family.name]);
        if (typeFamilies.has(typeObject) && typeFamilies.get(typeObject) !== signature)
          throw new Error('类型与族身份冲突');
        typeFamilies.set(typeObject, signature);
        if (!typeObjects.has(typeObject)) {
          typeObjects.add(typeObject);
          const typeEdges: Record<string, string> = {};
          if (familyObject) {
            typeEdges.belongsToFamily = familyObject;
            if (!familyObjects.has(familyObject)) {
              familyObjects.add(familyObject);
              graph.push({ object: familyObject, category: '族', edges: {} });
              if (!groups.has('族')) groups.set('族', []);
              groups.get('族')!.push(familyObject);
            }
          }
          const typeNode: Node = { object: typeObject, category: '构件类型', edges: typeEdges };
          graph.push(typeNode);
          if (!groups.has('构件类型')) groups.set('构件类型', []);
          groups.get('构件类型')!.push(typeObject);
          if (familyObject) candidates.push({ kind: 'relation', evidence: typeNode,
            question: typeObject + ' 的所属族标识是什么？', answer: familyObject });
        }
      }
    }
    if (v15) {
      const containment = row.containment;
      if (!containment || typeof containment !== 'object' || Array.isArray(containment) ||
          !['not-applicable', 'evaluated'].includes(containment.status)) throw new Error('房间或空间归属元数据无效');
      if (containment.status === 'evaluated') {
        const phase = containment.phase;
        if (!phase || typeof phase !== 'object' || Array.isArray(phase) || !['observed', 'unavailable'].includes(phase.status))
          throw new Error('归属阶段记录无效');
        if (phase.status === 'observed') {
          if (!valid(phase.revitUniqueId) || phase.revitUniqueId === uid || phase.name !== undefined)
            throw new Error('归属阶段来源无效');
          if (row.lifecycle.phaseCreated.status === 'observed' && phase.revitUniqueId !== row.lifecycle.phaseCreated.revitUniqueId)
            throw new Error('归属阶段与创建阶段冲突');
        } else if (phase.revitUniqueId !== undefined) throw new Error('不可用归属阶段携带标识');
        for (const [field, label, isSpace] of [['room', '所属房间', false], ['fromRoom', '起始房间', false],
          ['toRoom', '终止房间', false], ['space', '所属空间', true]] as const) {
          const entry = containment[field];
          if (phase.status === 'unavailable' && entry?.status !== 'extraction-failed')
            throw new Error('归属阶段缺失时不能声明房间或空间结果');
          if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
              !['observed', 'none', 'extraction-failed'].includes(entry.status)) throw new Error('房间或空间引用记录无效');
          if (entry.status !== 'observed') {
            if (entry.revitUniqueId !== undefined || entry.name !== undefined) throw new Error('未观测房间或空间携带标识或名称');
            continue;
          }
          if (!valid(entry.revitUniqueId) || entry.revitUniqueId === uid || typeof entry.name !== 'string')
            throw new Error('房间或空间引用来源无效');
          edges[field] = alias(entry.revitUniqueId);
          (isSpace ? spaceTargets : roomTargets).add(edges[field]);
          candidates.push({ kind: 'relation', evidence: { object, category, edges },
            question: object + ' 的' + label + '标识是什么？', answer: edges[field] });
        }
      } else if (containment.phase !== undefined || containment.room !== undefined || containment.fromRoom !== undefined ||
        containment.toRoom !== undefined || containment.space !== undefined) throw new Error('不适用归属记录携带引用');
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
        sharedRecords++;
        kind = p.kind === undefined ? 'length' : p.kind;
        if (v10) {
          const definition = manifest.sharedDefinitions[p.key];
          if (!definition || definition.kind !== kind ||
              !['instance', 'type', 'unknown', 'extraction-failed'].includes(definition.binding) ||
              (['instance', 'type'].includes(definition.binding) && definition.binding !== p.owner) ||
              (definition.binding !== 'extraction-failed' &&
                (typeof definition.spec !== 'string' || typeof definition.name !== 'string' ||
                 (kind === 'reference') !== (definition.storage === 'ElementId') ||
                 (['current', 'frequency'].includes(kind) && definition.storage !== 'Double'))))
            throw new Error('共享参数定义或绑定冲突');
        } else if (['reference', 'current', 'frequency'].includes(kind)) throw new Error('参数版本无效');
        if (kind !== 'length' && kind !== 'reference' && !isTypedKind(kind)) throw new Error('参数格式无效');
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
      if (kind === 'reference') {
        const id = p.elementId;
        if (!validReference(p) || (p.owner === 'type' && !edges.instanceOf))
          throw new Error('共享引用状态或目标无效');
        referenceReasons[p.reason] = (referenceReasons[p.reason] ?? 0) + 1;
        if (p.reason !== 'resolved') continue;
        if ((targetIds.has(id) && targetIds.get(id) !== p.target) ||
            (elementIds.has(p.target) && elementIds.get(p.target) !== id)) throw new Error('共享引用身份冲突');
        targetIds.set(id, p.target);
        elementIds.set(p.target, id);
        const edge = p.owner + key;
        edges[edge] = alias(p.target);
        candidates.push({ kind: 'relation', evidence: { object, category, owner: p.owner, key, targetKind: p.targetKind,
          edges: { [edge]: edges[edge] } }, question: object + (p.owner === 'type' ? ' 类型' : ' 实例') +
          '参数 ' + key + ' 的引用目标标识是什么？', answer: edges[edge] });
        continue;
      }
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
    materials?.observe(row, object, edges);
    topology?.observe(row, object);
  }
  if ((!seen.size && !linksEnabled) || seen.size !== manifest.count || failed !== manifest.failed ||
      [...files.values()].some(set => set.size) || !manifest.statuses ||
      Object.keys(manifest.statuses).length !== Object.keys(counts).length ||
      Object.entries(counts).some(([k, n]) => manifest.statuses[k] !== n) ||
      (v3 && (nativeRows !== manifest.coverage.nativeRows || derivedRows !== manifest.coverage.derivedRows ||
        failed !== manifest.coverage.failedRows)))
    throw new Error('对象或参数统计不一致，或没有支持的对象记录');
  if (v8) validateExportQuality(manifest.coverage, manifest.tables, byTable, sharedRecords);
  const sites = spatialSites(manifest);
  const linkRecords: Record<string, unknown>[] = [];
  if (v6) {
    const linkIds = new Set<string>();
    for (const link of manifest.linkedInstances as Array<any>) {
      const uid = link.revitUniqueId;
      if (linkIds.has(uid) || seen.has(uid)) throw new Error('链接实例标识重复或与对象冲突');
      linkIds.add(uid);
      const object = alias(uid);
      if (v10 && !linksEnabled && link.content !== undefined) throw new Error('未开启链接内容');
      if (linksEnabled) context.pending.push({ sites, link, object, parent: placement });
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
        isLoaded: link.isLoaded, ...(v8 ? { transformStatus: link.transformStatus } : {}), hasTransform: !!link.transform,
        nonIdentityTransform: link.transform ? !isIdentityTransform(link.transform) : null, offsetM });
    }
  }
  // Only follow actual observed hosts, never infer level from the child's CSV directory.
  const mep = topology?.project(graph, candidates);
  const nodes = new Map(graph.map(node => [node.object, node]));
  if (nodes.size !== graph.length) throw new Error('图节点身份重复');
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
      ...(materials ? { materialSummary: materials.summary, materialsSha256: manifest.materialsSha256 } : {}),
      ...(v12 ? { coordination: { phases: phaseAliases.size, designOptions: optionAliases.size, worksets: worksetAliases.size } } : {}),
      ...(v13 ? { membership: { groups: groupAliases.size, assemblies: assemblyAliases.size } } : {}),
      ...(v14 ? { typeSummary: { types: typeObjects.size, families: familyObjects.size } } : {}),
      ...(mep ? { mep } : {}),
      ...(identities ? { identityChecks: identities.summary } : {}),
      ...(v15 ? { containment: { rooms: roomTargets.size, spaces: spaceTargets.size } } : {}),
      ...(v10 ? { referenceReasons, linksEnabled } : {}),
      sharedKeys: sharedKeys.size, split: 'review-only', trainingPermission: 'pending', projectGroup: hash(projectGroup.trim()),
      revisionDigest: hash(meta.engineering_revision), objectsSha256: hash(text), count: seen.size, failed, missingRelations,
      statuses: counts, priorWarnings: manifest.priorWarnings, candidates: candidates.length,
      ...(v3 ? { coverage: manifest.coverage, derivedRows,
        linkedInstances: { total: linkedInstances.length, loaded: linkedInstances.filter(link => link.isLoaded).length,
          ...(v8 ? { unknownLoad: linkedInstances.filter(link => link.isLoaded === null).length } : {}),
          withNonIdentityTransform: linkedInstances.filter(link => link.transform && !isIdentityTransform(link.transform)).length } } : {}),
      ...(v6 ? { linkNodes: linkRecords } : {}) },
    candidates, graph, spatial: spatial.records, geometry: geometry.records,
  };
}
