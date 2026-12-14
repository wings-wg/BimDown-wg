import { matchesObservationOwner } from './tool-evidence.js';
import type { DataSource } from 'bimdown-editor';
import { WINDOW_SILL_HEIGHT, validateWindowRuleVersion, type ConditionalRequirementRule } from './conditional-requirement.js';
import type { ModelLevel } from './storey-height.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH, type ScopedObjectRow } from './tool-evidence.js';
import { readWindowGuards, windowApplicabilityKey, windowKinds, windowReviewFingerprint, windowSillBasis, windowSillMetres,
  type WindowKind } from './window-sill-protection.js';

type ProjectFiles = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
export type WindowSillReview = {
  decision: '' | 'applies' | 'does-not-apply';
  applicabilitySource: string;
  kind: '' | WindowKind;
  height: string;
  unit: 'm' | 'mm';
  location: string;
  sillSource: string;
  guard: '' | 'provided' | 'missing';
  guardSource: string;
};
export const blankWindowSillReview: WindowSillReview = {
  decision: '', applicabilitySource: '', kind: '', height: '', unit: 'm', location: '', sillSource: '', guard: '', guardSource: '',
};
type Evidence = ReturnType<typeof parseEvidence>;
type Applicability = NonNullable<ReturnType<Evidence['applicability']['get']>>;
type Fact = NonNullable<ReturnType<NonNullable<ReturnType<Evidence['facts']['get']>>['get']>>;
type Guard = NonNullable<ReturnType<ReturnType<typeof readWindowGuards>['records']['get']>>;

export async function readWindowSillReviewEvidence(ds: Pick<ProjectFiles, 'fetchText' | 'listFiles'>, metadata: string | null) {
  const modelRevision: unknown = metadata && JSON.parse(metadata)?.engineering_revision;
  if (typeof modelRevision !== 'string' || !modelRevision.trim())
    throw new Error('项目缺少工程版本标识 engineering_revision，补齐后可保存复核。');
  const raw = await readEngineeringEvidenceText(ds);
  const parsed = parseEvidence(raw, modelRevision);
  const guards = readWindowGuards(parsed.windowGuards);
  if (guards.error) throw new Error(guards.error);
  return { raw, modelRevision, parsed, guards };
}

type ReviewEvidence = Awaited<ReturnType<typeof readWindowSillReviewEvidence>>;

export function windowSillCandidate(evidence: ReviewEvidence, window: ScopedObjectRow, kind: WindowKind) {
  const observation = evidence.parsed.observations.get(objectId(window.object));
  const sample = observation?.modelFacts?.windowSillClearanceSample as {
    status?: string; ownerRevitUniqueId?: string; ownerExpressId?: number; heightM?: number; measurementBasis?: string;
    measurementLocation?: string; sourceReference?: string;
  } | undefined;
  if (sample?.status !== 'unreviewed' || !matchesObservationOwner(observation, sample) || sample.measurementBasis !== windowSillBasis(kind) ||
      typeof sample.heightM !== 'number' || !Number.isFinite(sample.heightM) || sample.heightM < 0 ||
      typeof sample.measurementLocation !== 'string' || !sample.measurementLocation.trim() ||
      typeof sample.sourceReference !== 'string' || !sample.sourceReference.trim()) return undefined;
  return { height: String(sample.heightM), unit: 'm' as const, location: sample.measurementLocation,
    sillSource: `${observation?.revitUniqueId ? 'Revit' : 'IFC'} 工程证据 · ${window.object.scope}/window/${window.object.id} · ${sample.sourceReference}` };
}

export function getWindowSillReview(evidence: ReviewEvidence, window: ScopedObjectRow, rule: ConditionalRequirementRule, digest: string):
  { draft: WindowSillReview; saved: boolean; stale: boolean } {
  const key = objectId(window.object);
  const appliesKey = windowApplicabilityKey(window.object, rule);
  if (evidence.parsed.duplicate.has(appliesKey) || evidence.parsed.duplicate.has(JSON.stringify([key, WINDOW_SILL_HEIGHT])) ||
    evidence.guards.repeated.has(key)) throw new Error('该窗有重复的适用性、净高或防护记录，请先处理冲突。');
  const decision = evidence.parsed.applicability.get(appliesKey);
  const datum = evidence.parsed.facts.get(key)?.get(WINDOW_SILL_HEIGHT);
  const guard = evidence.guards.records.get(key);
  const stale = (stored: unknown) => stored !== undefined && stored !== digest;
  if (stale(decision?.windowReviewFingerprint)) return { draft: blankWindowSillReview, saved: false, stale: true };
  const kind = typeof decision?.windowKind === 'string' && Object.hasOwn(windowKinds, decision.windowKind) ? decision.windowKind as WindowKind : '';
  const sill = kind && datum?.confirmed && datum.value >= 0 && datum.windowSillBasis === windowSillBasis(kind) &&
    !stale(datum.windowReviewFingerprint) ? datum : undefined;
  const matchedGuard = sill && guard?.confirmed && guard.location === sill.measurementGroup && !stale(guard.windowReviewFingerprint) ? guard : undefined;
  const draft: WindowSillReview = { decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '', kind,
    height: sill ? String(sill.value) : '', unit: sill?.unit ?? 'm', location: sill?.measurementGroup ?? '', sillSource: sill?.source ?? '',
    guard: matchedGuard ? (matchedGuard.provided ? 'provided' : 'missing') : '', guardSource: matchedGuard?.source ?? '' };
  return { draft, saved: !!decision, stale: decision?.decision === 'applies' &&
    (stale(datum?.windowReviewFingerprint) || stale(guard?.windowReviewFingerprint)) };
}

export function triggersWindowGuard(draft: WindowSillReview, rule: ConditionalRequirementRule) {
  const height = Number(draft.height);
  return !!draft.height.trim() && Number.isFinite(height) && height >= 0 && windowSillMetres(height, draft.unit) < rule.sillThreshold;
}

function storeWindowSillReview(evidence: ReviewEvidence, window: ScopedObjectRow, rule: ConditionalRequirementRule,
  digest: string, draft: WindowSillReview) {
  getWindowSillReview(evidence, window, rule, digest);
  const applicabilitySource = draft.applicabilitySource.trim();
  if (!draft.decision || !applicabilitySource) throw new Error('请选择适用性并填写复核依据。');
  const value = evidence.raw === null
    ? { version: 1, modelRevision: evidence.modelRevision, measurements: [], applicability: [] }
    : JSON.parse(evidence.raw);
  const appliesKey = windowApplicabilityKey(window.object, rule);
  const applicability = (value.applicability as Applicability[]).filter(entry =>
    JSON.stringify([objectId(entry.object), entry.ruleId, entry.ruleVersion, entry.applicability]) !== appliesKey);
  const entry: Applicability = { object: window.object, ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability,
    decision: draft.decision, source: applicabilitySource, windowReviewFingerprint: digest };
  value.applicability = [...applicability, entry];
  if (draft.decision === 'applies') {
    const height = Number(draft.height);
    const location = draft.location.trim();
    const source = draft.sillSource.trim();
    if (!draft.kind || !Object.hasOwn(windowKinds, draft.kind)) throw new Error('请选择已复核的窗型。');
    if (!draft.height.trim() || !Number.isFinite(height) || height < 0 || !['m', 'mm'].includes(draft.unit) || !location || !source)
      throw new Error('请填写非负净高、单位、量测部位编号及来源。');
    entry.windowKind = draft.kind;
    const key = objectId(window.object);
    const measurements = (value.measurements as Fact[]).filter(fact => fact.concept !== WINDOW_SILL_HEIGHT || objectId(fact.object) !== key);
    const sill: Fact = { object: window.object, concept: WINDOW_SILL_HEIGHT, value: height, unit: draft.unit,
      measurementGroup: location, windowSillBasis: windowSillBasis(draft.kind), source, confirmed: true, windowReviewFingerprint: digest };
    value.measurements = [...measurements, sill];
    if (triggersWindowGuard(draft, rule)) {
      const guards = (value.windowGuards as Guard[] | undefined) ?? [];
      const guardSource = draft.guardSource.trim();
      if (draft.guard) {
        if (!['provided', 'missing'].includes(draft.guard) || !guardSource) throw new Error('请选择防护状态并填写复核依据。');
        value.windowGuards = [...guards.filter(guard => objectId(guard.object) !== key), {
          object: window.object, location, provided: draft.guard === 'provided', confirmed: true,
          source: guardSource, windowReviewFingerprint: digest,
        }];
      } else if (guards.length) value.windowGuards = guards.map(guard =>
        objectId(guard.object) === key && guard.location === location ? { ...guard, confirmed: false } : guard);
    }
  }
  const text = JSON.stringify(value, null, 2) + '\n';
  parseEvidence(text, evidence.modelRevision);
  return text;
}

export async function saveWindowSillReview(ds: ProjectFiles, window: ScopedObjectRow, level: ModelLevel, rule: ConditionalRequirementRule,
  evidence: ReviewEvidence, modelFiles: ReadonlyMap<string, string | null>, draft: WindowSillReview) {
  await validateWindowRuleVersion(rule);
  if (rule.semantics && !rule.reviewed) throw new Error('外窗规则须先审核。');
  const write = async () => {
    const [raw, files] = await Promise.all([readEngineeringEvidenceText(ds),
      Promise.all([...modelFiles].map(async ([path, reviewed]) => [await ds.fetchText(path), reviewed]))]);
    if (raw !== evidence.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (files.some(([current, reviewed]) => current !== reviewed)) throw new Error('外窗或楼层记录已变化，请刷新后再复核。');
    const digest = await windowReviewFingerprint(level, window.row);
    const text = storeWindowSillReview(evidence, window, rule, digest, draft);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    const parsed = parseEvidence(text, evidence.modelRevision);
    return { raw: text, modelRevision: evidence.modelRevision, parsed, guards: readWindowGuards(parsed.windowGuards) };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
