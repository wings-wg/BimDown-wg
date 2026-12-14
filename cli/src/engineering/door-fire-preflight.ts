import { parseCsvText } from '../utils/csv-text.js';
import { evidenceEnvelopeStatus, objectId, readModelCatalog, safeScopeSegment, type ObjectRef } from './model-catalog.js';
import { feasibilityBlocker, type FeasibilityFinding, type FeasibilityReport, type FeasibilityState } from './feasibility.js';
import { fingerprint } from './fingerprint.js';
import { TOOL_EVIDENCE_PATH, validRef } from './reviewed-evidence.js';
import { textPresent } from './tool-recipes.js';

type Parameter = { status?: string; value?: unknown };
type Property = { source?: string; conflict?: boolean; instance?: Parameter | null; type?: Parameter | null };
type SpaceSide = { status?: string; object?: ObjectRef };
type Observation = {
  object?: ObjectRef;
  revitUniqueId?: string;
  ifcSourceObjects?: unknown;
  modelFacts?: {
    doorFireProtection?: { fireRating?: Property; selfClosing?: Property };
    doorRoomRelation?: {
      source?: string;
      phases?: { phaseRevitUniqueId?: string; from?: SpaceSide; to?: SpaceSide }[];
      adjacentSpaces?: SpaceSide[];
    };
  };
};
export type DoorFireFinding = FeasibilityFinding & { observation?: { index: number; evidence: Observation } };
type Issue = { state: FeasibilityState; code: string; reason: string; fields: string[]; file: string };

function propertyState(property: Property | undefined, valid: (value: unknown) => boolean) {
  const sides = [property?.instance, property?.type];
  const observed = sides.filter(side => side?.status === 'observed');
  const [instance, type] = observed.map(side => typeof side?.value === 'string' ? side.value.trim() : side?.value);
  if (property?.conflict === true || sides.some(side =>
    side != null && (side.status === 'observed' ? !valid(side.value) : side.status !== 'missing' || side.value != null)) ||
    (observed.length === 2 && instance !== type)) return 'semantic-mismatch';
  return textPresent(property?.source) && observed.length ? undefined : 'missing-data';
}

type ProjectReader = (path: string) => string | null | undefined | Promise<string | null | undefined>;

/** Inventory fire door inputs and retain the exact reads used for this snapshot. */
export async function captureDoorFireProjectText(readText: ProjectReader) {
  const snapshot = new Map<string, string | null>();
  const read = async (path: string) => {
    const value = (await readText(path)) ?? null;
    snapshot.set(path, value);
    return value;
  };
  const [metadata, levelCsv, raw] = await Promise.all([
    read('project_metadata.json'), read('global/level.csv'), read(TOOL_EVIDENCE_PATH),
  ]);
  const revision = metadata && JSON.parse(metadata.replace(/^\uFEFF/, ''))?.engineering_revision;
  if (levelCsv === null) throw new Error('缺少楼层目录 global/level.csv。');
  const parse = (value: string) => parseCsvText(value).rows;
  const levels = parse(levelCsv).map(row => ({ id: row.id, name: row.name || row.id }));
  if (levels.some(level => !safeScopeSegment(level.id)) || new Set(levels.map(level => level.id)).size !== levels.length)
    throw new Error('楼层目录存在无效或重复 ID。');
  if (!levels.some(level => level.id === 'global')) levels.push({ id: 'global', name: 'global' });
  const catalog = await readModelCatalog(read, levels, ['door', 'space'], parse);
  const parseEvidence = () => {
    try { return raw === null ? undefined : JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { return null; }
  };
  const document = parseEvidence() as { observations?: Observation[] } | undefined | null;
  const envelope = evidenceEnvelopeStatus(document, revision);
  const observed = new Map<string, { index: number; evidence: Observation }>();
  const duplicates = new Set<string>();
  if (envelope === 'current' && Array.isArray(document?.observations)) {
    document.observations.forEach((evidence, index) => {
      if (!validRef(evidence?.object) || evidence.object?.table !== 'door') return;
      const key = objectId(evidence.object);
      if (observed.has(key)) duplicates.add(key);
      else observed.set(key, { index, evidence });
    });
  }
  const results: DoorFireFinding[] = [];
  const base = { ruleId: 'GG-12', ruleVersion: null, phase: 'preflight' } as const;
  const finding = (object: ObjectRef | null, issues: Issue[], observation?: DoorFireFinding['observation']): DoorFireFinding => {
    const primary = issues.find(issue => issue.state === 'semantic-mismatch') ?? issues[0];
    return { ...base, object, state: primary.state, reason: primary.reason,
      blockers: issues.map(({ state, code, fields, file }) => ({ ...feasibilityBlocker(state, code), fields, file })),
      ...(observation && { observation }) };
  };
  for (const [key, { object }] of catalog.objects) {
    if (object.table !== 'door') continue;
    const doorFile = `${object.scope}/door.csv`;
    const issues: Issue[] = [];
    const evidenceIssue = (state: FeasibilityState, code: string, reason: string, fields: string[]) =>
      issues.push({ state, code, reason, fields, file: TOOL_EVIDENCE_PATH });
    if (catalog.ambiguous.has(key)) {
      results.push(finding(object, [{ state: 'semantic-mismatch', code: 'duplicate-door', reason: '门编号在同表中重复。',
        fields: ['id'], file: doorFile }]));
      continue;
    }
    if (envelope !== 'current') {
      const state = raw === null ? 'missing-data' : envelope === 'stale' ? 'stale-version' : 'semantic-mismatch';
      evidenceIssue(state, raw === null ? 'evidence-missing' : `evidence-${envelope}`, '缺少可用的同版工程证据。', ['modelRevision']);
      results.push(finding(object, issues));
      continue;
    }
    const observation = observed.get(key);
    if (!observation || duplicates.has(key)) {
      evidenceIssue(observation ? 'semantic-mismatch' : 'missing-data', observation ? 'duplicate-observation' : 'missing-observation',
        observation ? '同一门有重复观测。' : '没有绑定到此门的观测。', ['observations.object']);
      results.push(finding(object, issues));
      continue;
    }
    const facts = observation.evidence.modelFacts;
    for (const [field, label, state] of [
      ['fireRating', '耐火等级', propertyState(facts?.doorFireProtection?.fireRating, textPresent)],
      ['selfClosing', '自闭配置', propertyState(facts?.doorFireProtection?.selfClosing, value => typeof value === 'boolean')],
    ] as const) {
      if (state) evidenceIssue(state, `${field}-${state === 'missing-data' ? 'missing' : 'conflict'}`,
        `${label}${state === 'missing-data' ? '缺少可读观测。' : '的实例、类型或记录状态存在冲突。'}`,
        [`modelFacts.doorFireProtection.${field}`]);
    }
    const relation = facts?.doorRoomRelation;
    const bindsSpace = (side?: SpaceSide) => {
      if (side?.status !== 'bound' || !validRef(side.object) || side.object?.table !== 'space') return false;
      const key = objectId(side.object);
      return catalog.objects.has(key) && !catalog.ambiguous.has(key);
    };
    const phaseBound = Array.isArray(relation?.phases) && relation.phases.some(phase =>
      textPresent(phase?.phaseRevitUniqueId) && (bindsSpace(phase.from) || bindsSpace(phase.to)));
    const ifcBound = Array.isArray(relation?.adjacentSpaces) && relation.adjacentSpaces.some(bindsSpace);
    if (!textPresent(relation?.source) || (!phaseBound && !ifcBound))
      evidenceIssue('missing-data', 'door-space-unbound', '没有可定位的相邻空间。', ['modelFacts.doorRoomRelation']);
    evidenceIssue('applicability-unconfirmed', 'door-use-review-required',
      '需确认项目阶段、相邻空间用途和本条适用性，并复核防火属性。', ['applicability']);
    results.push(finding(object, issues, observation));
  }
  for (const path of catalog.missingIds) {
    if (path.endsWith('/door.csv')) results.push(finding(null, [{ state: 'missing-data', code: 'door-id-missing',
      reason: '门表存在缺少 ID 的记录。', fields: ['id'], file: path }]));
  }
  if (!results.length) results.push(finding(null, [{ state: 'missing-data', code: 'no-doors', reason: '未找到可预检的门对象。',
    fields: ['id'], file: '<楼层>/door.csv' }]));
  await Promise.all([...snapshot].map(async ([path, original]) => {
    if (((await readText(path)) ?? null) !== original) throw new Error('项目文件在读取防火门预检期间发生变化。');
  }));
  const files = [...snapshot].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const preflight: FeasibilityReport<DoorFireFinding> = { version: 1, modelVersion: await fingerprint(files), results };
  return { files, preflight };
}

export async function diagnoseDoorFireProjectText(readText: ProjectReader) {
  return (await captureDoorFireProjectText(readText)).preflight;
}
