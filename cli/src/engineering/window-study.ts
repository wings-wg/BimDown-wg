import { validateReplayDigest } from './execution-validation.js';
import { WINDOW_PROTECTION_TOOL, type ConditionalRequirementRule } from './conditional-requirement.js';
import type { FeasibilityState } from './feasibility.js';
import { objectId, type ObjectRef } from './model-catalog.js';
import { TOOL_EVIDENCE_PATH, validRef } from './reviewed-evidence.js';
import { studyDigest } from './study.js';
import { textPresent } from './tool-recipes.js';
import { runWindowProjectText } from './window-project.js';

export const WINDOW_STUDY_KIND = 'bimdown-window-study';
type Reference = { state: FeasibilityState; outcome: 'pass' | 'fail' | 'indeterminate' | 'not-applicable'; reasonCode?: string; heightM?: number };
type Annotation = { object: ObjectRef; source: string; expected: Reference };
type Stage = { id: string; evidence: string | null; modelRevision?: string; reference?: Reference & { source: string }; compareTo?: string };
export type WindowStudy = {
  kind: typeof WINDOW_STUDY_KIND; version: 1; id: string; tool: typeof WINDOW_PROTECTION_TOOL;
  rule: ConditionalRequirementRule; model: Record<string, string>;
  evidence: Record<string, { modelRevision: string }>; stages: Stage[]; annotations: Annotation[];
};

function validateStudy(study: WindowStudy) {
  if (study?.kind !== WINDOW_STUDY_KIND || study.version !== 1 || !textPresent(study.id) || study.tool !== WINDOW_PROTECTION_TOOL ||
      !study.rule?.reviewed || !Array.isArray(study.stages) || !study.stages.length || !Array.isArray(study.annotations) || !study.annotations.length ||
      !textPresent(study.model?.['global/level.csv']) || !textPresent(study.model['project_metadata.json']) || !study.evidence)
    throw new Error('外窗基准的模型、审核规则、工具版本或清单无效。');
  const validReference = (ref: Reference) => ref &&
    ['ready', 'missing-data', 'semantic-mismatch', 'not-applicable', 'applicability-unconfirmed', 'stale-version'].includes(ref.state) &&
    (ref.state === 'ready' ? ['pass', 'fail'].includes(ref.outcome) : ref.outcome === (ref.state === 'not-applicable' ? 'not-applicable' : 'indeterminate')) &&
    (ref.reasonCode === undefined || textPresent(ref.reasonCode)) && (ref.heightM === undefined || Number.isFinite(ref.heightM) && ref.heightM >= 0);
  const objects = new Set<string>();
  for (const item of study.annotations) {
    if (!item || !validRef(item.object) || item.object.table !== 'window' || !textPresent(item.source) || !validReference(item.expected) || objects.has(objectId(item.object)))
      throw new Error('外窗参考标注无效或重复。');
    objects.add(objectId(item.object));
  }
  const known = new Set<string>();
  for (const stage of study.stages) {
    if (!stage || !textPresent(stage.id) || known.has(stage.id) ||
        stage.evidence !== null && (!textPresent(stage.evidence) || !Object.hasOwn(study.evidence, stage.evidence) || !textPresent(study.evidence[stage.evidence]?.modelRevision)) ||
        stage.modelRevision !== undefined && (!stage.evidence || !textPresent(stage.modelRevision)) ||
        stage.reference !== undefined && (!validReference(stage.reference) || !textPresent(stage.reference.source)) ||
        stage.compareTo !== undefined && !known.has(stage.compareTo))
      throw new Error('外窗基准阶段无效、重复或引用了未知阶段。');
    known.add(stage.id);
  }
}

type Row = { object: ObjectRef; source: string; expected: Reference; actual: Reference | null; correct: boolean };

function pairRows(before: Row[], after: Row[]) {
  const current = new Map(after.map(row => [objectId(row.object), row]));
  return before.map(row => {
    const next = current.get(objectId(row.object));
    if (!next) throw new Error(`找不到配对窗：${objectId(row.object)}`);
    return { object: row.object, before: row.actual, after: next.actual, changed: studyDigest(row.actual) !== studyDigest(next.actual),
      regression: row.correct && !next.correct, improvement: !row.correct && next.correct };
  });
}

export async function runWindowStudy(input: WindowStudy) {
  const study = JSON.parse(JSON.stringify(input)) as WindowStudy;
  validateStudy(study);
  const results = await Promise.all(study.stages.map(async stage => {
    const evidence = stage.evidence === null ? null : { ...study.evidence[stage.evidence],
      ...(stage.modelRevision && { modelRevision: stage.modelRevision }) };
    const execution = await runWindowProjectText(path => path === TOOL_EVIDENCE_PATH ? evidence && JSON.stringify(evidence)
      : Object.hasOwn(study.model, path) ? study.model[path] : null, study.rule);
    if (execution.mode !== 'execution') throw new Error('外窗基准缺少执行报告。');
    const actual = new Map<string, Reference>();
    execution.results.forEach((result, index) => {
      const key = result.object ? objectId(result.object) : '<unscoped>';
      if (actual.has(key)) throw new Error(`外窗基准出现重复结果：${key}`);
      const diagnostic = execution.feasibility.results[index];
      actual.set(key, { state: diagnostic.state, outcome: result.status,
        ...(diagnostic.blockers[0]?.reasonCode && { reasonCode: diagnostic.blockers[0].reasonCode }),
        ...(result.windowProtection?.sill && { heightM: result.windowProtection.sill.valueM }) });
    });
    const rows = study.annotations.map((annotation): Row => {
      const { object } = annotation;
      const { source, ...expected } = stage.reference ?? { source: annotation.source, ...annotation.expected };
      const key = objectId(object);
      const observed = actual.get(key) ?? null;
      actual.delete(key);
      return { object, source, expected, actual: observed, correct: !!observed && observed.state === expected.state &&
        observed.outcome === expected.outcome && observed.reasonCode === expected.reasonCode && observed.heightM === expected.heightM };
    });
    const unannotated = [...actual.keys()];
    return { id: stage.id, rows, unannotated, matched: !unannotated.length && rows.every(row => row.correct), execution };
  }));
  const byStage = new Map(results.map(result => [result.id, result]));
  const pairs = study.stages.flatMap(({ id, compareTo }) => compareTo === undefined ? [] : [{ before: compareTo, after: id,
    changes: pairRows(byStage.get(compareTo)!.rows, byStage.get(id)!.rows).map(({ regression: _regression, improvement: _improvement, ...row }) => row) }]);
  const annotationDigest = studyDigest({ objects: study.annotations, stages: study.stages.map(({ id, reference, compareTo }) => ({ id, reference, compareTo })) });
  const report = { studyId: study.id, tool: study.tool, annotationDigest, matched: results.every(result => result.matched), stages: results, pairs };
  return { kind: WINDOW_STUDY_KIND, version: 1 as const, study, inputDigest: studyDigest(study), report, reportDigest: studyDigest(report) };
}

export type WindowStudyRun = Awaited<ReturnType<typeof runWindowStudy>>;

function validateSnapshot(run: WindowStudyRun) {
  if (run?.kind !== WINDOW_STUDY_KIND || run.version !== 1 || !run.study || !run.report ||
      run.inputDigest !== studyDigest(run.study) || run.reportDigest !== studyDigest(run.report)) throw new Error('外窗基准快照摘要不一致。');
}

export async function replayWindowStudy(run: WindowStudyRun) {
  validateSnapshot(run);
  const current = await runWindowStudy(run.study);
  const actual = current.report.stages.map((stage, index) => {
    const historical = run.report.stages[index]?.execution.executionValidations;
    if (historical?.some(entry => entry.compound)) return stage;
    if (historical) return { ...stage, execution: { ...stage.execution,
      executionValidations: stage.execution.executionValidations?.map(({ compound: _compound, ...entry }) => entry) } };
    const { executionValidations: _checks, ...execution } = stage.execution;
    return { ...stage, execution };
  });
  const validation = validateReplayDigest({ digest: run.reportDigest }, { digest: studyDigest({ ...current.report, stages: actual }) });
  return { status: validation.status === 'validated' ? 'match' as const : 'different' as const, validation, current };
}

export function compareWindowStudies(before: WindowStudyRun, after: WindowStudyRun) {
  validateSnapshot(before);
  validateSnapshot(after);
  if (before.report.studyId !== after.report.studyId || before.report.annotationDigest !== after.report.annotationDigest)
    throw new Error('只能比较研究编号和冻结参考标注相同的外窗快照。');
  const stages = new Map(after.report.stages.map(stage => [stage.id, stage]));
  const changes = before.report.stages.flatMap(previous => {
    const next = stages.get(previous.id);
    if (!next) throw new Error(`找不到配对阶段：${previous.id}`);
    return pairRows(previous.rows, next.rows).map(row => ({ stage: previous.id, ...row }));
  });
  return { studyId: before.report.studyId, baseline: before.reportDigest, candidate: after.reportDigest,
    regressionCount: changes.filter(row => row.regression).length, changes,
    coverageChanges: before.report.stages.map(stage => ({ stage: stage.id, before: stage.unannotated, after: stages.get(stage.id)!.unannotated })),
    candidateMatched: after.report.matched };
}
