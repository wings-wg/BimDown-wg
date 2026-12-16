import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Candidate } from './project.js';
import { buildCandidateTrace, packageProjectDataset } from './package.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

function writeReviewDir(group: string, source: 'revit-host' | 'ifc-import', candidates: Candidate[], permission = 'pending') {
  const dir = mkdtempSync(join(tmpdir(), 'bim-pkg-'));
  roots.push(dir);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    version: 4,
    source,
    projectGroup: sha(group),
    trainingPermission: permission,
    split: 'review-only',
    candidates: candidates.length,
  }));
  writeFileSync(join(dir, 'candidates.jsonl'), candidates.map(c => JSON.stringify(c)).join('\n') + '\n');
  return dir;
}

const sampleCandidates: Candidate[] = [
  {
    kind: 'conversion',
    evidence: { object: 'E1', category: '门', owner: 'instance', key: 'IFC_NOMINAL_WIDTH', metres: 0.9 },
    question: 'E1 实例参数 IFC_NOMINAL_WIDTH 换算为毫米是多少？',
    answer: 900,
  },
  {
    kind: 'two-hop',
    evidence: { nodes: [{ object: 'E2', category: '门', edges: { hostedBy: 'E3' } }, { object: 'E3', category: '墙', edges: { belongsToLevel: 'E4' } }] },
    question: 'E2 的宿主所属楼层标识是什么？',
    answer: 'E4',
  },
  {
    kind: 'footprint-area',
    evidence: {
      room: 'E5',
      approximation: 'body-derived',
      ringsM: [
        [[0, 0], [5, 0], [5, 4], [0, 4], [0, 0]],
        [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]],
      ],
    },
    question: 'E5 的 IFC 空间轮廓水平投影面积是多少平方米？',
    answer: 16,
  },
  {
    kind: 'missing-room',
    evidence: { object: 'E2', category: '门', status: 'no-space-boundary' },
    question: 'E2 的相邻房间空间边界绑定状态是什么？',
    answer: 'no-space-boundary',
  },
];

describe('packageProjectDataset and computation traces', () => {
  it('enforces authorization gate and isolates unapproved runs to dev-unapproved', () => {
    const dir = writeReviewDir('group-A', 'ifc-import', sampleCandidates);
    expect(() => packageProjectDataset([dir])).toThrow('未获训练授权');

    const dev = packageProjectDataset([dir], { allowPending: true });
    expect(dev.manifest).toMatchObject({ auditPassed: true, emitted: 4, deduplicated: 0, splitCounts: { 'dev-unapproved': 4 } });
    expect(dev.splits.train['text-qa']).toHaveLength(0);
    expect(dev.splits['dev-unapproved']['text-qra']).toHaveLength(4);
  });

  it('deduplicates across same-group revisions, isolates groups across splits and emits verifiable traces', () => {
    const rev1 = writeReviewDir('group-A', 'ifc-import', sampleCandidates);
    const rev2 = writeReviewDir('group-A', 'revit-host', [
      sampleCandidates[0], // duplicate within group-A
      {
        kind: 'higher-level',
        evidence: { pair: [{ room: 'E5', projectElevationM: 0 }, { room: 'E6', projectElevationM: 3.5 }], projectedIntersectionM2: 8 },
        question: '这两个投影重叠的房间中，哪个房间的所属标高更高？回答房间标识。',
        answer: 'E6',
      },
    ]);
    const other = writeReviewDir('group-B', 'revit-host', [sampleCandidates[0]]);

    const result = packageProjectDataset([rev1, rev2, other], {
      approvedGroups: ['group-A', 'group-B'],
      groupSplits: { 'group-A': 'train', 'group-B': 'test' },
    });

    expect(result.manifest).toMatchObject({
      auditPassed: true,
      totalRead: 7,
      deduplicated: 1,
      emitted: 6,
      splitCounts: { train: 5, test: 1 },
      bySource: { 'ifc-import': 4, 'revit-host': 2 },
    });
    expect(result.manifest.splitGroups.train).toEqual([sha('group-A')]);
    expect(result.manifest.splitGroups.test).toEqual([sha('group-B')]);

    // Verify trace content on footprint-area (outer 20 - hole 4 = 16)
    const fpRow = result.splits.train['text-qra'].find(r => r.kind === 'footprint-area')!;
    const assistant = JSON.parse(fpRow.messages[2].content);
    expect(assistant.answer).toBe(16);
    expect(assistant.trace).toEqual([
      '计算 E5 外环面积 = 20 m²',
      '扣减 1 个孔洞面积 [4] m²',
      '净水平投影面积 = 16 m²',
    ]);
  });

  it('fails closed on tampered footprint area or de-identification leaks', () => {
    expect(() => buildCandidateTrace({
      ...sampleCandidates[2],
      answer: 99,
    })).toThrow('不一致');

    const leakedPath = writeReviewDir('group-C', 'ifc-import', [{
      kind: 'relation',
      evidence: { object: 'E1', category: '门', edges: { hostedBy: '/Users/alice/secret.rvt' } },
      question: 'E1 的宿主标识是什么？',
      answer: '/Users/alice/secret.rvt',
    }]);
    expect(() => packageProjectDataset([leakedPath], { allowPending: true })).toThrow('脱敏审计未通过');

    const leakedToken = writeReviewDir('group-D', 'ifc-import', [sampleCandidates[0]]);
    expect(() => packageProjectDataset([leakedToken], { allowPending: true, forbidPatterns: ['IFC_NOMINAL_WIDTH'] }))
      .toThrow('脱敏审计未通过');
  });
});
