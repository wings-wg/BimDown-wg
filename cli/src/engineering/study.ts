import { createHash } from 'node:crypto';
import { diagnoseEngineeringBatch, runEngineeringBatch, type EngineeringCase } from './batch.js';

type Outcome = 'pass' | 'fail' | 'success' | 'indeterminate' | 'input-incomplete' | 'failed';
type NumericalReference = { value: number; tolerance: number } & (
  { metric: 'scalar-value' | 'overlap-area' } | { metric: 'unit-total-area'; unitId: string }
);
type AnnotatedCase = {
  id: string;
  projectGroup: string;
  ruleFamily: string;
  split: 'development' | 'history' | 'holdout';
  input: EngineeringCase;
  reference: { feasible: boolean; outcome: Outcome; source: string; numerical?: NumericalReference };
};
export type EngineeringStudy = { version: 1; id: string; implementation: string; cases: AnnotatedCase[] };

export const studyDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const completed = (status: Outcome) => status === 'pass' || status === 'fail' || status === 'success';

function validateStudy(study: EngineeringStudy) {
  if (study?.version !== 1 || !hasText(study.id) || !hasText(study.implementation) || !Array.isArray(study.cases) || !study.cases.length)
    throw new Error('Expected a versioned study, implementation and annotated cases');
  const ids = new Set<string>();
  const used = new Set<string>();
  const held = new Set<string>();
  for (const item of study.cases) {
    const reference = item?.reference;
    if (!item || ![item.id, item.projectGroup, item.ruleFamily, reference?.source].every(hasText) || ids.has(item.id) ||
        !['development', 'history', 'holdout'].includes(item.split) ||
        typeof reference?.feasible !== 'boolean' || !['pass', 'fail', 'success', 'indeterminate', 'input-incomplete'].includes(reference.outcome) ||
        reference.feasible !== completed(reference.outcome))
      throw new Error('Invalid or duplicate annotated case');
    const numerical = reference.numerical;
    if (numerical !== undefined && (!numerical || !reference.feasible ||
        !['scalar-value', 'overlap-area', 'unit-total-area'].includes(numerical.metric) ||
        !Number.isFinite(numerical.value) || !Number.isFinite(numerical.tolerance) || numerical.tolerance < 0 ||
        (numerical.metric === 'unit-total-area' && !hasText(numerical.unitId))))
      throw new Error(`Invalid numerical reference for ${item.id}`);
    ids.add(item.id);
    const groups = [`project:${item.projectGroup}`, `rule:${item.ruleFamily}`];
    for (const group of groups) (item.split === 'holdout' ? held : used).add(group);
  }
  if ([...held].some(group => used.has(group))) throw new Error('Holdout shares a project group or rule family with development/history');
}

function summarize(rows: readonly StudyRow[]) {
  const feasible = rows.filter(row => row.reference.feasible);
  const numericallyAnnotated = feasible.filter(row => row.reference.numerical !== undefined);
  const inadmissible = rows.length - feasible.length;
  const metric = (count: number, total: number) => ({ count, total, rate: total ? count / total : null });
  return {
    tasks: rows.length,
    outcomes: Object.fromEntries(['pass', 'fail', 'success', 'indeterminate', 'input-incomplete', 'failed']
      .map(outcome => [outcome, rows.filter(row => row.outcome === outcome).length])),
    falseAdmission: metric(rows.filter(row => !row.reference.feasible && completed(row.outcome)).length, inadmissible),
    falseBlocking: metric(feasible.filter(row => row.outcome === 'indeterminate' || row.outcome === 'input-incomplete').length, feasible.length),
    correctExecution: metric(feasible.filter(row => row.correct).length, feasible.length),
    correctFeasibility: metric(rows.filter(row => (row.diagnostic.status === 'ready') === row.reference.feasible).length, rows.length),
    withinTolerance: metric(numericallyAnnotated.filter(row => row.numerical?.withinTolerance).length, numericallyAnnotated.length),
  };
}

type StudyRow = Omit<AnnotatedCase, 'input'> & {
  outcome: Outcome;
  diagnostic: ReturnType<typeof diagnoseEngineeringBatch>['results'][number];
  numerical?: { observed: number | null; absoluteError: number | null; withinTolerance: boolean };
  correct: boolean;
};

function observedValue(reference: NumericalReference, result: ReturnType<typeof runEngineeringBatch>['results'][number]) {
  if (reference.metric === 'unit-total-area')
    return 'result' in result ? result.result?.units.find(unit => unit.id === reference.unitId)?.totalArea : undefined;
  const evidence = 'evidence' in result ? result.evidence : undefined;
  if (reference.metric === 'scalar-value' && evidence && 'normalizedValue' in evidence) return evidence.normalizedValue;
  if (reference.metric === 'overlap-area' && evidence && 'area' in evidence) return evidence.area;
}

export function runEngineeringStudy(input: EngineeringStudy) {
  // Work with the same JSON representation used by the portable snapshot.
  const study = JSON.parse(JSON.stringify(input)) as EngineeringStudy;
  validateStudy(study);
  const batch = { cases: study.cases.map(item => item.input) };
  const feasibility = diagnoseEngineeringBatch(batch);
  const execution = runEngineeringBatch(batch);
  const rows: StudyRow[] = study.cases.map(({ id, projectGroup, ruleFamily, split, reference }, index) => {
    const result = execution.results[index];
    const calculationFailed = result.status === 'indeterminate' && 'diagnostic' in result &&
      ['geometry-error', 'verification-failed'].includes(result.diagnostic.status);
    const outcome = calculationFailed ? 'failed' : result.status;
    const expected = reference.numerical;
    const observed = expected ? observedValue(expected, result) : undefined;
    const difference = observed === undefined || !expected ? NaN : Math.abs(observed - expected.value);
    const absoluteError = Number.isFinite(difference) ? difference : null;
    const numerical = expected ? { observed: observed !== undefined && Number.isFinite(observed) ? observed : null, absoluteError,
      withinTolerance: absoluteError !== null && absoluteError <= expected.tolerance } : undefined;
    return { id, projectGroup, ruleFamily, split, reference, outcome,
      diagnostic: feasibility.results[index], ...(numerical && { numerical }),
      correct: reference.outcome === outcome && (numerical?.withinTolerance ?? true) };
  });
  const report = {
    studyId: study.id, implementation: study.implementation,
    annotationDigest: studyDigest(rows.map(({ id, projectGroup, ruleFamily, split, reference }) =>
      ({ id, projectGroup, ruleFamily, split, reference })).sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1)),
    rows, execution,
    metrics: summarize(rows),
    splits: {
      development: summarize(rows.filter(row => row.split === 'development')),
      history: summarize(rows.filter(row => row.split === 'history')),
      holdout: summarize(rows.filter(row => row.split === 'holdout')),
    },
  };
  return { version: 1 as const, study, inputDigest: studyDigest(study), report, reportDigest: studyDigest(report) };
}

export type EngineeringStudyRun = ReturnType<typeof runEngineeringStudy>;

function validateSnapshot(run: EngineeringStudyRun) {
  if (run?.version !== 1 || !run.study || !run.report ||
      run.inputDigest !== studyDigest(run.study) || run.reportDigest !== studyDigest(run.report))
    throw new Error('Study snapshot checksum mismatch');
}

export function replayEngineeringStudy(run: EngineeringStudyRun) {
  validateSnapshot(run);
  const current = runEngineeringStudy(run.study);
  return { status: current.reportDigest === run.reportDigest ? 'match' as const : 'different' as const, current };
}

export function compareEngineeringStudies(before: EngineeringStudyRun, after: EngineeringStudyRun) {
  validateSnapshot(before);
  validateSnapshot(after);
  if (before.report.studyId !== after.report.studyId || before.report.annotationDigest !== after.report.annotationDigest)
    throw new Error('Comparison requires the same study and frozen annotations');
  const current = new Map(after.report.rows.map(row => [row.id, row]));
  const changes = before.report.rows.map(previous => {
    const next = current.get(previous.id);
    if (!next) throw new Error(`Missing paired case: ${previous.id}`);
    return { id: previous.id, split: previous.split, before: previous.outcome, after: next.outcome,
      regression: previous.correct && !next.correct, improvement: !previous.correct && next.correct };
  });
  const historicalCorrect = before.report.rows.filter(row => row.split === 'history' && row.correct).length;
  const regressions = changes.filter(change => change.split === 'history' && change.regression).length;
  return {
    studyId: before.report.studyId, baseline: before.reportDigest, candidate: after.reportDigest, changes,
    historicalRegression: { count: regressions, total: historicalCorrect, rate: historicalCorrect ? regressions / historicalCorrect : null },
    holdoutGain: changes.filter(change => change.split === 'holdout' && change.improvement).length -
      changes.filter(change => change.split === 'holdout' && change.regression).length,
  };
}
