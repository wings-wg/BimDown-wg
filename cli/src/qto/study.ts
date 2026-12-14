import { canonicalDigest, createQtoReplayBundle, replayQtoBundle, type QtoReplayBundle } from './replay.js';
import type {
  QtoDiagnosticCode,
  QtoModelSnapshot,
  QtoOutputUnit,
  QtoReport,
  QtoRuleSet,
  RunQtoOptions,
} from './types.js';

export type QtoStudySplit = 'development' | 'history' | 'holdout';

export interface QtoStudyBoqCheck {
  boqCode: string;
  unit: QtoOutputUnit;
  expectedNet: number;
  tolerance: number;
}

export interface QtoStudyCase {
  id: string;
  projectGroup: string;
  ruleFamily: string;
  split: QtoStudySplit;
  snapshot: QtoModelSnapshot;
  ruleSet: QtoRuleSet;
  options?: RunQtoOptions;
  reference: {
    feasible: boolean;
    status: QtoReport['status'];
    expectedBlockerCode?: QtoDiagnosticCode;
    boqChecks?: QtoStudyBoqCheck[];
    source: string;
  };
}

export interface QtoStudyManifest {
  version: 1;
  id: string;
  implementation: string;
  cases: QtoStudyCase[];
}

export interface QtoStudyCaseResult {
  id: string;
  projectGroup: string;
  ruleFamily: string;
  split: QtoStudySplit;
  passed: boolean;
  feasibleActual: boolean;
  feasibleExpected: boolean;
  falsePass: boolean;
  falseBlock: boolean;
  statusActual: QtoReport['status'];
  statusExpected: QtoReport['status'];
  blockerMatched: boolean;
  conservationPassed: boolean;
  numericalMatched: boolean;
  maxNumericalError: number;
  failures: string[];
  bundle: QtoReplayBundle;
}

export interface QtoStudyMetrics {
  total: number;
  passed: number;
  feasibleExpected: number;
  infeasibleExpected: number;
  falsePasses: number;
  falsePassRate: number | null;
  falseBlocks: number;
  falseBlockRate: number | null;
  correctCoverageRate: number | null;
  conservationPassRate: number | null;
}

export interface QtoStudyRun {
  schemaVersion: 'qto-study-run/v1';
  studyId: string;
  implementation: string;
  manifestDigest: string;
  passed: boolean;
  metrics: QtoStudyMetrics;
  bySplit: Record<QtoStudySplit, QtoStudyMetrics>;
  results: QtoStudyCaseResult[];
}

export interface QtoStudyReplayResult {
  schemaVersion: 'qto-study-replay/v1';
  studyId: string;
  passed: boolean;
  verifiedCount: number;
  totalCount: number;
  failures: { caseId: string; status: string; mismatches: string[] }[];
}

export interface QtoStudyComparison {
  schemaVersion: 'qto-study-compare/v1';
  studyId: string;
  baselineImplementation: string;
  candidateImplementation: string;
  historyRegressions: string[];
  holdoutNetGain: number;
  changes: {
    caseId: string;
    split: QtoStudySplit;
    baselinePassed: boolean;
    candidatePassed: boolean;
    transition: 'improved' | 'regressed' | 'unchanged-pass' | 'unchanged-fail';
  }[];
  passed: boolean;
}

function rate(num: number, den: number): number | null {
  return den === 0 ? null : num / den;
}

function computeMetrics(items: readonly QtoStudyCaseResult[]): QtoStudyMetrics {
  const total = items.length;
  const passed = items.filter(i => i.passed).length;
  const feasibleExpected = items.filter(i => i.feasibleExpected).length;
  const infeasibleExpected = items.filter(i => !i.feasibleExpected).length;
  const falsePasses = items.filter(i => i.falsePass).length;
  const falseBlocks = items.filter(i => i.falseBlock).length;
  const feasiblePassed = items.filter(i => i.feasibleExpected && i.passed).length;
  const conservationPassed = items.filter(i => i.conservationPassed).length;

  return {
    total,
    passed,
    feasibleExpected,
    infeasibleExpected,
    falsePasses,
    falsePassRate: rate(falsePasses, infeasibleExpected),
    falseBlocks,
    falseBlockRate: rate(falseBlocks, feasibleExpected),
    correctCoverageRate: rate(feasiblePassed, feasibleExpected),
    conservationPassRate: rate(conservationPassed, total),
  };
}

export function runQtoStudy(manifest: QtoStudyManifest): QtoStudyRun {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.cases) || !manifest.cases.length) {
    throw new Error('QTO study manifest requires version=1 and non-empty cases');
  }
  const seenIds = new Set<string>();
  const results: QtoStudyCaseResult[] = [];

  for (const c of manifest.cases) {
    if (seenIds.has(c.id)) throw new Error(`Duplicate QTO study case id: ${c.id}`);
    seenIds.add(c.id);

    const bundle = createQtoReplayBundle(c.snapshot, c.ruleSet, c.options);
    const report = bundle.report;
    const feasibleActual = report.feasibility.canExecuteAll;
    const feasibleExpected = c.reference.feasible;
    const falsePass = !feasibleExpected && feasibleActual;
    const falseBlock = feasibleExpected && !feasibleActual;
    const statusActual = report.status;
    const statusExpected = c.reference.status;
    const conservationPassed = report.conservation.passed;

    const failures: string[] = [];
    if (falsePass) failures.push('False pass: expected infeasible case was admitted');
    if (falseBlock) failures.push('False block: expected feasible case was blocked');
    if (statusActual !== statusExpected) {
      failures.push(`Status mismatch: expected=${statusExpected}, actual=${statusActual}`);
    }
    if (!conservationPassed) failures.push('Conservation check failed');

    let blockerMatched = true;
    if (c.reference.expectedBlockerCode) {
      blockerMatched = report.feasibility.results.some(r => r.code === c.reference.expectedBlockerCode);
      if (!blockerMatched) {
        failures.push(`Expected blocker code ${c.reference.expectedBlockerCode} not found`);
      }
    }

    let numericalMatched = true;
    let maxNumericalError = 0;
    for (const check of c.reference.boqChecks ?? []) {
      const line = report.boqSummary.find(l => l.boqCode === check.boqCode && l.unit === check.unit);
      if (!line) {
        numericalMatched = false;
        failures.push(`Missing BOQ line ${check.boqCode} (${check.unit})`);
        continue;
      }
      const err = Math.abs(line.netTotal - check.expectedNet);
      if (err > maxNumericalError) maxNumericalError = err;
      if (err > check.tolerance) {
        numericalMatched = false;
        failures.push(
          `BOQ ${check.boqCode} (${check.unit}) error ${err.toExponential(2)} > tol ${check.tolerance} (expected=${check.expectedNet}, actual=${line.netTotal})`,
        );
      }
    }

    results.push({
      id: c.id,
      projectGroup: c.projectGroup,
      ruleFamily: c.ruleFamily,
      split: c.split,
      passed: failures.length === 0,
      feasibleActual,
      feasibleExpected,
      falsePass,
      falseBlock,
      statusActual,
      statusExpected,
      blockerMatched,
      conservationPassed,
      numericalMatched,
      maxNumericalError,
      failures,
      bundle,
    });
  }

  return {
    schemaVersion: 'qto-study-run/v1',
    studyId: manifest.id,
    implementation: manifest.implementation,
    manifestDigest: canonicalDigest(manifest),
    passed: results.every(r => r.passed),
    metrics: computeMetrics(results),
    bySplit: {
      development: computeMetrics(results.filter(r => r.split === 'development')),
      history: computeMetrics(results.filter(r => r.split === 'history')),
      holdout: computeMetrics(results.filter(r => r.split === 'holdout')),
    },
    results,
  };
}

export function replayQtoStudy(studyRun: QtoStudyRun): QtoStudyReplayResult {
  if (!studyRun || studyRun.schemaVersion !== 'qto-study-run/v1') {
    throw new Error('Expected a qto-study-run/v1 JSON object');
  }
  const failures: { caseId: string; status: string; mismatches: string[] }[] = [];
  let verifiedCount = 0;

  for (const r of studyRun.results) {
    const check = replayQtoBundle(r.bundle);
    if (check.status === 'verified') {
      verifiedCount++;
    } else {
      failures.push({ caseId: r.id, status: check.status, mismatches: check.mismatches });
    }
  }

  return {
    schemaVersion: 'qto-study-replay/v1',
    studyId: studyRun.studyId,
    passed: failures.length === 0,
    verifiedCount,
    totalCount: studyRun.results.length,
    failures,
  };
}

export function compareQtoStudies(baseline: QtoStudyRun, candidate: QtoStudyRun): QtoStudyComparison {
  if (baseline.studyId !== candidate.studyId) {
    throw new Error(`Study ID mismatch: ${baseline.studyId} vs ${candidate.studyId}`);
  }
  const candById = new Map(candidate.results.map(r => [r.id, r]));
  if (baseline.results.length !== candidate.results.length || baseline.results.some(r => !candById.has(r.id))) {
    throw new Error('Baseline and candidate study runs must contain the exact same case IDs');
  }

  const historyRegressions: string[] = [];
  let holdoutNetGain = 0;
  const changes: QtoStudyComparison['changes'] = [];

  for (const b of baseline.results) {
    const c = candById.get(b.id)!;
    if (b.split !== c.split) throw new Error(`Split mismatch for case ${b.id}: ${b.split} vs ${c.split}`);
    const transition =
      !b.passed && c.passed
        ? 'improved'
        : b.passed && !c.passed
          ? 'regressed'
          : b.passed
            ? 'unchanged-pass'
            : 'unchanged-fail';
    if (b.split === 'history' && transition === 'regressed') historyRegressions.push(b.id);
    if (b.split === 'holdout') {
      if (transition === 'improved') holdoutNetGain++;
      else if (transition === 'regressed') holdoutNetGain--;
    }
    changes.push({
      caseId: b.id,
      split: b.split,
      baselinePassed: b.passed,
      candidatePassed: c.passed,
      transition,
    });
  }

  return {
    schemaVersion: 'qto-study-compare/v1',
    studyId: baseline.studyId,
    baselineImplementation: baseline.implementation,
    candidateImplementation: candidate.implementation,
    historyRegressions,
    holdoutNetGain,
    changes,
    passed: historyRegressions.length === 0 && candidate.passed,
  };
}
