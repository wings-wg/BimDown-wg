import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Candidate, GraphNode } from './project.js';
import { compareVerticalRegression, formatVerticalRegressionMarkdown } from './regression-report.js';

function writeReviewDir(
  dir: string,
  manifest: Record<string, unknown>,
  graph: GraphNode[],
  candidates: Candidate[],
) {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(dir, 'graph.jsonl'), graph.map(g => JSON.stringify(g)).join('\n') + '\n');
  writeFileSync(join(dir, 'candidates.jsonl'), candidates.map(c => JSON.stringify(c)).join('\n') + '\n');
}

function sampleGraph(): GraphNode[] {
  return [
    { object: 'E1', category: '楼层', edges: {} },
    { object: 'E2', category: '墙', edges: { belongsToLevel: 'E1' } },
  ];
}

function sampleLegacyCandidates(): Candidate[] {
  return [
    {
      kind: 'attribute',
      evidence: { object: 'E2', category: '墙', owner: 'instance', key: 'WALL_USER_HEIGHT_PARAM', metres: 3.2 },
      question: 'E2 的 WALL_USER_HEIGHT_PARAM 是多少（米 m）？',
      answer: 3.2,
    },
    {
      kind: 'relation',
      evidence: { object: 'E2', category: '墙', edges: { belongsToLevel: 'E1' } },
      question: 'E2 的所属楼层标识是什么？',
      answer: 'E1',
    },
  ];
}

function sampleVerticalCandidate(): Candidate {
  return {
    kind: 'vertical-overlap',
    evidence: {
      pairDigest: '0123456789abcdef',
      sourceKind: 'room',
      targetKind: 'mep-space',
      gridIndex: 1,
      parallelToHostZ: true,
      unit: 'm',
      coordinateBasis: 'relative-to-min-endpoint',
      sourceIntervals: [{ startM: 0.0, endM: 3.0 }],
      targetIntervals: [{ startM: 0.5, endM: 2.5 }],
    },
    question: '配对 0123456789abcdef（网格索引 1）的源对象与目标对象在给定竖向直线上的同轴区间交集总长度是多少（米 m，不代表三维交叠体积）？',
    answer: 2.0,
  };
}

describe('V24.6 regression comparator', () => {
  it('passes when V24 preserves V23 graph, legacy candidates, PAL digests, and conserves vertical terminal counts', () => {
    const root = mkdtempSync(join(tmpdir(), 'bimdown-v24-reg-'));
    const baseDir = join(root, 'v23');
    const candDir = join(root, 'v24');
    try {
      mkdirSync(baseDir);
      mkdirSync(candDir);

      writeReviewDir(
        baseDir,
        {
          format: 'bimdown-project-review',
          version: 4,
          source: 'revit-host',
          contextVersion: 23,
          projectGroup: 'a'.repeat(64),
          placements: [{ path: ['E9'], state: 'exported', spatialCheck: { status: 'observed' } }],
        },
        sampleGraph(),
        sampleLegacyCandidates(),
      );

      writeReviewDir(
        candDir,
        {
          format: 'bimdown-project-review',
          version: 4,
          source: 'revit-host',
          contextVersion: 24,
          projectGroup: 'a'.repeat(64),
          placements: [{
            path: ['E9'],
            state: 'exported',
            spatialCheck: {
              status: 'observed',
              vertical: {
                status: 'completed',
                requested: 5,
                positiveOverlap: 2,
                confirmedDisjoint: 1,
                touchOnly: 0,
                boundaryIndeterminate: 1,
                unavailable: 1,
                failed: 0,
                skipped: 2,
                parallelToHostZ: 4,
                tiltedToHostZ: 0,
                v23CrossCheck: { checkedSamples: 6, consistent: 5, nearBoundary: 1, conflict: 0, indeterminate: 0 },
              },
            },
          }],
        },
        sampleGraph(),
        [...sampleLegacyCandidates(), sampleVerticalCandidate()],
      );

      const report = compareVerticalRegression(baseDir, candDir, {
        baselineMetrics: { modelVersion: 'Snowdon-Arch-2026', durationMs: 1200, packageSizeBytes: 500000, peakMemoryBytes: 120000000 },
        candidateMetrics: { modelVersion: 'Snowdon-Arch-2026', durationMs: 1450, packageSizeBytes: 520000, peakMemoryBytes: 125000000 },
      });

      expect(report.ok).toBe(true);
      expect(report.issues).toEqual([]);
      expect(report.verticalStats.terminalConservationOk).toBe(true);
      expect(report.verticalStats.requested).toBe(5);
      expect(report.verticalStats.skipped).toBe(2);
      expect(report.graphDiff.identical).toBe(true);
      expect(report.candidateDiff.legacyIdentical).toBe(true);
      expect(report.candidateDiff.legacyUnchanged).toBe(2);
      expect(report.candidateDiff.newKindsAdded).toEqual({ 'vertical-overlap': 1 });
      expect(report.palDiff.allVerified).toBe(true);
      expect(report.palDiff.legacyPlanUnchanged).toBe(2);
      expect(report.palDiff.newKindVerified).toBe(1);

      const md = formatVerticalRegressionMarkdown(report);
      expect(md).toContain('# V24.6 回归对比报告（PASS）');
      expect(md).toContain('Snowdon-Arch-2026');
      expect(md).toContain('vertical-overlap: 1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails and explains legacy answer drift, graph mutation, and broken vertical terminal conservation', () => {
    const root = mkdtempSync(join(tmpdir(), 'bimdown-v24-reg-fail-'));
    const baseDir = join(root, 'v23');
    const candDir = join(root, 'v24');
    try {
      mkdirSync(baseDir);
      mkdirSync(candDir);

      writeReviewDir(
        baseDir,
        { format: 'bimdown-project-review', version: 4, source: 'revit-host', contextVersion: 23, projectGroup: 'b'.repeat(64) },
        sampleGraph(),
        sampleLegacyCandidates(),
      );

      // Mutate graph, alter a legacy answer, and break terminal conservation (requested=5 != 2+1+0+0+0+0)
      const brokenGraph = [...sampleGraph(), { object: 'E3', category: '门', edges: { belongsToLevel: 'E1' } }];
      const brokenLegacy = sampleLegacyCandidates();
      brokenLegacy[0] = { ...brokenLegacy[0], answer: 9.9 }; // disagrees with evidence -> also fails PAL verification

      writeReviewDir(
        candDir,
        {
          format: 'bimdown-project-review',
          version: 4,
          source: 'revit-host',
          contextVersion: 24,
          projectGroup: 'b'.repeat(64),
          placements: [{
            path: ['E9'],
            state: 'exported',
            spatialCheck: {
              status: 'observed',
              vertical: {
                status: 'completed',
                requested: 5,
                positiveOverlap: 2,
                confirmedDisjoint: 1,
                touchOnly: 0,
                boundaryIndeterminate: 0,
                unavailable: 0,
                failed: 0,
                skipped: 0,
              },
            },
          }],
        },
        brokenGraph,
        brokenLegacy,
      );

      const report = compareVerticalRegression(baseDir, candDir);
      expect(report.ok).toBe(false);
      expect(report.verticalStats.terminalConservationOk).toBe(false);
      expect(report.graphDiff.identical).toBe(false);
      expect(report.graphDiff.addedNodes).toEqual(['E3']);
      expect(report.candidateDiff.legacyIdentical).toBe(false);
      expect(report.candidateDiff.legacyAnswerChanged).toBe(1);
      expect(report.palDiff.allVerified).toBe(false);
      expect(report.palDiff.candidateFailed).toBe(1);
      expect(report.issues.length).toBeGreaterThanOrEqual(4);

      const md = formatVerticalRegressionMarkdown(report);
      expect(md).toContain('# V24.6 回归对比报告（FAIL）');
      expect(md).toContain('[FAIL]');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
