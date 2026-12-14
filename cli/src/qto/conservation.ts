import { decimalSum } from '../engineering/decimal.js';
import type {
  QtoBoqLine,
  QtoConservationCheckItem,
  QtoConservationResult,
  QtoElementTrace,
} from './types.js';

export const DEFAULT_CONSERVATION_TOLERANCE = 1e-6;

function roundTraceSum(values: number[]): number {
  if (!values.length) return 0;
  return decimalSum(values).raw;
}

export function aggregateBoqLines(traces: readonly QtoElementTrace[]): QtoBoqLine[] {
  const grouped = new Map<string, QtoElementTrace[]>();
  for (const trace of traces) {
    const key = `${trace.boqCode}::${trace.ruleId}::${trace.unit}`;
    const list = grouped.get(key);
    if (list) list.push(trace);
    else grouped.set(key, [trace]);
  }
  const lines: QtoBoqLine[] = [];
  for (const group of grouped.values()) {
    const first = group[0];
    const grossTotal = roundTraceSum(group.map(t => t.grossValue));
    const netTotal = roundTraceSum(group.map(t => t.netValue));
    const deductedTotal = roundTraceSum(
      group.map(t => {
        const sumDed = roundTraceSum(t.deductions.map(d => d.deductedValue));
        return sumDed - t.overlapAdjustment;
      }),
    );
    lines.push({
      boqCode: first.boqCode,
      boqName: first.boqName,
      ruleId: first.ruleId,
      unit: first.unit,
      elementCount: group.length,
      grossTotal,
      deductedTotal,
      netTotal,
      elementRefs: group.map(t => t.elementRef).sort(),
    });
  }
  return lines.sort((a, b) =>
    a.boqCode === b.boqCode ? a.ruleId.localeCompare(b.ruleId) : a.boqCode.localeCompare(b.boqCode),
  );
}

export function aggregateByLevel(traces: readonly QtoElementTrace[]): Record<string, QtoBoqLine[]> {
  const byScope = new Map<string, QtoElementTrace[]>();
  for (const trace of traces) {
    const scope = trace.baseScope ?? trace.scope;
    const list = byScope.get(scope);
    if (list) list.push(trace);
    else byScope.set(scope, [trace]);
  }
  const result: Record<string, QtoBoqLine[]> = {};
  for (const scope of [...byScope.keys()].sort()) {
    result[scope] = aggregateBoqLines(byScope.get(scope)!);
  }
  return result;
}

export function verifyQtoConservation(params: {
  traces: readonly QtoElementTrace[];
  boqSummary: readonly QtoBoqLine[];
  byLevelSummary: Record<string, readonly QtoBoqLine[]>;
  totalInScope: number;
  countedElements: number;
  excludedElements: number;
  blockedElements: number;
  tolerance?: number;
}): QtoConservationResult {
  const tol = params.tolerance ?? DEFAULT_CONSERVATION_TOLERANCE;
  const checks: QtoConservationCheckItem[] = [];

  // 1. Single-element identity & non-negativity
  let maxElementResidual = 0;
  const negativeRefs: string[] = [];
  const brokenRefs: string[] = [];
  for (const t of params.traces) {
    if (!Number.isFinite(t.grossValue) || !Number.isFinite(t.netValue) || t.netValue < -tol) {
      negativeRefs.push(`${t.elementRef}(${t.netValue})`);
    }
    const sumDed = roundTraceSum(t.deductions.map(d => d.deductedValue));
    const expectedNet = t.grossValue - sumDed + t.overlapAdjustment;
    const residual = Math.abs(expectedNet - t.netValue);
    if (residual > maxElementResidual) maxElementResidual = residual;
    if (residual > tol) brokenRefs.push(`${t.elementRef}(res=${residual.toExponential(2)})`);
  }
  checks.push({
    name: 'single-element-identity',
    passed: brokenRefs.length === 0 && negativeRefs.length === 0,
    maxResidual: maxElementResidual,
    detail:
      brokenRefs.length === 0 && negativeRefs.length === 0
        ? `All ${params.traces.length} traces satisfy gross - deductions + overlapAdjustment = net >= 0`
        : `Failures: negative=[${negativeRefs.join(', ')}], residual=[${brokenRefs.join(', ')}]`,
  });

  // 2. Exclusive-group uniqueness (no double counting)
  const seenGroupKeys = new Set<string>();
  const duplicateGroupKeys: string[] = [];
  for (const t of params.traces) {
    const key = `${t.elementRef}::${t.exclusiveGroup}`;
    if (seenGroupKeys.has(key)) duplicateGroupKeys.push(key);
    else seenGroupKeys.add(key);
  }
  checks.push({
    name: 'exclusive-group-uniqueness',
    passed: duplicateGroupKeys.length === 0,
    detail:
      duplicateGroupKeys.length === 0
        ? 'No element counted twice in the same exclusiveGroup'
        : `Duplicate exclusiveGroup assignments: ${duplicateGroupKeys.join(', ')}`,
  });

  // 3. Full element coverage conservation
  const coveragePassed =
    params.totalInScope === params.countedElements + params.excludedElements + params.blockedElements;
  checks.push({
    name: 'full-element-coverage',
    passed: coveragePassed,
    detail: `totalInScope(${params.totalInScope}) == counted(${params.countedElements}) + excluded(${params.excludedElements}) + blocked(${params.blockedElements})`,
  });

  // 4. Cross-dimensional summary conservation per output unit
  const units = [...new Set(params.traces.map(t => t.unit))].sort();
  let maxCrossResidual = 0;
  const crossMismatches: string[] = [];
  for (const unit of units) {
    const traceSum = roundTraceSum(params.traces.filter(t => t.unit === unit).map(t => t.netValue));
    const boqSum = roundTraceSum(params.boqSummary.filter(l => l.unit === unit).map(l => l.netTotal));
    const levelSum = roundTraceSum(
      Object.values(params.byLevelSummary)
        .flat()
        .filter(l => l.unit === unit)
        .map(l => l.netTotal),
    );
    const resBoq = Math.abs(traceSum - boqSum);
    const resLevel = Math.abs(traceSum - levelSum);
    maxCrossResidual = Math.max(maxCrossResidual, resBoq, resLevel);
    if (resBoq > tol || resLevel > tol) {
      crossMismatches.push(`${unit}(boqRes=${resBoq.toExponential(2)}, levelRes=${resLevel.toExponential(2)})`);
    }
  }
  checks.push({
    name: 'cross-dimension-summary',
    passed: crossMismatches.length === 0,
    maxResidual: maxCrossResidual,
    detail:
      crossMismatches.length === 0
        ? `BOQ summary, per-level summary, and element traces match across units [${units.join(', ')}]`
        : `Cross-dimension mismatches: ${crossMismatches.join('; ')}`,
  });

  return {
    passed: checks.every(c => c.passed),
    tolerance: tol,
    elementCoverage: {
      totalInScope: params.totalInScope,
      countedElements: params.countedElements,
      excludedElements: params.excludedElements,
      blockedElements: params.blockedElements,
      passed: coveragePassed,
    },
    checks,
  };
}
