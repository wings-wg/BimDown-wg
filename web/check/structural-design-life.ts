import { runScalarRuleSet, type ScalarRuleSet } from './core/rule-set.js';
import { STRUCTURAL_DESIGN_LIFE } from './core/index.js';
import { textPresent } from './core/tool-recipes.js';
import { objectId, type parseEvidence } from './tool-evidence.js';
import { writeProjectReviewEvidence, type ProjectReviewEvidence, type ProjectReviewFiles } from './project-review-evidence.js';

type Rule = ScalarRuleSet['rules'][number];
type Evidence = ReturnType<typeof parseEvidence>;
type WorkingLife = { projectId: string; concept: typeof STRUCTURAL_DESIGN_LIFE; unit: 'year'; value: number;
  source: string; coverageSource: string; complete: true; confirmed: true };
export type StructuralLifeReview = { decision: '' | 'applies' | 'does-not-apply'; applicabilitySource: string;
  years: string; source: string; coverageSource: string; complete: boolean };
export const blankStructuralLifeReview: StructuralLifeReview = {
  decision: '', applicabilitySource: '', years: '', source: '', coverageSource: '', complete: false,
};

function projectObject(id: string) { return { scope: 'global', table: 'project', id }; }

function readWorkingLife(value: unknown, projectId: string) {
  const fact = value as Partial<WorkingLife> | undefined;
  return fact?.projectId === projectId && fact.concept === STRUCTURAL_DESIGN_LIFE && fact.unit === 'year' &&
    typeof fact.value === 'number' && Number.isSafeInteger(fact.value) && fact.value > 0 &&
    fact.complete === true && fact.confirmed === true && textPresent(fact.source) && textPresent(fact.coverageSource)
    ? fact as WorkingLife : undefined;
}

function applicationKey(projectId: string, rule: Rule) {
  return JSON.stringify([objectId(projectObject(projectId)), rule.id, rule.version, rule.applicability]);
}

export function checkStructuralDesignLife(rule: Rule, projectId: string | undefined, modelVersion: string,
  evidence: Evidence | undefined, evidenceError: string | undefined) {
  const key = projectId && applicationKey(projectId, rule);
  const repeated = !!key && evidence?.duplicate.has(key);
  const applicability = key && !repeated && evidence?.applicability.get(key);
  const fact = projectId && readWorkingLife(evidence?.structuralDesignLife, projectId);
  const targets = projectId ? [{ object: projectObject(projectId), applicability: applicability ? [applicability] : [],
    measurements: fact ? [{ ...fact, source: `${fact.source} · 覆盖依据 ${fact.coverageSource}` }] : [] }] : [];
  const [result] = runScalarRuleSet({ rules: [rule] }, { modelVersion, targets }).results;
  const row = { ...result, name: '整项目住宅结构设计工作年限', resultScope: 'project' as const };
  if (row.status !== 'indeterminate') return row;
  if (evidenceError) return { ...row, reason: evidenceError, blocker: 'invalid-evidence' as const };
  if (repeated) return { ...row, reason: '同一项目和规则的适用性记录重复。', blocker: 'input-conflict' as const };
  if (projectId && !applicability) return { ...row, reason: '请确认本版本规则的项目适用性。', blocker: 'confirm-applicability' as const };
  return { ...row, reason: '需项目编号和覆盖全部适用住宅结构的最短设计工作年限及复核来源。',
    blocker: 'confirm-structural-design-life' as const };
}

export function getStructuralLifeReview(snapshot: ProjectReviewEvidence, rule: Rule): StructuralLifeReview {
  const projectId = snapshot.projectId.trim();
  const key = applicationKey(projectId, rule);
  if (snapshot.parsed.duplicate.has(key)) throw new Error('项目适用性记录重复，请先处理冲突。');
  const entry = snapshot.parsed.applicability.get(key);
  const fact = readWorkingLife(snapshot.parsed.structuralDesignLife, projectId);
  return { decision: entry?.decision ?? '', applicabilitySource: entry?.source ?? '',
    years: fact ? String(fact.value) : '', source: fact?.source ?? '', coverageSource: fact?.coverageSource ?? '', complete: !!fact };
}

export function saveStructuralLifeReview(ds: ProjectReviewFiles, snapshot: ProjectReviewEvidence, rule: Rule, draft: StructuralLifeReview) {
  return writeProjectReviewEvidence(ds, snapshot, () => {
    getStructuralLifeReview(snapshot, rule);
    if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim())
      throw new Error('请选择项目适用性并填写依据。');
    const projectId = snapshot.projectId.trim();
    const sidecar = snapshot.raw === null ? { version: 1, modelRevision: snapshot.modelRevision, measurements: [], applicability: [] }
      : JSON.parse(snapshot.raw);
    const key = applicationKey(projectId, rule);
    type Decision = NonNullable<ReturnType<Evidence['applicability']['get']>>;
    sidecar.applicability = [...(sidecar.applicability as Decision[]).filter(entry =>
      JSON.stringify([objectId(entry.object), entry.ruleId, entry.ruleVersion, entry.applicability]) !== key),
    { object: projectObject(projectId), ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability,
      decision: draft.decision, source: draft.applicabilitySource.trim() }];
    if (draft.decision === 'applies') {
      const fact = readWorkingLife({ projectId, concept: STRUCTURAL_DESIGN_LIFE, unit: 'year', value: /^\d+$/.test(draft.years.trim())
        ? Number(draft.years) : NaN, source: draft.source.trim(), coverageSource: draft.coverageSource.trim(),
        complete: draft.complete, confirmed: true }, projectId);
      if (!fact) throw new Error('请填写正整数年限、设计文件来源，确认全部适用住宅结构并填写范围依据。');
      sidecar.structuralDesignLife = fact;
    }
    return JSON.stringify(sidecar, null, 2) + '\n';
  });
}
