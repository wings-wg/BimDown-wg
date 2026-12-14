import { matchesObservationOwner } from './tool-evidence.js';
import type { DataSource } from 'bimdown-editor';
import { DOOR_WIDTH, doorUses, doorReviewFingerprint, validateDoorWidthRuleVersion, type DoorUse, type DoorWidthRule } from './door-width.js';
import type { ModelLevel } from './storey-height.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH, type ScopedObjectRow } from './tool-evidence.js';

type ProjectFiles = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
export type DoorWidthReview = {
  decision: '' | 'applies' | 'does-not-apply';
  applicabilitySource: string;
  use: '' | DoorUse;
  width: string;
  unit: 'm' | 'mm';
  openingAngle: string;
  measurementLine: string;
  setupSource: string;
  widthSource: string;
};
export const blankDoorWidthReview: DoorWidthReview = {
  decision: '', applicabilitySource: '', use: '', width: '', unit: 'm', openingAngle: '', measurementLine: '', setupSource: '', widthSource: '',
};
export { doorReviewFingerprint } from './door-width.js';
export const doorApplicabilityKey = (object: ScopedObjectRow['object'], rule: Pick<DoorWidthRule, 'id' | 'version' | 'applicability'>) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
type Evidence = ReturnType<typeof parseEvidence>;
type Applicability = NonNullable<ReturnType<Evidence['applicability']['get']>>;
type Fact = NonNullable<ReturnType<NonNullable<ReturnType<Evidence['facts']['get']>>['get']>>;

export async function readDoorWidthReviewEvidence(ds: Pick<ProjectFiles, 'fetchText' | 'listFiles'>, metadata: string | null) {
  const modelRevision: unknown = metadata && JSON.parse(metadata)?.engineering_revision;
  if (typeof modelRevision !== 'string' || !modelRevision.trim())
    throw new Error('项目缺少工程版本标识 engineering_revision，补齐后可保存复核。');
  const raw = await readEngineeringEvidenceText(ds);
  return { raw, modelRevision, parsed: parseEvidence(raw, modelRevision) };
}
type ReviewEvidence = Awaited<ReturnType<typeof readDoorWidthReviewEvidence>>;

export function doorClearWidthCandidate(evidence: ReviewEvidence, door: ScopedObjectRow): Partial<DoorWidthReview> | undefined {
  const observation = evidence.parsed.observations.get(objectId(door.object));
  const sample = observation?.modelFacts?.doorClearWidthSample as {
    status?: string; ownerRevitUniqueId?: string; ownerExpressId?: number; widthM?: number; openingAngleDeg?: number;
    measurementLine?: string; sourceReference?: string;
  } | undefined;
  if (sample?.status !== 'unreviewed' || !matchesObservationOwner(observation, sample) ||
      typeof sample.widthM !== 'number' || !Number.isFinite(sample.widthM) || sample.widthM <= 0 ||
      typeof sample.openingAngleDeg !== 'number' || !Number.isFinite(sample.openingAngleDeg) ||
      sample.openingAngleDeg <= 0 || sample.openingAngleDeg > 180 ||
      typeof sample.measurementLine !== 'string' || !sample.measurementLine.trim() ||
      typeof sample.sourceReference !== 'string' || !sample.sourceReference.trim()) return undefined;
  const source = `${observation?.revitUniqueId ? 'Revit' : 'IFC'} 工程证据 · ${door.object.scope}/door/${door.object.id} · ${sample.sourceReference}`;
  return { width: String(sample.widthM), unit: 'm', openingAngle: String(sample.openingAngleDeg),
    measurementLine: sample.measurementLine, setupSource: source, widthSource: source };
}

export function getDoorWidthReview(evidence: ReviewEvidence, door: ScopedObjectRow, rule: DoorWidthRule, digest: string):
  { draft: DoorWidthReview; saved: boolean; stale: boolean } {
  const key = objectId(door.object);
  const scopeKey = doorApplicabilityKey(door.object, rule);
  if (evidence.parsed.duplicate.has(scopeKey) || evidence.parsed.duplicate.has(JSON.stringify([key, DOOR_WIDTH])) ||
      evidence.parsed.duplicate.has(key)) throw new Error('该门有重复的适用性、净宽或用途记录，请先处理冲突。');
  const decision = evidence.parsed.applicability.get(scopeKey);
  const datum = evidence.parsed.facts.get(key)?.get(DOOR_WIDTH);
  const setup = evidence.parsed.classifications.get(key);
  const stale = (stored: unknown) => stored !== undefined && stored !== digest;
  if (stale(decision?.doorReviewFingerprint)) return { draft: blankDoorWidthReview, saved: false, stale: true };
  const classification = setup?.confirmed && !stale(setup.doorReviewFingerprint) ? setup : undefined;
  const width = datum?.confirmed && datum.value > 0 && !stale(datum.doorReviewFingerprint) ? datum : undefined;
  return { draft: { decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '', use: classification?.use ?? '',
    width: width ? String(width.value) : '', unit: width?.unit ?? 'm', openingAngle: classification ? String(classification.openingAngleDeg) : '',
    measurementLine: classification?.measurementLine ?? '', setupSource: classification?.source ?? '', widthSource: width?.source ?? '' },
    saved: !!decision, stale: decision?.decision === 'applies' && (stale(setup?.doorReviewFingerprint) || stale(datum?.doorReviewFingerprint)) };
}

function storeDoorWidthReview(evidence: ReviewEvidence, door: ScopedObjectRow, rule: DoorWidthRule, digest: string, draft: DoorWidthReview) {
  if (door.object.table !== 'door') throw new Error('请选择有效的门对象。');
  getDoorWidthReview(evidence, door, rule, digest);
  if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim())
    throw new Error('请选择适用性并填写复核依据。');
  const value = evidence.raw === null
    ? { version: 1, modelRevision: evidence.modelRevision, measurements: [], applicability: [] }
    : JSON.parse(evidence.raw);
  const key = objectId(door.object);
  const applicability = (value.applicability as Applicability[]).filter(entry => doorApplicabilityKey(entry.object, {
    id: entry.ruleId, version: entry.ruleVersion, applicability: entry.applicability,
  }) !== doorApplicabilityKey(door.object, rule));
  value.applicability = [...applicability, { object: door.object, ruleId: rule.id, ruleVersion: rule.version,
    applicability: rule.applicability, decision: draft.decision, source: draft.applicabilitySource.trim(), doorReviewFingerprint: digest }];
  if (draft.decision === 'applies') {
    const width = Number(draft.width);
    const angle = Number(draft.openingAngle);
    if (!draft.use || !Object.hasOwn(doorUses, draft.use) || !draft.width.trim() || !Number.isFinite(width) || width <= 0 ||
        !['m', 'mm'].includes(draft.unit) || !draft.openingAngle.trim() || !Number.isFinite(angle) || angle <= 0 || angle > 180 ||
        !draft.measurementLine.trim() || !draft.setupSource.trim() || !draft.widthSource.trim())
      throw new Error('请填写门用途、正净宽、单位、有效开启角（0°以上且不超过180°）、测线及复核来源。');
    value.doorUses = [...(value.doorUses ?? []).filter((entry: { object: ScopedObjectRow['object'] }) => objectId(entry.object) !== key), {
      object: door.object, use: draft.use, openingAngleDeg: angle, measurementLine: draft.measurementLine.trim(),
      source: draft.setupSource.trim(), confirmed: true, doorReviewFingerprint: digest,
    }];
    value.measurements = [...(value.measurements as Fact[]).filter(fact => fact.concept !== DOOR_WIDTH || objectId(fact.object) !== key), {
      object: door.object, concept: DOOR_WIDTH, value: width, unit: draft.unit, measurementGroup: draft.measurementLine.trim(),
      source: draft.widthSource.trim(), confirmed: true, doorReviewFingerprint: digest,
    }];
  }
  const text = JSON.stringify(value, null, 2) + '\n';
  parseEvidence(text, evidence.modelRevision);
  return text;
}

export async function saveDoorWidthReview(ds: ProjectFiles, door: ScopedObjectRow, level: ModelLevel, rule: DoorWidthRule,
  evidence: ReviewEvidence, modelFiles: ReadonlyMap<string, string | null>, draft: DoorWidthReview) {
  await validateDoorWidthRuleVersion(rule);
  if (rule.semantics && !rule.reviewed) throw new Error('门净宽规则须先审核。');
  const write = async () => {
    if (door.object.scope !== level.id) throw new Error('门与复核楼层不匹配。');
    const [raw, files] = await Promise.all([readEngineeringEvidenceText(ds),
      Promise.all([...modelFiles].map(async ([path, reviewed]) => [await ds.fetchText(path), reviewed]))]);
    if (raw !== evidence.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (files.some(([current, reviewed]) => current !== reviewed)) throw new Error('门或楼层记录已变化，请刷新后再复核。');
    const text = storeDoorWidthReview(evidence, door, rule, await doorReviewFingerprint(level, door.row), draft);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    return { raw: text, modelRevision: evidence.modelRevision, parsed: parseEvidence(text, evidence.modelRevision) };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
