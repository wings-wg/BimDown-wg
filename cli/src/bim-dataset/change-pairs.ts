import { nativeIdentities } from './native-identities.js';
import { createHash } from 'node:crypto';
import { openProjectText } from '../utils/project-package.js';
import { objectId, type ObjectRef } from '../engineering/model-catalog.js';
import profiles from './revit-profile.json';
import { normalizeTextCandidate } from './project.js';

type Table = keyof typeof profiles;

export type ChangeKind = 'added' | 'deleted' | 'modified' | 'recreated';

export interface FieldDelta {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
}

export interface ChangeEvent {
  kind: ChangeKind;
  object: string;
  replacedBy?: string;
  category: string;
  changedFields: FieldDelta[];
  impactedChildren: string[];
  reasonSource: 'change-log' | 'unrecorded';
  reason: string | null;
}

export interface ChangeCandidate {
  kind: 'change-kind' | 'change-count' | 'change-field' | 'change-impact';
  evidence: object;
  question: string;
  answer: string | number | boolean;
}

type ParamValue = string | number | boolean;
type SnapshotRow = {
  stableId: string;
  refKey: string;
  slashKey: string;
  table: Table;
  category: string;
  hostedBy: string | null;
  metadata?: Record<string, string | null>;
  params: Record<string, ParamValue>;
};

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const valid = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const numericKinds = new Set(['current', 'frequency', 'area', 'volume', 'angle', 'number', 'integer', 'flow', 'velocity', 'pressure',
  'friction', 'roughness', 'power', 'powerDensity']);

function changedValue(a: ParamValue | null, b: ParamValue | null) {
  if (a === null || b === null) return a !== b;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) > 1e-9;
  return a !== b;
}

function loadRevisionSnapshot(path: string, legacy = false): { source: 'revit-host' | 'ifc-import'; revision: string; rows: Map<string, SnapshotRow>; complete?: Set<string>; failed?: Set<string> } {
  const read = openProjectText(path);
  const rawMeta = read('project_metadata.json');
  if (rawMeta === undefined) throw new Error('缺少项目文件 project_metadata.json');
  const meta = JSON.parse(rawMeta);
  if (!valid(meta?.engineering_revision)) throw new Error('缺少有效的 engineering_revision');
  const revision = meta.engineering_revision;

  const rawManifest = read('dataset_context/manifest.json');
  const rows = new Map<string, SnapshotRow>();

  if (rawManifest !== undefined) {
    const manifest = JSON.parse(rawManifest);
    const rawObjects = read('dataset_context/objects.jsonl');
    if (rawObjects === undefined || manifest.modelRevision !== revision || manifest.objectsSha256 !== sha(rawObjects))
      throw new Error('Revit 增强导出版本或摘要不一致');
    const inventory = nativeIdentities(manifest, rawObjects);
    const failed = new Set<string>();
    const complete = new Set<string>();
    const counts = new Map<string, number>();
    for (const table of inventory.rows.values()) counts.set(table, (counts.get(table) ?? 0) + 1);
    for (const table of Object.keys(profiles)) {
      const execution = manifest.coverage?.execution?.[table];
      const stats = manifest.coverage?.tables?.[table];
      if (manifest.version >= 8 && manifest.count === inventory.rows.size && manifest.tables?.includes(table) && execution?.profiled === true &&
          execution.requested === true && execution.state === (execution.rawRows ? 'completed' : 'empty') && stats?.failed === 0 && stats.filtered === 0 &&
          execution.contextRows === (counts.get(table) ?? 0) && execution.rawRows === stats.emitted &&
          stats.examined === stats.emitted && stats.emitted === execution.contextRows &&
          manifest.priorWarnings === 0) complete.add(table);
    }
    for (const line of rawObjects.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (row.status !== 'observed') {
        failed.add(row.revitUniqueId);
        complete.delete(row.object.table);
        continue;
      }
      const ref: ObjectRef = row.object;
      if (!Object.hasOwn(profiles, ref.table)) continue;
      const table = ref.table as Table;
      const params: Record<string, ParamValue> = {};
      const spec = profiles[table] as { textInstance?: Record<string, string>; textType?: Record<string, string> };
      for (const p of row.parameters ?? []) {
        if (p.status !== 'present') continue;
        const shared = /^shared:/.test(p.key);
        const key = shared ? 'shared:' + sha(p.key).slice(0, 8) : p.owner + ':' + p.key;
        if (typeof p.metres === 'number' && Number.isFinite(p.metres)) { params[key] = p.metres; continue; }
        if (typeof p.kind !== 'string') continue;
        if (numericKinds.has(p.kind) && typeof p.value === 'number' && Number.isFinite(p.value)) { params[key] = p.value; continue; }
        if (p.kind === 'boolean' && typeof p.value === 'boolean') { params[key] = p.value; continue; }
        // Text enters change comparisons only for whitelisted attribute fields that pass the candidate hygiene filter.
        if (p.kind === 'text' && typeof p.value === 'string' && !shared) {
          const role = p.owner === 'instance' ? spec.textInstance?.[p.key] : spec.textType?.[p.key];
          if (role !== 'attribute') continue;
          const normalized = normalizeTextCandidate(p.value);
          if (normalized !== undefined) params[key] = normalized;
        }
      }
      // Compare native identities only where both revisions provide evidence.
      const metadata: Record<string, string | null> = {};
      function observation(field: string, entry: any) {
        if (entry?.status === 'observed' && valid(entry.revitUniqueId)) metadata[field] = entry.revitUniqueId;
        else if (entry?.status === 'none') metadata[field] = null;
      }
      if (manifest.version >= 12) {
        for (const field of ['phaseCreated', 'phaseDemolished', 'designOption']) observation(field, row.lifecycle?.[field]);
        const workset = row.lifecycle?.workset;
        if (workset?.status === 'observed' && Number.isSafeInteger(workset.id)) metadata.workset = 'workset:' + workset.id;
      }
      if (manifest.version >= 13) for (const field of ['group', 'assembly']) observation(field, row.membership?.[field]);
      if (manifest.version >= 14) {
        observation('instanceOf', row.typeIdentity);
        observation('belongsToFamily', row.typeIdentity?.family);
      }
      if (manifest.version >= 15 && row.containment?.phase?.status === 'observed' &&
          valid(metadata.phaseCreated) && metadata.phaseCreated === row.containment.phase.revitUniqueId)
        for (const field of ['room', 'fromRoom', 'toRoom', 'space']) observation(field, row.containment[field]);
      rows.set(row.revitUniqueId, {
        metadata,
        stableId: row.revitUniqueId,
        refKey: objectId(ref),
        slashKey: `${ref.scope}/${ref.table}/${ref.id}`,
        table,
        category: profiles[table].label,
        hostedBy: valid(row.relations?.hostedBy) ? row.relations.hostedBy : null,
        params,
      });
    }
    return { source: 'revit-host', revision, rows, complete, failed };
  }

  const rawEvidence = read('engineering_evidence.json');
  if (rawEvidence === undefined) throw new Error('缺少增强导出或 IFC 工程证据');
  const evidence = JSON.parse(rawEvidence);
  if (evidence?.version !== 1 || evidence.modelRevision !== revision || evidence.planarFrame !== 'ifc-import-xy' ||
      !Array.isArray(evidence.observations))
    throw new Error('IFC 工程证据版本或坐标系不一致');

  // Resolve STEP references inside each export before comparing identities.
  const identities = new Map<number, string>();
  const globals = new Set<string>();
  const refs = new Set<string>();
  const observations = evidence.observations.filter((obs: any) => obs?.object &&
    Object.hasOwn(profiles, obs.object.table) && obs.qto?.synthetic !== true);
  for (const obs of observations) {
    const ref = obs.object;
    if (![ref.scope, ref.table, ref.id].every(valid) || refs.has(objectId(ref))) throw Error('IFC 对象引用缺失或重复');
    refs.add(objectId(ref));
    const sources = obs.ifcSourceObjects;
    if (!Array.isArray(sources) || !sources.length || (sources.length > 1 && ref.table !== 'level'))
      throw Error('IFC 对象来源缺失或多义');
    const keys = sources.map(({ expressId, globalId }: { expressId: number; globalId?: string }) => {
      if (!Number.isSafeInteger(expressId) || expressId <= 0 || identities.has(expressId))
        throw Error('IFC expressId 无效或重复');
      identities.set(expressId, '');
      if (legacy) {
        if (valid(globalId)) throw Error('兼容模式仅适用于完全缺少 GlobalId 的旧包');
        return String(expressId);
      }
      if (!valid(globalId) || globalId.trim() !== globalId || globals.has(globalId))
        throw Error('IFC GlobalId 缺失、无效或重复，无法可靠配对');
      globals.add(globalId);
      return globalId;
    }).sort();
    const identity = (legacy ? 'ifc:' : 'ifc-global:') + (keys.length === 1 ? keys[0] : JSON.stringify(keys));
    for (const source of sources) identities.set(source.expressId, identity);
  }
  for (const obs of observations) {
    const ref: ObjectRef = obs.object;
    const table = ref.table as Table;
    const stableId = identities.get(obs.ifcSourceObjects[0].expressId)!;
    if (rows.has(stableId)) throw Error('IFC 身份重复');
    const params: Record<string, ParamValue> = {};
    const addParam = (key: string, val: unknown) => {
      if (typeof val === 'number' && Number.isFinite(val)) params[key] = val;
    };
    addParam('IFC_EXPORTED_ELEVATION', obs.modelFacts?.exportedElevationM);
    addParam('IFC_NOMINAL_THICKNESS', obs.modelFacts?.nominalThicknessM);
    addParam('IFC_NOMINAL_WIDTH', obs.modelFacts?.nominalWidthM);
    addParam('IFC_NOMINAL_HEIGHT', obs.modelFacts?.nominalHeightM);
    addParam('IFC_HOST_BASE_OFFSET', obs.modelFacts?.ifcOpeningPlacement?.hostBaseOffsetM);
    addParam('IFC_ROOM_FINISH_HEIGHT', obs.qto?.finishHeightM);
    const host = obs.modelFacts?.hostIfcObject;
    const hostedBy = host == null ? null : identities.get(host.expressId);
    if (hostedBy === undefined || (host && valid(host.globalId) && hostedBy !== 'ifc-global:' + host.globalId))
      throw Error('IFC 宿主引用无法解析或标识冲突');
    rows.set(stableId, {
      stableId,
      refKey: objectId(ref),
      slashKey: `${ref.scope}/${ref.table}/${ref.id}`,
      table,
      category: profiles[table].label,
      hostedBy,
      params,
    });
  }
  return { source: 'ifc-import', revision, rows };
}

/**
 * Compare two revisions of a project by stable source identity, distinguishing
 * in-place modification from delete+recreate at the same scoped ref, and generating
 * de-identified change & impact analysis candidates.
 */
export function buildChangePairs(
  beforePath: string,
  afterPath: string,
  projectGroup: string,
  options: { legacyExpressIds?: boolean; changeReasons?: Record<string, string> } = {},
) {
  if (!valid(projectGroup)) throw new Error('需要同源项目组');
  const before = loadRevisionSnapshot(beforePath, options.legacyExpressIds);
  const after = loadRevisionSnapshot(afterPath, options.legacyExpressIds);
  if (before.source !== after.source) throw new Error('跨版本对比需要同源格式（Revit 或 IFC）');
  if (before.revision === after.revision) throw new Error('两版修订号相同，无法构建跨版本变更对');

  const aliases = new Map<string, string>();
  const alias = (stableId: string) => {
    if (!aliases.has(stableId)) aliases.set(stableId, 'E' + (aliases.size + 1));
    return aliases.get(stableId)!;
  };
  for (const id of [...before.rows.keys(), ...after.rows.keys()].sort()) alias(id);

  const reasons = options.changeReasons ?? {};
  const lookupReason = (row: SnapshotRow): { reasonSource: 'change-log' | 'unrecorded'; reason: string | null } => {
    const text = reasons[row.stableId] ?? reasons[row.refKey] ?? reasons[row.slashKey];
    return valid(text) ? { reasonSource: 'change-log', reason: text.trim() } : { reasonSource: 'unrecorded', reason: null };
  };

  // Index hosted children by host stableId across both revisions for impact analysis
  const childrenOf = new Map<string, Set<string>>();
  for (const snap of [before.rows, after.rows]) {
    for (const row of snap.values()) {
      if (!row.hostedBy) continue;
      let set = childrenOf.get(row.hostedBy);
      if (!set) { set = new Set(); childrenOf.set(row.hostedBy, set); }
      set.add(alias(row.stableId));
    }
  }

  const unknown = new Set([...(before.failed ?? []), ...(after.failed ?? [])]);
  function canConfirmAbsence(snapshot: typeof before, row: SnapshotRow) {
    if (snapshot.source === 'ifc-import') return true;
    if (snapshot.complete?.has(row.table) && !unknown.has(row.stableId)) return true;
    unknown.add(row.stableId);
    return false;
  }
  const deletedOnly = new Map<string, SnapshotRow>(); // refKey -> row
  const addedOnly = new Map<string, SnapshotRow>();   // refKey -> row
  const events: ChangeEvent[] = [];
  const skippedMetadata: Record<string, number> = {};

  for (const [id, rowA] of before.rows) {
    const rowB = after.rows.get(id);
    if (!rowB) {
      if (canConfirmAbsence(after, rowA)) deletedOnly.set(rowA.refKey, rowA);
      continue;
    }
    if (before.source === 'ifc-import' && rowA.table !== rowB.table) throw Error('IFC 同一身份对应不同对象表');
    const changedFields: FieldDelta[] = [];
    const keys = new Set([...Object.keys(rowA.params), ...Object.keys(rowB.params)]);
    for (const key of [...keys].sort()) {
      const a = rowA.params[key] ?? null;
      const b = rowB.params[key] ?? null;
      if (changedValue(a, b)) {
        changedFields.push({ field: key, before: a, after: b });
      }
    }
    const fields = new Set([...Object.keys(rowA.metadata ?? {}), ...Object.keys(rowB.metadata ?? {})]);
    for (const field of fields) {
      const a = rowA.metadata?.[field], b = rowB.metadata?.[field];
      if (a === undefined || b === undefined || (['room', 'fromRoom', 'toRoom', 'space'].includes(field) &&
          rowA.metadata?.phaseCreated !== rowB.metadata?.phaseCreated)) {
        skippedMetadata[field] = (skippedMetadata[field] ?? 0) + 1;
        continue;
      }
      if (a === b) continue;
      changedFields.push({ field, before: a === null ? null : alias(a), after: b === null ? null : alias(b) });
    }
    if (rowA.hostedBy !== rowB.hostedBy) {
      changedFields.push({
        field: 'hostedBy',
        before: rowA.hostedBy ? alias(rowA.hostedBy) : null,
        after: rowB.hostedBy ? alias(rowB.hostedBy) : null,
      });
    }
    if (changedFields.length > 0) {
      events.push({
        kind: 'modified',
        object: alias(id),
        category: rowB.category,
        changedFields,
        impactedChildren: [...(childrenOf.get(id) ?? [])].sort(),
        ...lookupReason(rowB),
      });
    }
  }

  for (const [id, rowB] of after.rows) {
    if (!before.rows.has(id) && canConfirmAbsence(before, rowB)) addedOnly.set(rowB.refKey, rowB);
  }

  // Detect delete + recreate at the same scoped ref with different stable identity
  for (const [refKey, rowA] of deletedOnly) {
    const rowB = addedOnly.get(refKey);
    if (rowB && rowA.table === rowB.table) {
      addedOnly.delete(refKey);
      const impacted = new Set([...(childrenOf.get(rowA.stableId) ?? []), ...(childrenOf.get(rowB.stableId) ?? [])]);
      events.push({
        kind: 'recreated',
        object: alias(rowA.stableId),
        replacedBy: alias(rowB.stableId),
        category: rowB.category,
        changedFields: [],
        impactedChildren: [...impacted].sort(),
        ...lookupReason(rowB),
      });
    } else {
      events.push({
        kind: 'deleted',
        object: alias(rowA.stableId),
        category: rowA.category,
        changedFields: [],
        impactedChildren: [...(childrenOf.get(rowA.stableId) ?? [])].sort(),
        ...lookupReason(rowA),
      });
    }
  }

  for (const rowB of addedOnly.values()) {
    events.push({
      kind: 'added',
      object: alias(rowB.stableId),
      category: rowB.category,
      changedFields: [],
      impactedChildren: [],
      ...lookupReason(rowB),
    });
  }

  // Generate change & impact QA candidates
  const candidates: ChangeCandidate[] = [];
  const byChangeKind: Record<ChangeKind, number> = { added: 0, deleted: 0, modified: 0, recreated: 0 };

  for (const ev of events) {
    byChangeKind[ev.kind]++;
    candidates.push({
      kind: 'change-kind',
      evidence: ev,
      question: `在前后版本变更记录中，对象 ${ev.object}（${ev.category}）的变更类型是什么？（added / deleted / modified / recreated）`,
      answer: ev.kind,
    });
    for (const delta of ev.changedFields) {
      if (delta.after === null) continue;
      candidates.push({
        kind: 'change-field',
        evidence: { object: ev.object, category: ev.category, delta },
        question: `对象 ${ev.object} 的字段 ${delta.field} 在变更后的新值是什么？`,
        answer: delta.after,
      });
    }
    if (ev.impactedChildren.length > 0) {
      candidates.push({
        kind: 'change-impact',
        evidence: { object: ev.object, kind: ev.kind, impactedChildren: ev.impactedChildren },
        question: `对象 ${ev.object} 发生 ${ev.kind} 变更时，受影响的宿主子对象共有几个？`,
        answer: ev.impactedChildren.length,
      });
    }
  }

  for (const kind of ['added', 'deleted', 'modified', 'recreated'] as const) {
    if (byChangeKind[kind] === 0) continue;
    candidates.push({
      kind: 'change-count',
      evidence: { events: events.map(e => ({ object: e.object, kind: e.kind, category: e.category })) },
      question: `所列跨版本变更记录中，类型为 ${kind} 的对象有几个？`,
      answer: byChangeKind[kind],
    });
  }

  return {
    manifest: {
      version: 1,
      source: before.source,
      identityBasis: before.source === 'revit-host' ? 'revitUniqueId' :
        options.legacyExpressIds ? 'legacy-expressId-unverified' : 'GlobalId',
      projectGroup: sha(projectGroup.trim()),
      beforeRevisionDigest: sha(before.revision),
      afterRevisionDigest: sha(after.revision),
      beforeCount: before.rows.size,
      afterCount: after.rows.size,
      byChangeKind,
      ...(before.source === 'revit-host' ? { indeterminateObjects: unknown.size } : {}),
      ...(Object.keys(skippedMetadata).length ? { skippedMetadata } : {}),
      recordedReasons: events.filter(e => e.reasonSource === 'change-log').length,
      candidates: candidates.length,
    },
    events,
    candidates,
  };
}
