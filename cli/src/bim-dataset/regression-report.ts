import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { verifiedReferencePlan } from './pal-tools.js';
import type { Candidate, GraphNode } from './project.js';

export type RegressionRunMetrics = {
  modelVersion?: string | null;
  inputSelection?: string | null;
  durationMs?: number | null;
  packageSizeBytes?: number | null;
  peakMemoryBytes?: number | null;
};

export type CompareVerticalRegressionOptions = {
  /** Candidate kinds expected as additive increments in the candidate revision (default: ['vertical-overlap']). */
  allowedNewKinds?: readonly string[];
  baselineMetrics?: RegressionRunMetrics;
  candidateMetrics?: RegressionRunMetrics;
};

export type VerticalTerminalTotals = {
  placementsWithVertical: number;
  completedPlacements: number;
  notRequestedPlacements: number;
  unavailablePlacements: number;
  failedPlacements: number;
  requested: number;
  positiveOverlap: number;
  confirmedDisjoint: number;
  touchOnly: number;
  boundaryIndeterminate: number;
  unavailable: number;
  failed: number;
  skipped: number;
  parallelToHostZ: number;
  tiltedToHostZ: number;
  v23CrossCheck: {
    checkedSamples: number;
    consistent: number;
    nearBoundary: number;
    conflict: number;
    indeterminate: number;
  };
  /** True iff requested === positiveOverlap + confirmedDisjoint + touchOnly + boundaryIndeterminate + unavailable + failed. */
  terminalConservationOk: boolean;
};

export type GraphDiffSummary = {
  baselineNodes: number;
  candidateNodes: number;
  baselineEdges: number;
  candidateEdges: number;
  unchangedNodes: number;
  addedNodes: string[];
  removedNodes: string[];
  modifiedNodes: string[];
  identical: boolean;
};

export type CandidateDiffSummary = {
  baselineTotal: number;
  candidateTotal: number;
  byKindDelta: Record<string, { baseline: number; candidate: number; delta: number }>;
  legacyUnchanged: number;
  legacyAnswerChanged: number;
  legacyRemoved: number;
  legacyAdded: number;
  newKindsAdded: Record<string, number>;
  legacyIdentical: boolean;
};

export type PalPlanDiffSummary = {
  baselineVerified: number;
  baselineFailed: number;
  candidateVerified: number;
  candidateFailed: number;
  legacyPlanUnchanged: number;
  legacyPlanChanged: number;
  legacyDigestChanged: number;
  newKindVerified: number;
  newKindFailed: number;
  allVerified: boolean;
};

export type VerticalRegressionReport = {
  schemaVersion: 'v24-regression-report@1';
  ok: boolean;
  baseline: {
    contextVersion: number | null;
    source: string;
    projectGroup: string;
    reviewDirBytes: number;
    metrics: Required<RegressionRunMetrics>;
  };
  candidate: {
    contextVersion: number | null;
    source: string;
    projectGroup: string;
    reviewDirBytes: number;
    metrics: Required<RegressionRunMetrics>;
  };
  verticalStats: VerticalTerminalTotals;
  graphDiff: GraphDiffSummary;
  candidateDiff: CandidateDiffSummary;
  palDiff: PalPlanDiffSummary;
  issues: string[];
  explanations: string[];
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
  }
  return JSON.stringify(value);
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function readJsonl<T>(filePath: string): T[] {
  const text = readFileSync(filePath, 'utf8');
  return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => JSON.parse(l) as T);
}

function directoryBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += directoryBytes(full);
    else if (entry.isFile()) total += statSync(full).size;
  }
  return total;
}

function normalizeMetrics(metrics?: RegressionRunMetrics): Required<RegressionRunMetrics> {
  return {
    modelVersion: metrics?.modelVersion ?? null,
    inputSelection: metrics?.inputSelection ?? null,
    durationMs: metrics?.durationMs ?? null,
    packageSizeBytes: metrics?.packageSizeBytes ?? null,
    peakMemoryBytes: metrics?.peakMemoryBytes ?? null,
  };
}

function aggregateVerticalStats(manifest: any): VerticalTerminalTotals {
  const totals: VerticalTerminalTotals = {
    placementsWithVertical: 0,
    completedPlacements: 0,
    notRequestedPlacements: 0,
    unavailablePlacements: 0,
    failedPlacements: 0,
    requested: 0,
    positiveOverlap: 0,
    confirmedDisjoint: 0,
    touchOnly: 0,
    boundaryIndeterminate: 0,
    unavailable: 0,
    failed: 0,
    skipped: 0,
    parallelToHostZ: 0,
    tiltedToHostZ: 0,
    v23CrossCheck: {
      checkedSamples: 0,
      consistent: 0,
      nearBoundary: 0,
      conflict: 0,
      indeterminate: 0,
    },
    terminalConservationOk: true,
  };

  const placements: any[] = Array.isArray(manifest?.placements) ? manifest.placements : [];
  for (const p of placements) {
    const v = p?.spatialCheck?.vertical;
    if (!v || typeof v !== 'object') continue;
    totals.placementsWithVertical++;
    if (v.status === 'not-requested') {
      totals.notRequestedPlacements++;
      continue;
    }
    if (v.status === 'unavailable') {
      totals.unavailablePlacements++;
      continue;
    }
    if (v.status === 'extraction-failed') {
      totals.failedPlacements++;
      continue;
    }
    if (v.status !== 'completed') {
      totals.terminalConservationOk = false;
      continue;
    }
    totals.completedPlacements++;
    const req = Number(v.requested ?? 0);
    const pos = Number(v.positiveOverlap ?? 0);
    const disj = Number(v.confirmedDisjoint ?? 0);
    const touch = Number(v.touchOnly ?? 0);
    const indet = Number(v.boundaryIndeterminate ?? 0);
    const unavail = Number(v.unavailable ?? 0);
    const failed = Number(v.failed ?? 0);
    const skipped = Number(v.skipped ?? 0);
    if (req !== pos + disj + touch + indet + unavail + failed) {
      totals.terminalConservationOk = false;
    }
    totals.requested += req;
    totals.positiveOverlap += pos;
    totals.confirmedDisjoint += disj;
    totals.touchOnly += touch;
    totals.boundaryIndeterminate += indet;
    totals.unavailable += unavail;
    totals.failed += failed;
    totals.skipped += skipped;
    totals.parallelToHostZ += Number(v.parallelToHostZ ?? 0);
    totals.tiltedToHostZ += Number(v.tiltedToHostZ ?? 0);
    if (v.v23CrossCheck && typeof v.v23CrossCheck === 'object') {
      totals.v23CrossCheck.checkedSamples += Number(v.v23CrossCheck.checkedSamples ?? 0);
      totals.v23CrossCheck.consistent += Number(v.v23CrossCheck.consistent ?? 0);
      totals.v23CrossCheck.nearBoundary += Number(v.v23CrossCheck.nearBoundary ?? 0);
      totals.v23CrossCheck.conflict += Number(v.v23CrossCheck.conflict ?? 0);
      totals.v23CrossCheck.indeterminate += Number(v.v23CrossCheck.indeterminate ?? 0);
    }
  }
  const sum = totals.positiveOverlap + totals.confirmedDisjoint + totals.touchOnly +
    totals.boundaryIndeterminate + totals.unavailable + totals.failed;
  if (totals.requested !== sum) totals.terminalConservationOk = false;
  return totals;
}

function compareGraphs(baseNodes: GraphNode[], candNodes: GraphNode[]): GraphDiffSummary {
  const baseMap = new Map<string, GraphNode>(baseNodes.map(n => [n.object, n]));
  const candMap = new Map<string, GraphNode>(candNodes.map(n => [n.object, n]));
  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const modifiedNodes: string[] = [];
  let unchangedNodes = 0;

  for (const [id, node] of baseMap) {
    const other = candMap.get(id);
    if (!other) {
      removedNodes.push(id);
    } else if (canonicalJson(node) !== canonicalJson(other)) {
      modifiedNodes.push(id);
    } else {
      unchangedNodes++;
    }
  }
  for (const id of candMap.keys()) {
    if (!baseMap.has(id)) addedNodes.push(id);
  }
  const countEdges = (nodes: GraphNode[]) => nodes.reduce((s, n) => s + Object.keys(n.edges ?? {}).length, 0);
  return {
    baselineNodes: baseNodes.length,
    candidateNodes: candNodes.length,
    baselineEdges: countEdges(baseNodes),
    candidateEdges: countEdges(candNodes),
    unchangedNodes,
    addedNodes,
    removedNodes,
    modifiedNodes,
    identical: addedNodes.length === 0 && removedNodes.length === 0 && modifiedNodes.length === 0,
  };
}

function candidateKey(c: Candidate): string {
  return sha256(canonicalJson({ kind: c.kind, question: c.question, evidence: c.evidence }));
}

function verifyPlanSafe(c: Candidate): { ok: true; planJson: string; executionDigest: string } | { ok: false } {
  try {
    const { plan, execution } = verifiedReferencePlan(c);
    if (execution.status !== 'executed') return { ok: false };
    return { ok: true, planJson: canonicalJson(plan), executionDigest: execution.executionDigest };
  } catch {
    return { ok: false };
  }
}

/**
 * Compares a baseline review directory (e.g. V23) against a candidate review directory (e.g. V24):
 * checks V24 vertical terminal state conservation, graph node invariance, legacy candidate invariance,
 * PAL reference plan & executionDigest invariance, and produces human-readable diff explanations.
 */
export function compareVerticalRegression(
  baselineDir: string,
  candidateDir: string,
  options?: CompareVerticalRegressionOptions,
): VerticalRegressionReport {
  const allowedNewKinds = new Set(options?.allowedNewKinds ?? ['vertical-overlap']);

  const baseManifest = JSON.parse(readFileSync(join(baselineDir, 'manifest.json'), 'utf8'));
  const candManifest = JSON.parse(readFileSync(join(candidateDir, 'manifest.json'), 'utf8'));
  const baseGraph = readJsonl<GraphNode>(join(baselineDir, 'graph.jsonl'));
  const candGraph = readJsonl<GraphNode>(join(candidateDir, 'graph.jsonl'));
  const baseCandidates = readJsonl<Candidate>(join(baselineDir, 'candidates.jsonl'));
  const candCandidates = readJsonl<Candidate>(join(candidateDir, 'candidates.jsonl'));

  const verticalStats = aggregateVerticalStats(candManifest);
  const graphDiff = compareGraphs(baseGraph, candGraph);

  const byKindDelta: Record<string, { baseline: number; candidate: number; delta: number }> = {};
  const countKind = (rows: Candidate[], field: 'baseline' | 'candidate') => {
    for (const r of rows) {
      if (!byKindDelta[r.kind]) byKindDelta[r.kind] = { baseline: 0, candidate: 0, delta: 0 };
      byKindDelta[r.kind][field]++;
    }
  };
  countKind(baseCandidates, 'baseline');
  countKind(candCandidates, 'candidate');
  for (const entry of Object.values(byKindDelta)) entry.delta = entry.candidate - entry.baseline;

  // Group candidates by canonical input fingerprint (preserving multiplicity for exact diffing).
  const groupByKey = (rows: Candidate[]) => {
    const map = new Map<string, Candidate[]>();
    for (const r of rows) {
      const key = candidateKey(r);
      const list = map.get(key);
      if (list) list.push(r);
      else map.set(key, [r]);
    }
    return map;
  };

  const baseLegacy = baseCandidates.filter(c => !allowedNewKinds.has(c.kind));
  const candLegacy = candCandidates.filter(c => !allowedNewKinds.has(c.kind));
  const candNew = candCandidates.filter(c => allowedNewKinds.has(c.kind));

  const baseMap = groupByKey(baseLegacy);
  const candMap = groupByKey(candLegacy);

  let legacyUnchanged = 0;
  let legacyAnswerChanged = 0;
  let legacyRemoved = 0;
  let legacyAdded = 0;

  let baselineVerified = 0;
  let baselineFailed = 0;
  let candidateVerified = 0;
  let candidateFailed = 0;
  let legacyPlanUnchanged = 0;
  let legacyPlanChanged = 0;
  let legacyDigestChanged = 0;
  let newKindVerified = 0;
  let newKindFailed = 0;

  for (const [key, bRows] of baseMap) {
    const cRows = candMap.get(key) ?? [];
    const pairs = Math.min(bRows.length, cRows.length);
    for (let i = 0; i < pairs; i++) {
      const b = bRows[i];
      const c = cRows[i];
      const bPlan = verifyPlanSafe(b);
      const cPlan = verifyPlanSafe(c);
      if (bPlan.ok) baselineVerified++; else baselineFailed++;
      if (cPlan.ok) candidateVerified++; else candidateFailed++;

      if (canonicalJson(b.answer) === canonicalJson(c.answer)) {
        legacyUnchanged++;
      } else {
        legacyAnswerChanged++;
      }
      if (bPlan.ok && cPlan.ok) {
        if (bPlan.planJson === cPlan.planJson) legacyPlanUnchanged++;
        else legacyPlanChanged++;
        if (bPlan.executionDigest !== cPlan.executionDigest) legacyDigestChanged++;
      }
    }
    if (bRows.length > pairs) {
      for (let i = pairs; i < bRows.length; i++) {
        legacyRemoved++;
        if (verifyPlanSafe(bRows[i]).ok) baselineVerified++; else baselineFailed++;
      }
    }
    if (cRows.length > pairs) {
      for (let i = pairs; i < cRows.length; i++) {
        legacyAdded++;
        if (verifyPlanSafe(cRows[i]).ok) candidateVerified++; else candidateFailed++;
      }
    }
  }
  for (const [key, cRows] of candMap) {
    if (baseMap.has(key)) continue;
    for (const c of cRows) {
      legacyAdded++;
      if (verifyPlanSafe(c).ok) candidateVerified++; else candidateFailed++;
    }
  }

  const newKindsAdded: Record<string, number> = {};
  for (const c of candNew) {
    newKindsAdded[c.kind] = (newKindsAdded[c.kind] ?? 0) + 1;
    if (verifyPlanSafe(c).ok) {
      candidateVerified++;
      newKindVerified++;
    } else {
      candidateFailed++;
      newKindFailed++;
    }
  }

  const candidateDiff: CandidateDiffSummary = {
    baselineTotal: baseCandidates.length,
    candidateTotal: candCandidates.length,
    byKindDelta,
    legacyUnchanged,
    legacyAnswerChanged,
    legacyRemoved,
    legacyAdded,
    newKindsAdded,
    legacyIdentical: legacyAnswerChanged === 0 && legacyRemoved === 0 && legacyAdded === 0,
  };

  const palDiff: PalPlanDiffSummary = {
    baselineVerified,
    baselineFailed,
    candidateVerified,
    candidateFailed,
    legacyPlanUnchanged,
    legacyPlanChanged,
    legacyDigestChanged,
    newKindVerified,
    newKindFailed,
    allVerified: baselineFailed === 0 && candidateFailed === 0 && legacyPlanChanged === 0 && legacyDigestChanged === 0 && newKindFailed === 0,
  };

  const issues: string[] = [];
  const explanations: string[] = [];

  if (!verticalStats.terminalConservationOk) {
    issues.push('V24 竖向终态计数不守恒：requested 与互斥终态之和不一致（未完成项不得计为零）');
  } else if (verticalStats.completedPlacements > 0) {
    explanations.push(
      `V24 竖向终态守恒通过：请求点 ${verticalStats.requested} = 有效交段 ${verticalStats.positiveOverlap} + 确认无交 ${verticalStats.confirmedDisjoint} + 端点接触 ${verticalStats.touchOnly} + 边界不确定 ${verticalStats.boundaryIndeterminate} + 不可用 ${verticalStats.unavailable} + 失败 ${verticalStats.failed}（另跳过 ${verticalStats.skipped}）。`,
    );
  } else {
    explanations.push('候选包未启用或未包含已完成的 V24 竖向线段统计。');
  }

  if (graphDiff.identical) {
    explanations.push(`图节点完全一致（${graphDiff.candidateNodes} 节点，${graphDiff.candidateEdges} 边）。`);
  } else {
    issues.push(`图节点发生变更：新增 ${graphDiff.addedNodes.length}、删除 ${graphDiff.removedNodes.length}、修改 ${graphDiff.modifiedNodes.length}`);
  }

  if (candidateDiff.legacyIdentical) {
    explanations.push(`既有题型 ${candidateDiff.legacyUnchanged} 条候选的输入与答案完全一致，无退化。`);
  } else {
    issues.push(`既有题型候选存在差异：答案变更 ${candidateDiff.legacyAnswerChanged}、缺失 ${candidateDiff.legacyRemoved}、意外新增 ${candidateDiff.legacyAdded}`);
  }

  const newTotal = Object.values(newKindsAdded).reduce((s, n) => s + n, 0);
  if (newTotal > 0) {
    const detail = Object.entries(newKindsAdded).map(([k, n]) => `${k}: ${n}`).join(', ');
    explanations.push(`允许的新增题型共 ${newTotal} 条（${detail}），其中 PAL 复算通过 ${palDiff.newKindVerified} 条、失败 ${palDiff.newKindFailed} 条。`);
  }

  if (palDiff.allVerified) {
    explanations.push(`PAL 参考计划与执行摘要核验通过（既有计划一致 ${palDiff.legacyPlanUnchanged} 条，候选包总复算通过 ${palDiff.candidateVerified} 条）。`);
  } else {
    issues.push(`PAL 参考计划复算或一致性失败：基线失败 ${palDiff.baselineFailed}、候选失败 ${palDiff.candidateFailed}、既有计划变更 ${palDiff.legacyPlanChanged}、执行摘要变更 ${palDiff.legacyDigestChanged}`);
  }

  return {
    schemaVersion: 'v24-regression-report@1',
    ok: issues.length === 0,
    baseline: {
      contextVersion: baseManifest.contextVersion ?? null,
      source: String(baseManifest.source ?? 'unknown'),
      projectGroup: String(baseManifest.projectGroup ?? ''),
      reviewDirBytes: directoryBytes(baselineDir),
      metrics: normalizeMetrics(options?.baselineMetrics),
    },
    candidate: {
      contextVersion: candManifest.contextVersion ?? null,
      source: String(candManifest.source ?? 'unknown'),
      projectGroup: String(candManifest.projectGroup ?? ''),
      reviewDirBytes: directoryBytes(candidateDir),
      metrics: normalizeMetrics(options?.candidateMetrics),
    },
    verticalStats,
    graphDiff,
    candidateDiff,
    palDiff,
    issues,
    explanations,
  };
}

/** Formats a VerticalRegressionReport into a concise Markdown summary suitable for STATUS.md or release logs. */
export function formatVerticalRegressionMarkdown(report: VerticalRegressionReport): string {
  const lines: string[] = [
    `# V24.6 回归对比报告（${report.ok ? 'PASS' : 'FAIL'}）`,
    '',
    '## 1. 基线与候选概况',
    '',
    '| 项目 | 基线（Baseline） | 候选（Candidate） |',
    '|---|---|---|',
    `| 契约版本 | ${report.baseline.contextVersion ?? 'null'} | ${report.candidate.contextVersion ?? 'null'} |`,
    `| 数据源 | ${report.baseline.source} | ${report.candidate.source} |`,
    `| 审核目录大小 (B) | ${report.baseline.reviewDirBytes} | ${report.candidate.reviewDirBytes} |`,
    `| 模型版本 | ${report.baseline.metrics.modelVersion ?? '未记录'} | ${report.candidate.metrics.modelVersion ?? '未记录'} |`,
    `| 输入选择 | ${report.baseline.metrics.inputSelection ?? '未记录'} | ${report.candidate.metrics.inputSelection ?? '未记录'} |`,
    `| 耗时 (ms) | ${report.baseline.metrics.durationMs ?? '未记录'} | ${report.candidate.metrics.durationMs ?? '未记录'} |`,
    `| 源包大小 (B) | ${report.baseline.metrics.packageSizeBytes ?? '未记录'} | ${report.candidate.metrics.packageSizeBytes ?? '未记录'} |`,
    `| 峰值内存 (B) | ${report.baseline.metrics.peakMemoryBytes ?? '未记录'} | ${report.candidate.metrics.peakMemoryBytes ?? '未记录'} |`,
    '',
    '## 2. V24 竖向终态统计',
    '',
    `| 请求点 | 有效交段 | 确认无交 | 端点接触 | 边界不确定 | 不可用 | 失败 | 跳过 | 守恒校验 |`,
    `|---:|---:|---:|---:|---:|---:|---:|---:|---|`,
    `| ${report.verticalStats.requested} | ${report.verticalStats.positiveOverlap} | ${report.verticalStats.confirmedDisjoint} | ${report.verticalStats.touchOnly} | ${report.verticalStats.boundaryIndeterminate} | ${report.verticalStats.unavailable} | ${report.verticalStats.failed} | ${report.verticalStats.skipped} | ${report.verticalStats.terminalConservationOk ? 'PASS' : 'FAIL'} |`,
    '',
    '## 3. 图节点、候选与 PAL 计划对比',
    '',
    `- **图节点**：基线 ${report.graphDiff.baselineNodes} / 候选 ${report.graphDiff.candidateNodes}（新增 ${report.graphDiff.addedNodes.length}、删除 ${report.graphDiff.removedNodes.length}、修改 ${report.graphDiff.modifiedNodes.length}）`,
    `- **既有候选**：一致 ${report.candidateDiff.legacyUnchanged}、答案变更 ${report.candidateDiff.legacyAnswerChanged}、缺失 ${report.candidateDiff.legacyRemoved}、意外新增 ${report.candidateDiff.legacyAdded}`,
    `- **PAL 参考计划**：既有计划一致 ${report.palDiff.legacyPlanUnchanged}、计划变更 ${report.palDiff.legacyPlanChanged}、摘要变更 ${report.palDiff.legacyDigestChanged}、新题型复算通过 ${report.palDiff.newKindVerified}/${report.palDiff.newKindVerified + report.palDiff.newKindFailed}`,
    '',
    '## 4. 差异解释与问题',
    '',
  ];
  for (const exp of report.explanations) lines.push(`- ${exp}`);
  for (const issue of report.issues) lines.push(`- **[FAIL]** ${issue}`);
  lines.push('');
  return lines.join('\n');
}
