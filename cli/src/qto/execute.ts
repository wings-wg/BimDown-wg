import { validateEvidenceGraph, type EvidenceGraph } from '../engineering/evidence-graph.js';
import { permitsPlan } from '../engineering/feasibility.js';
import { aggregateBoqLines, aggregateByLevel, verifyQtoConservation } from './conservation.js';
import { diagnoseQto } from './diagnose.js';
import { computeElementTrace, computeOpeningTrace } from './quantity-core.js';
import { validateQtoRuleSet } from './rule-schema.js';
import type {
  QtoBoqLine,
  QtoElementTrace,
  QtoEvidenceNode,
  QtoModelSnapshot,
  QtoReport,
  QtoRuleSet,
  RunQtoOptions,
} from './types.js';

export const QTO_TOOL_VERSION = 'qto-engine@0.1.0';

function buildEvidenceGraph(params: {
  snapshot: QtoModelSnapshot;
  ruleSet: QtoRuleSet;
  traces: readonly QtoElementTrace[];
  boqSummary: readonly QtoBoqLine[];
  conservationPassed: boolean;
}): EvidenceGraph<QtoEvidenceNode> {
  const nodes = new Map<string, QtoEvidenceNode>();
  const addNode = (node: QtoEvidenceNode) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  };

  const ruleSetNodeId = `rule-set:${params.ruleSet.ruleSetId}@${params.ruleSet.version}`;
  addNode({
    id: ruleSetNodeId,
    kind: 'rule-set',
    label: `${params.ruleSet.conventionName} (${params.ruleSet.ruleSetId}@${params.ruleSet.version})`,
    inputs: [],
    data: {
      reviewStatus: params.ruleSet.reviewStatus,
      source: params.ruleSet.source,
    },
  });

  const traceIdsByBoqKey = new Map<string, string[]>();

  for (const trace of params.traces) {
    const ruleNodeId = `rule:${trace.ruleId}`;
    addNode({
      id: ruleNodeId,
      kind: 'rule',
      label: `${trace.boqCode} ${trace.boqName}`,
      inputs: [ruleSetNodeId],
      data: { formulaId: trace.formulaId, unit: trace.unit },
    });

    const elemNodeId = `element:${trace.elementRef}`;
    addNode({
      id: elemNodeId,
      kind: 'element',
      label: trace.elementRef,
      ref: trace.elementRef,
      inputs: [],
      data: { sources: trace.sources },
    });

    const traceInputs = [ruleNodeId, elemNodeId];

    for (const ded of trace.deductions) {
      const openingNodeId = `opening:${ded.openingRef}`;
      addNode({
        id: openingNodeId,
        kind: 'opening',
        label: ded.openingRef,
        ref: ded.openingRef,
        inputs: [],
      });

      const dedNodeId = `deduction:${trace.elementRef}:${trace.ruleId}:${ded.openingRef}`;
      addNode({
        id: dedNodeId,
        kind: 'deduction',
        label: `${ded.openingRef} (${ded.applied ? 'deducted' : 'skipped'})`,
        ref: ded.openingRef,
        inputs: [openingNodeId, ruleNodeId],
        data: {
          rawAreaM2: ded.rawAreaM2,
          applied: ded.applied,
          deductedValue: ded.deductedValue,
          reason: ded.reason,
        },
      });
      traceInputs.push(dedNodeId);
    }

    const traceNodeId = `trace:${trace.elementRef}:${trace.ruleId}`;
    addNode({
      id: traceNodeId,
      kind: 'trace',
      label: `${trace.elementRef} -> ${trace.netValue.toFixed(4)} ${trace.unit}`,
      ref: trace.elementRef,
      inputs: traceInputs,
      data: {
        grossValue: trace.grossValue,
        overlapAdjustment: trace.overlapAdjustment,
        netValue: trace.netValue,
        unit: trace.unit,
        ...(trace.observed && { observed: trace.observed, difference: trace.difference, reviewRequired: trace.reviewRequired }),
      },
    });

    const boqKey = `${trace.boqCode}::${trace.ruleId}::${trace.unit}`;
    const list = traceIdsByBoqKey.get(boqKey);
    if (list) list.push(traceNodeId);
    else traceIdsByBoqKey.set(boqKey, [traceNodeId]);
  }

  const boqNodeIds: string[] = [];
  for (const line of params.boqSummary) {
    const boqKey = `${line.boqCode}::${line.ruleId}::${line.unit}`;
    const boqNodeId = `boq:${boqKey}`;
    boqNodeIds.push(boqNodeId);
    addNode({
      id: boqNodeId,
      kind: 'boq-line',
      label: `${line.boqCode} ${line.boqName}: ${line.netTotal.toFixed(4)} ${line.unit}`,
      inputs: traceIdsByBoqKey.get(boqKey) ?? [],
      data: {
        elementCount: line.elementCount,
        grossTotal: line.grossTotal,
        deductedTotal: line.deductedTotal,
        netTotal: line.netTotal,
      },
    });
  }

  addNode({
    id: 'conservation:summary',
    kind: 'conservation',
    label: params.conservationPassed ? 'Conservation passed' : 'Conservation failed',
    inputs: boqNodeIds.length ? boqNodeIds : [ruleSetNodeId],
    data: { passed: params.conservationPassed },
  });

  const graph: EvidenceGraph<QtoEvidenceNode> = {
    version: 1,
    modelVersion: params.snapshot.modelVersion,
    nodes: [...nodes.values()],
  };
  validateEvidenceGraph(graph);
  return graph;
}

export function runQto(
  snapshot: QtoModelSnapshot,
  rawRuleSet: QtoRuleSet,
  options: RunQtoOptions = {},
): QtoReport {
  const ruleSet = validateQtoRuleSet(rawRuleSet);
  const allowPartial = Boolean(options.allowPartial);
  const feasibility = diagnoseQto(snapshot, ruleSet, options.tolerance);

  const elementByRef = new Map(snapshot.elements.map(e => [e.ref, e]));
  const openingByRef = new Map(snapshot.openings.map(o => [o.ref, o]));
  const ruleById = new Map(ruleSet.rules.map(r => [r.ruleId, r]));

  // Never execute unreviewed rule sets even if allowPartial is true
  const ruleUnreviewed = feasibility.results.some(f => f.code === 'qto.rule-unreviewed');
  const shouldExecute = !ruleUnreviewed && (feasibility.canExecuteAll || allowPartial);

  const traces: QtoElementTrace[] = [];
  const countedElementRefs = new Set<string>();
  const excludedElementRefs = new Set<string>();
  const blockedElementRefs = new Set<string>();

  for (const finding of feasibility.results) {
    if (!finding.object) continue;
    const ref = `${finding.object.scope}/${finding.object.table}/${finding.object.id}`;
    if (!elementByRef.has(ref)) continue;
    if (finding.state === 'not-applicable') {
      excludedElementRefs.add(ref);
    } else if (!permitsPlan(finding.state)) {
      blockedElementRefs.add(ref);
    }
  }

  if (shouldExecute) {
    for (const finding of feasibility.results) {
      if (!finding.object || !permitsPlan(finding.state)) continue;
      const ref = `${finding.object.scope}/${finding.object.table}/${finding.object.id}`;
      const rule = ruleById.get(finding.ruleId);
      if (!rule) continue;

      const element = elementByRef.get(ref);
      if (element) {
        if (blockedElementRefs.has(ref)) continue;
        const trace = computeElementTrace(element, rule, snapshot.openings, snapshot.projectUnit);
        if (element.scope === 'global' && element.baseScope) trace.baseScope = element.baseScope;
        if (element.zone) trace.zone = element.zone;
        if (element.pour) trace.pour = element.pour;
        if (element.system) trace.system = element.system;
        if (finding.comparison) {
          Object.assign(trace, finding.comparison);
          trace.sources.push(finding.comparison.observed.sourceRef);
        }
        const skirting = rule.formulaId === 'space.skirting-length';
        const deduction = skirting ? element.skirtingDeductLength : element.openingDeductAreaM2;
        if ((skirting || rule.formulaId === 'space.wall-finish-area') && deduction?.provenance === 'derived' && element.openingLinks) {
          trace.deductions = element.openingLinks.filter(link => !skirting || link.ref.split('/')[1] === 'door').map(link => {
            const value = skirting ? link.width! : link.width! * link.height!;
            trace.sources.push(link.ref + ':' + link.source);
            return { openingRef: link.ref, rawAreaM2: skirting ? 0 : value, applied: true,
              reason: link.source!, deductedValue: value * (rule.conversionFactor ?? 1) };
          });
        }
        traces.push(trace);
        countedElementRefs.add(ref);
        continue;
      }
      const opening = openingByRef.get(ref);
      if (opening) {
        traces.push(computeOpeningTrace(opening, rule, snapshot.projectUnit));
      }
    }
  } else {
    // In strict mode when blocked, all non-excluded elements are considered blocked from counting
    for (const elem of snapshot.elements) {
      if (!excludedElementRefs.has(elem.ref)) {
        blockedElementRefs.add(elem.ref);
      }
    }
  }

  const boqSummary = aggregateBoqLines(traces);
  const byLevelSummary = aggregateByLevel(traces);
  const sections = new Map<string, QtoElementTrace[]>();
  for (const trace of traces) {
    const key = JSON.stringify([trace.zone, trace.pour]);
    if (!sections.has(key)) sections.set(key, []);
    sections.get(key)!.push(trace);
  }
  const byConstructionSection = [...sections.values()].map(group => ({
    zone: group[0].zone, pour: group[0].pour, lines: aggregateBoqLines(group),
  }));
  const conservation = verifyQtoConservation({
    traces,
    boqSummary,
    byLevelSummary,
    totalInScope: snapshot.elements.length,
    countedElements: countedElementRefs.size,
    excludedElements: excludedElementRefs.size,
    blockedElements: blockedElementRefs.size,
    tolerance: options.tolerance,
  });

  const evidenceGraph = buildEvidenceGraph({
    snapshot,
    ruleSet,
    traces,
    boqSummary,
    conservationPassed: conservation.passed,
  });

  const status: QtoReport['status'] = !conservation.passed
    ? 'failed'
    : feasibility.canExecuteAll && !ruleUnreviewed
      ? 'success'
      : 'input-incomplete';

  return {
    schemaVersion: 'qto-report/v1',
    status,
    toolVersion: QTO_TOOL_VERSION,
    modelVersion: snapshot.modelVersion,
    modelDigest: snapshot.modelDigest,
    ruleSetId: ruleSet.ruleSetId,
    ruleSetVersion: ruleSet.version,
    conventionName: ruleSet.conventionName,
    allowPartial,
    feasibility,
    boqSummary,
    byLevelSummary,
    ...(traces.some(trace => trace.zone || trace.pour) && { byConstructionSection }),
    elementTraces: traces,
    conservation,
    evidenceGraph,
  };
}
