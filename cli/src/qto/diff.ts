import { decimalSum } from '../engineering/decimal.js';
import type { QtoOutputUnit, QtoReport } from './types.js';

export type QtoDiffMode = 'model-revision' | 'rule-convention' | 'both' | 'identical-inputs';

export interface QtoBoqLineDiff {
  boqCode: string;
  boqName: string;
  unit: QtoOutputUnit;
  status: 'added' | 'removed' | 'changed' | 'unchanged';
  baselineCount: number;
  candidateCount: number;
  baselineNet: number;
  candidateNet: number;
  deltaNet: number;
  deltaPct: number | null;
}

export interface QtoElementDiff {
  elementRef: string;
  exclusiveGroup: string;
  status: 'added' | 'removed' | 'reclassified' | 'quantity-changed' | 'unchanged';
  baselineBoqCode?: string;
  candidateBoqCode?: string;
  unit: QtoOutputUnit;
  baselineNet: number;
  candidateNet: number;
  deltaNet: number;
}

export interface QtoDiffReport {
  schemaVersion: 'qto-diff/v1';
  mode: QtoDiffMode;
  baseline: {
    modelVersion: string;
    modelDigest: string;
    ruleSetId: string;
    ruleSetVersion: string;
    conventionName: string;
  };
  candidate: {
    modelVersion: string;
    modelDigest: string;
    ruleSetId: string;
    ruleSetVersion: string;
    conventionName: string;
  };
  boqDiffs: QtoBoqLineDiff[];
  elementDiffs: QtoElementDiff[];
  summary: {
    boqAdded: number;
    boqRemoved: number;
    boqChanged: number;
    boqUnchanged: number;
    elementsAdded: number;
    elementsRemoved: number;
    elementsReclassified: number;
    elementsQuantityChanged: number;
    elementsUnchanged: number;
  };
}

export function diffQtoReports(
  baseline: QtoReport,
  candidate: QtoReport,
  tolerance = 1e-6,
): QtoDiffReport {
  const modelChanged = baseline.modelDigest !== candidate.modelDigest;
  const ruleChanged =
    baseline.ruleSetId !== candidate.ruleSetId ||
    baseline.ruleSetVersion !== candidate.ruleSetVersion ||
    baseline.conventionName !== candidate.conventionName;

  const mode: QtoDiffMode =
    modelChanged && ruleChanged
      ? 'both'
      : modelChanged
        ? 'model-revision'
        : ruleChanged
          ? 'rule-convention'
          : 'identical-inputs';

  // Aggregate BOQ lines by boqCode::unit (in case multiple rules share a code)
  const groupBoq = (report: QtoReport) => {
    const map = new Map<string, { boqCode: string; boqName: string; unit: QtoOutputUnit; count: number; net: number }>();
    for (const line of report.boqSummary) {
      const key = `${line.boqCode}::${line.unit}`;
      const existing = map.get(key);
      if (existing) {
        existing.count += line.elementCount;
        existing.net = decimalSum([existing.net, line.netTotal]).raw;
      } else {
        map.set(key, {
          boqCode: line.boqCode,
          boqName: line.boqName,
          unit: line.unit,
          count: line.elementCount,
          net: line.netTotal,
        });
      }
    }
    return map;
  };

  const baseBoq = groupBoq(baseline);
  const candBoq = groupBoq(candidate);
  const allBoqKeys = [...new Set([...baseBoq.keys(), ...candBoq.keys()])].sort();

  const boqDiffs: QtoBoqLineDiff[] = [];
  for (const key of allBoqKeys) {
    const b = baseBoq.get(key);
    const c = candBoq.get(key);
    if (b && !c) {
      boqDiffs.push({
        boqCode: b.boqCode,
        boqName: b.boqName,
        unit: b.unit,
        status: 'removed',
        baselineCount: b.count,
        candidateCount: 0,
        baselineNet: b.net,
        candidateNet: 0,
        deltaNet: -b.net,
        deltaPct: b.net !== 0 ? -100 : null,
      });
    } else if (!b && c) {
      boqDiffs.push({
        boqCode: c.boqCode,
        boqName: c.boqName,
        unit: c.unit,
        status: 'added',
        baselineCount: 0,
        candidateCount: c.count,
        baselineNet: 0,
        candidateNet: c.net,
        deltaNet: c.net,
        deltaPct: null,
      });
    } else if (b && c) {
      const deltaNet = decimalSum([c.net, -b.net]).raw;
      const changed = Math.abs(deltaNet) > tolerance || b.count !== c.count;
      boqDiffs.push({
        boqCode: c.boqCode,
        boqName: c.boqName,
        unit: c.unit,
        status: changed ? 'changed' : 'unchanged',
        baselineCount: b.count,
        candidateCount: c.count,
        baselineNet: b.net,
        candidateNet: c.net,
        deltaNet,
        deltaPct: Math.abs(b.net) > tolerance ? (deltaNet / b.net) * 100 : null,
      });
    }
  }

  // Per-element diffs keyed by elementRef::exclusiveGroup
  const baseTraces = new Map(baseline.elementTraces.map(t => [`${t.elementRef}::${t.exclusiveGroup}`, t]));
  const candTraces = new Map(candidate.elementTraces.map(t => [`${t.elementRef}::${t.exclusiveGroup}`, t]));
  const allTraceKeys = [...new Set([...baseTraces.keys(), ...candTraces.keys()])].sort();

  const elementDiffs: QtoElementDiff[] = [];
  for (const key of allTraceKeys) {
    const b = baseTraces.get(key);
    const c = candTraces.get(key);
    if (b && !c) {
      elementDiffs.push({
        elementRef: b.elementRef,
        exclusiveGroup: b.exclusiveGroup,
        status: 'removed',
        baselineBoqCode: b.boqCode,
        unit: b.unit,
        baselineNet: b.netValue,
        candidateNet: 0,
        deltaNet: -b.netValue,
      });
    } else if (!b && c) {
      elementDiffs.push({
        elementRef: c.elementRef,
        exclusiveGroup: c.exclusiveGroup,
        status: 'added',
        candidateBoqCode: c.boqCode,
        unit: c.unit,
        baselineNet: 0,
        candidateNet: c.netValue,
        deltaNet: c.netValue,
      });
    } else if (b && c) {
      const deltaNet = decimalSum([c.netValue, -b.netValue]).raw;
      const reclassified = b.boqCode !== c.boqCode || b.unit !== c.unit;
      const qtyChanged = Math.abs(deltaNet) > tolerance;
      elementDiffs.push({
        elementRef: c.elementRef,
        exclusiveGroup: c.exclusiveGroup,
        status: reclassified ? 'reclassified' : qtyChanged ? 'quantity-changed' : 'unchanged',
        baselineBoqCode: b.boqCode,
        candidateBoqCode: c.boqCode,
        unit: c.unit,
        baselineNet: b.netValue,
        candidateNet: c.netValue,
        deltaNet,
      });
    }
  }

  return {
    schemaVersion: 'qto-diff/v1',
    mode,
    baseline: {
      modelVersion: baseline.modelVersion,
      modelDigest: baseline.modelDigest,
      ruleSetId: baseline.ruleSetId,
      ruleSetVersion: baseline.ruleSetVersion,
      conventionName: baseline.conventionName,
    },
    candidate: {
      modelVersion: candidate.modelVersion,
      modelDigest: candidate.modelDigest,
      ruleSetId: candidate.ruleSetId,
      ruleSetVersion: candidate.ruleSetVersion,
      conventionName: candidate.conventionName,
    },
    boqDiffs,
    elementDiffs,
    summary: {
      boqAdded: boqDiffs.filter(d => d.status === 'added').length,
      boqRemoved: boqDiffs.filter(d => d.status === 'removed').length,
      boqChanged: boqDiffs.filter(d => d.status === 'changed').length,
      boqUnchanged: boqDiffs.filter(d => d.status === 'unchanged').length,
      elementsAdded: elementDiffs.filter(d => d.status === 'added').length,
      elementsRemoved: elementDiffs.filter(d => d.status === 'removed').length,
      elementsReclassified: elementDiffs.filter(d => d.status === 'reclassified').length,
      elementsQuantityChanged: elementDiffs.filter(d => d.status === 'quantity-changed').length,
      elementsUnchanged: elementDiffs.filter(d => d.status === 'unchanged').length,
    },
  };
}

export function formatQtoDiffMarkdown(diff: QtoDiffReport): string {
  const lines: string[] = [
    `# QTO / BOQ Diff Report (\`${diff.mode}\`)`,
    '',
    `- **Baseline**: model \`${diff.baseline.modelVersion}\` / rules \`${diff.baseline.ruleSetId}@${diff.baseline.ruleSetVersion}\` (${diff.baseline.conventionName})`,
    `- **Candidate**: model \`${diff.candidate.modelVersion}\` / rules \`${diff.candidate.ruleSetId}@${diff.candidate.ruleSetVersion}\` (${diff.candidate.conventionName})`,
    '',
    '## BOQ Delta',
    '',
    '| BOQ Code | Name | Unit | Status | Baseline | Candidate | Delta | Delta % |',
    '|---|---|---|---|---:|---:|---:|---:|',
  ];
  for (const row of diff.boqDiffs) {
    const sign = row.deltaNet > 0 ? '+' : '';
    const pct = row.deltaPct === null ? '—' : `${row.deltaPct > 0 ? '+' : ''}${row.deltaPct.toFixed(2)}%`;
    lines.push(
      `| ${row.boqCode} | ${row.boqName} | ${row.unit} | ${row.status} | ${row.baselineNet.toFixed(4)} | ${row.candidateNet.toFixed(4)} | ${sign}${row.deltaNet.toFixed(4)} | ${pct} |`,
    );
  }
  const changedElems = diff.elementDiffs.filter(e => e.status !== 'unchanged');
  if (changedElems.length) {
    lines.push('', '## Changed Elements', '');
    for (const e of changedElems) {
      const sign = e.deltaNet > 0 ? '+' : '';
      lines.push(
        `- \`${e.elementRef}\` (${e.exclusiveGroup}): **${e.status}** ${e.baselineNet.toFixed(4)} → ${e.candidateNet.toFixed(4)} ${e.unit} (${sign}${e.deltaNet.toFixed(4)})`,
      );
    }
  }
  return lines.join('\n') + '\n';
}
