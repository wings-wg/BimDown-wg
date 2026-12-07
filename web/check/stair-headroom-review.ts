import type { DataSource } from 'bimdown-editor';
import { stairHeadroomBranches, stairHeadroomTables, validateStairHeadroomRuleVersion, type ComponentMinimumRule } from './component-minimum.js';
import { readStairHeadroomCoverage, type readStairHeadroomInventory, type StairHeadroomCoverage } from './stair-headroom.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH } from './tool-evidence.js';

type ProjectFiles = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
type Inventory = Awaited<ReturnType<typeof readStairHeadroomInventory>>;
export type StairReviewObject = Inventory['objects'] extends Map<string, infer T> ? T : never;
export type StairHeadroomReview = {
  decision: '' | 'applies' | 'does-not-apply';
  applicabilitySource: string;
  height: string;
  unit: 'm' | 'mm';
  location: string;
  measurementSource: string;
  coversStructure: boolean;
  coversServices: boolean;
  coverageSource: string;
};
export const blankStairHeadroomReview: StairHeadroomReview = {
  decision: '', applicabilitySource: '', height: '', unit: 'm', location: '', measurementSource: '',
  coversStructure: false, coversServices: false, coverageSource: '',
};
const applicabilityKey = (object: Parameters<typeof objectId>[0], rule: Pick<ComponentMinimumRule, 'id' | 'version' | 'applicability'>) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
type Evidence = ReturnType<typeof parseEvidence>;
type Applicability = NonNullable<ReturnType<Evidence['applicability']['get']>>;
type Fact = NonNullable<ReturnType<NonNullable<ReturnType<Evidence['facts']['get']>>['get']>>;

export async function readStairHeadroomReviewEvidence(ds: Pick<ProjectFiles, 'fetchText' | 'listFiles'>, metadata: string | null) {
  const modelRevision: unknown = metadata && JSON.parse(metadata)?.engineering_revision;
  if (typeof modelRevision !== 'string' || !modelRevision.trim())
    throw new Error('项目缺少工程版本标识 engineering_revision，补齐后可保存复核。');
  const raw = await readEngineeringEvidenceText(ds);
  const parsed = parseEvidence(raw, modelRevision);
  return { raw, modelRevision, parsed, coverage: readStairHeadroomCoverage(parsed.stairHeadroomCoverage) };
}
type ReviewEvidence = Awaited<ReturnType<typeof readStairHeadroomReviewEvidence>>;

export function getStairHeadroomReview(evidence: ReviewEvidence, target: StairReviewObject, rule: ComponentMinimumRule):
  { draft: StairHeadroomReview; saved: boolean; stale: boolean } {
  const key = objectId(target.object);
  const scopeKey = applicabilityKey(target.object, rule);
  const concept = stairHeadroomBranches[stairHeadroomTables[target.object.table]].concept;
  if (evidence.parsed.duplicate.has(scopeKey) || evidence.parsed.duplicate.has(JSON.stringify([key, concept])) ||
      evidence.coverage.repeated.has(key)) throw new Error('该构件有重复的适用性、净高或障碍覆盖记录，请先处理冲突。');
  const decision = evidence.parsed.applicability.get(scopeKey);
  const datum = evidence.parsed.facts.get(key)?.get(concept);
  const coverage = evidence.coverage.byObject.get(key);
  const stale = (stamp: unknown) => stamp !== undefined && stamp !== target.reviewFingerprint;
  if (stale(decision?.stairReviewFingerprint)) return { draft: blankStairHeadroomReview, saved: false, stale: true };
  const height = datum?.confirmed && datum.value > 0 && !stale(datum.stairReviewFingerprint) ? datum : undefined;
  const matched = height && coverage?.confirmed && !stale(coverage.stairReviewFingerprint) && coverage.location === height.measurementGroup
    ? coverage : undefined;
  return { draft: { decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '',
    height: height ? String(height.value) : '', unit: height?.unit ?? 'm', location: height?.measurementGroup ?? '',
    measurementSource: height?.source ?? '', coversStructure: matched?.coversStructure ?? false,
    coversServices: matched?.coversServices ?? false, coverageSource: matched?.source ?? '' }, saved: !!decision,
    stale: decision?.decision === 'applies' && (stale(datum?.stairReviewFingerprint) || stale(coverage?.stairReviewFingerprint)) };
}

function storeReview(evidence: ReviewEvidence, target: StairReviewObject, rule: ComponentMinimumRule, draft: StairHeadroomReview) {
  getStairHeadroomReview(evidence, target, rule);
  if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim())
    throw new Error('请选择适用性并填写复核依据。');
  const value = evidence.raw === null
    ? { version: 1, modelRevision: evidence.modelRevision, measurements: [], applicability: [] }
    : JSON.parse(evidence.raw);
  const key = objectId(target.object);
  const stamp = { stairReviewFingerprint: target.reviewFingerprint };
  value.applicability = [...(value.applicability as Applicability[]).filter(entry => applicabilityKey(entry.object, {
    id: entry.ruleId, version: entry.ruleVersion, applicability: entry.applicability,
  }) !== applicabilityKey(target.object, rule)), { object: target.object, ruleId: rule.id, ruleVersion: rule.version,
    applicability: rule.applicability, decision: draft.decision, source: draft.applicabilitySource.trim(), ...stamp }];
  if (draft.decision === 'applies') {
    const height = Number(draft.height);
    const location = draft.location.trim();
    if (!draft.height.trim() || !Number.isFinite(height) || height <= 0 || !['m', 'mm'].includes(draft.unit) ||
        !location || !draft.measurementSource.trim() || !draft.coverageSource.trim() ||
        typeof draft.coversStructure !== 'boolean' || typeof draft.coversServices !== 'boolean')
      throw new Error('请填写正的最低垂直净高、单位、测点及量测和障碍覆盖的复核来源。');
    const concept = stairHeadroomBranches[stairHeadroomTables[target.object.table]].concept;
    value.measurements = [...(value.measurements as Fact[]).filter(fact => fact.concept !== concept || objectId(fact.object) !== key), {
      object: target.object, concept, value: height, unit: draft.unit, source: draft.measurementSource.trim(),
      measurementGroup: location, confirmed: true, ...stamp,
    }];
    value.stairHeadroomCoverage = [...(value.stairHeadroomCoverage ?? []).filter((entry: StairHeadroomCoverage) => objectId(entry.object) !== key), {
      object: target.object, location, confirmed: true, coversStructure: draft.coversStructure, coversServices: draft.coversServices,
      source: draft.coverageSource.trim(), ...stamp,
    }];
  }
  const text = JSON.stringify(value, null, 2) + '\n';
  parseEvidence(text, evidence.modelRevision);
  return text;
}

export async function saveStairHeadroomReview(ds: ProjectFiles, inventory: Inventory, key: string, rule: ComponentMinimumRule,
  evidence: ReviewEvidence, modelFiles: ReadonlyMap<string, string | null>, draft: StairHeadroomReview) {
  await validateStairHeadroomRuleVersion(rule);
  if (rule.semantics && !rule.reviewed) throw new Error('楼梯净空规则须先审核。');
  const write = async () => {
    const target = inventory.objects.get(key);
    if (!target || inventory.duplicates.has(key)) throw new Error('请选择唯一的楼梯构件。');
    const [raw, files] = await Promise.all([readEngineeringEvidenceText(ds),
      Promise.all([...modelFiles].map(async ([path, reviewed]) => [await ds.fetchText(path), reviewed]))]);
    if (raw !== evidence.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (files.some(([current, reviewed]) => current !== reviewed)) throw new Error('楼梯构件、宿主或楼层记录已变化，请刷新后再复核。');
    const text = storeReview(evidence, target, rule, draft);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    const parsed = parseEvidence(text, evidence.modelRevision);
    return { raw: text, modelRevision: evidence.modelRevision, parsed, coverage: readStairHeadroomCoverage(parsed.stairHeadroomCoverage) };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
