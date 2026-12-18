import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { executePlan, verifiedReferencePlan } from './pal-tools.js';
import { buildCandidateTrace, packageProjectDataset } from './package.js';
import { buildPreferencePairs } from './preference.js';
import { SYSTEM_PROMPTS, projectMessages, scoreProjectResponse } from './project-reward.js';
import type { Candidate } from './project.js';
import {
  SPATIAL_CORRESPONDENCE_CONCEPTS,
  adjudicateSpatialChecklist,
  buildSpatialReviewChecklist,
  diagnoseSpatialCorrespondence,
  mergeSpatialAnnotations,
  scopedSpatialKey,
  validateAdjudicatedChecklistForRelease,
  type SpatialPairEvidenceInput,
} from './spatial-correspondence.js';

function basePair(): SpatialPairEvidenceInput {
  return {
    source: {
      placementPath: [],
      documentId: 'HOST',
      revision: 'host-rev-1',
      phaseId: 'phase-new',
      kind: 'room',
      objectId: 'private-room-uid-101',
    },
    target: {
      placementPath: ['private-link-uid-1'],
      documentId: 'D1',
      revision: 'link-rev-1',
      phaseId: 'phase-mep-new',
      kind: 'mep-space',
      objectId: 'private-space-uid-202',
    },
    direction: 'host-to-link',
    phaseMapped: true,
    transformValid: true,
    documentMatched: true,
    sourceDistinctTargetCount: 1,
    targetDistinctSourceCount: 1,
    hasReverseHit: true,
    v23Samples: [
      { zM: 1.0, sourceInside: true, targetInside: true },
      { zM: 2.0, sourceInside: true, targetInside: true },
    ],
    v24Vertical: {
      status: 'completed',
      toleranceM: 1e-6,
      sourceSegmentsM: [{ startM: 0.5, endM: 3.0 }],
      targetSegmentsM: [{ startM: 0.0, endM: 2.5 }],
    },
  };
}

describe('V26 C1/C2 spatial correspondence semantics & diagnostics', () => {
  it('strictly separates the four C1 concepts and isolates repeated placements by scope', () => {
    expect(SPATIAL_CORRESPONDENCE_CONCEPTS['point-containment'].allowsAreaOrVolumeRatio).toBe(false);
    expect(SPATIAL_CORRESPONDENCE_CONCEPTS['vertical-line-overlap'].allowsAreaOrVolumeRatio).toBe(false);
    expect(SPATIAL_CORRESPONDENCE_CONCEPTS['solid-volume-overlap'].allowsAreaOrVolumeRatio).toBe(true);
    expect(SPATIAL_CORRESPONDENCE_CONCEPTS['human-confirmed-correspondence'].requiresHumanAdjudication).toBe(true);

    const a = basePair().target;
    const b = { ...a, placementPath: ['private-link-uid-2'] };
    expect(scopedSpatialKey(a)).not.toBe(scopedSpatialKey(b));

    // Attempting to compute an area/volume ratio from discrete sampling or 1D line intervals is blocked
    const sampleRatio = diagnoseSpatialCorrespondence(basePair(), 'point-containment', {
      requestAreaOrVolumeRatio: true,
    });
    expect(sampleRatio.status).toBe('semantic-mismatch');
    expect(sampleRatio.canEmitDefiniteAnswer).toBe(false);
    expect(sampleRatio.findings).toContain('ratio-from-samples-forbidden');

    const lineRatio = diagnoseSpatialCorrespondence(basePair(), 'vertical-line-overlap', {
      requestAreaOrVolumeRatio: true,
    });
    expect(lineRatio.status).toBe('semantic-mismatch');
    expect(lineRatio.canEmitDefiniteAnswer).toBe(false);
  });

  it('recomputes valid vertical-line-overlap and blocks solid-volume-overlap or unreviewed correspondence', () => {
    const lineOk = diagnoseSpatialCorrespondence(basePair(), 'vertical-line-overlap');
    expect(lineOk.status).toBe('ready');
    expect(lineOk.canEmitDefiniteAnswer).toBe(true);
    expect(lineOk.recomputedOverlapM).toBe(2.0);
    expect(lineOk.findings).toEqual([]);

    // v23/v24 evidence cannot satisfy v25 solid-volume-overlap
    const volumeBlocked = diagnoseSpatialCorrespondence(basePair(), 'solid-volume-overlap');
    expect(volumeBlocked.status).toBe('missing-data');
    expect(volumeBlocked.canEmitDefiniteAnswer).toBe(false);
    expect(volumeBlocked.findings).toContain('missing-solid');

    // Human-confirmed correspondence requires explicit adjudication
    const unreviewed = diagnoseSpatialCorrespondence(basePair(), 'human-confirmed-correspondence');
    expect(unreviewed.status).toBe('applicability-unconfirmed');
    expect(unreviewed.canEmitDefiniteAnswer).toBe(false);
    expect(unreviewed.findings).toContain('human-review-required');

    const reviewed = diagnoseSpatialCorrespondence(
      { ...basePair(), humanReview: { confirmed: true, adjudication: 'match', reviewerId: 'rev-A' } },
      'human-confirmed-correspondence',
    );
    expect(reviewed.status).toBe('ready');
    expect(reviewed.canEmitDefiniteAnswer).toBe(true);
  });

  it('reports one-to-many, many-to-one, one-way-hit, geometry-conflict and negative failure fixtures', () => {
    const cardinality = diagnoseSpatialCorrespondence(
      { ...basePair(), sourceDistinctTargetCount: 2, targetDistinctSourceCount: 3, hasReverseHit: false },
      'point-containment',
    );
    expect(cardinality.findings).toEqual(expect.arrayContaining(['one-to-many', 'many-to-one', 'one-way-hit']));

    // Negative fixture 1: deleted phase map
    const noPhase = diagnoseSpatialCorrespondence({ ...basePair(), phaseMapped: false }, 'vertical-line-overlap');
    expect(noPhase.status).toBe('missing-data');
    expect(noPhase.canEmitDefiniteAnswer).toBe(false);
    expect(noPhase.findings).toContain('missing-phase-map');

    // Negative fixture 2: tampered transform
    const badTransform = diagnoseSpatialCorrespondence({ ...basePair(), transformValid: false }, 'vertical-line-overlap');
    expect(badTransform.status).toBe('conflict');
    expect(badTransform.canEmitDefiniteAnswer).toBe(false);
    expect(badTransform.findings).toContain('invalid-transform');

    // Negative fixture 3: replaced document / revision mismatch
    const badDoc = diagnoseSpatialCorrespondence({ ...basePair(), documentMatched: false }, 'vertical-line-overlap');
    expect(badDoc.status).toBe('conflict');
    expect(badDoc.canEmitDefiniteAnswer).toBe(false);
    expect(badDoc.findings).toContain('document-mismatch');

    // Negative fixture 4: missing solid
    const missingSolid = diagnoseSpatialCorrespondence(
      { ...basePair(), v24Vertical: { status: 'unavailable' } },
      'vertical-line-overlap',
    );
    expect(missingSolid.status).toBe('missing-data');
    expect(missingSolid.canEmitDefiniteAnswer).toBe(false);
    expect(missingSolid.findings).toContain('missing-solid');

    // Negative fixture 5: geometry conflict between v23 sample and v24 interval
    const conflict = diagnoseSpatialCorrespondence(
      {
        ...basePair(),
        v23Samples: [{ zM: 2.0, sourceInside: true, targetInside: true }],
        v24Vertical: {
          status: 'completed',
          sourceSegmentsM: [{ startM: 0.0, endM: 1.0 }], // excludes z=2.0
          targetSegmentsM: [{ startM: 0.0, endM: 2.5 }],
        },
      },
      'vertical-line-overlap',
    );
    expect(conflict.status).toBe('conflict');
    expect(conflict.canEmitDefiniteAnswer).toBe(false);
    expect(conflict.findings).toContain('geometry-conflict');
  });

  it('builds a de-identified review checklist without leaking private IDs', () => {
    const d1 = diagnoseSpatialCorrespondence(basePair(), 'vertical-line-overlap');
    const d2 = diagnoseSpatialCorrespondence({ ...basePair(), phaseMapped: false }, 'vertical-line-overlap');
    const checklist = buildSpatialReviewChecklist('P000999', [d1, d2]);
    expect(checklist.reviewStatus).toBe('pending-human-review');
    expect(checklist.totalPairs).toBe(2);
    expect(checklist.byStatus.ready).toBe(1);
    expect(checklist.byStatus['missing-data']).toBe(1);
    expect(checklist.items[0].recomputedOverlapM).toBe(2.0);
    expect(checklist.items[1].recomputedOverlapM).toBeNull();
    expect(JSON.stringify(checklist)).not.toMatch(/private-room-uid-101|private-space-uid-202|private-link-uid-1/);
  });
});

describe('V26 C3 bounded PAL tool vertical_interval_overlap@1', () => {
  it('executes valid interval overlap plans with deterministic executionDigest', () => {
    const evidence = {
      sourceSegmentsM: [{ startM: 0.5, endM: 3.0 }, { startM: 4.0, endM: 5.5 }],
      targetSegmentsM: [{ startM: 1.0, endM: 4.5 }],
    };
    const res = executePlan(evidence, [{
      tool: 'vertical_interval_overlap@1',
      inputs: { sourceIntervals: '/sourceSegmentsM', targetIntervals: '/targetSegmentsM' },
    }]);
    expect(res.status).toBe('executed');
    if (res.status !== 'executed') throw new Error('Expected executed plan');
    expect(res.result).toBe(2.5);
    expect(res.executionDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('blocks indeterminate boundaries, reversed intervals, unbounded arrays, bad pointers and unknown versions', () => {
    // Sub-tolerance overlap -> C3-07 execution-failed (never silently emits a definite value)
    const indet = executePlan(
      { a: [{ startM: 0, endM: 1 + 4e-7 }], b: [{ startM: 1, endM: 2 }] },
      [{ tool: 'vertical_interval_overlap@1', inputs: { sourceIntervals: '/a', targetIntervals: '/b' } }],
    );
    expect(indet).toMatchObject({ status: 'execution-failed', gate: 'C3-07' });

    // Reversed interval -> C3-04 rejected
    const reversed = executePlan(
      { a: [{ startM: 3, endM: 1 }], b: [{ startM: 0, endM: 2 }] },
      [{ tool: 'vertical_interval_overlap@1', inputs: { sourceIntervals: '/a', targetIntervals: '/b' } }],
    );
    expect(reversed).toMatchObject({ status: 'rejected', gate: 'C3-04' });

    // Unbounded array (> 64 intervals) -> C3-04 rejected
    const huge = Array.from({ length: 65 }, (_, i) => ({ startM: i * 2, endM: i * 2 + 1 }));
    const tooMany = executePlan(
      { a: huge, b: [{ startM: 0, endM: 1 }] },
      [{ tool: 'vertical_interval_overlap@1', inputs: { sourceIntervals: '/a', targetIntervals: '/b' } }],
    );
    expect(tooMany).toMatchObject({ status: 'rejected', gate: 'C3-04' });

    // Unknown tool version -> C3-03 rejected
    const unknown = executePlan(
      { a: [{ startM: 0, endM: 2 }], b: [{ startM: 1, endM: 3 }] },
      [{ tool: 'vertical_interval_overlap@99', inputs: { sourceIntervals: '/a', targetIntervals: '/b' } }],
    );
    expect(unknown).toMatchObject({ status: 'rejected', gate: 'C3-03' });
  });
});

describe('V26 end-to-end vertical-overlap pipeline & dual-annotator adjudication workflow', () => {
  it('wires vertical-overlap through PAL reference plan, reward scoring, preference pairs, and packageProjectDataset', () => {
    const candidate: Candidate = {
      kind: 'vertical-overlap',
      evidence: {
        pairDigest: 'a1b2c3d4e5f60708',
        sourceKind: 'room',
        targetKind: 'mep-space',
        gridIndex: 4,
        parallelToHostZ: true,
        unit: 'm',
        coordinateBasis: 'relative-to-min-endpoint',
        sourceIntervals: [{ startM: 0.5, endM: 3.0 }],
        targetIntervals: [{ startM: 0.0, endM: 2.5 }],
      },
      question: '配对 a1b2c3d4e5f60708（网格索引 4）的源对象与目标对象在给定竖向直线上的同轴区间交集总长度是多少（米 m，不代表三维交叠体积）？',
      answer: 2.0,
    };

    // System prompt for legacy kinds stays byte-identical, while vertical-overlap appends vertical tool catalog.
    const legacyPrompt = projectMessages({ kind: 'attribute', question: 'Q', evidence: { value: 1 } }, 'pal-qra')[0].content;
    expect(legacyPrompt).toBe(SYSTEM_PROMPTS['pal-qra']);
    const verticalPrompt = projectMessages(candidate, 'pal-qra')[0].content;
    expect(verticalPrompt).toContain('vertical_interval_overlap@1');
    expect(verticalPrompt.startsWith(SYSTEM_PROMPTS['pal-qra'])).toBe(true);

    // Reference plan executes and matches frozen answer.
    const { plan, execution } = verifiedReferencePlan(candidate);
    expect(plan).toEqual([{
      tool: 'vertical_interval_overlap@1',
      inputs: { sourceIntervals: '/sourceIntervals', targetIntervals: '/targetIntervals' },
    }]);
    expect(execution.result).toBe(2.0);

    // Trace & preference pairs pass reward verification.
    const qra = buildCandidateTrace(candidate);
    expect(qra.trace.length).toBeGreaterThanOrEqual(2);
    const pairs = buildPreferencePairs(candidate, qra);
    expect(pairs.some(p => p.view === 'text-qra' && p.perturbation === 'source-length-as-overlap')).toBe(true);
    expect(pairs.some(p => p.view === 'pal-qra')).toBe(true);

    const palScore = scoreProjectResponse(candidate, JSON.stringify({ plan, rationale: '使用竖向区间求交工具。' }), 'pal-qra');
    expect(palScore.correct).toBe(true);
    expect(palScore.reward).toBe(1);

    // Full packageProjectDataset integration on a temporary review directory.
    const dir = mkdtempSync(join(tmpdir(), 'bimdown-v26-pkg-'));
    try {
      const manifest = {
        format: 'bimdown-project-review',
        version: 4,
        source: 'revit-host',
        projectGroup: 'a'.repeat(64),
        trainingPermission: 'pending',
        candidates: 1,
        byKind: { 'vertical-overlap': 1 },
      };
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
      writeFileSync(join(dir, 'candidates.jsonl'), JSON.stringify(candidate) + '\n');
      const packaged = packageProjectDataset([dir], { allowPending: true });
      expect(packaged.manifest.emitted).toBe(1);
      expect(packaged.splits['dev-unapproved']['text-qa']).toHaveLength(1);
      expect(packaged.splits['dev-unapproved']['text-qra']).toHaveLength(1);
      expect(packaged.splits['dev-unapproved']['pal-qra']).toHaveLength(1);
      expect(packaged.rlvr['dev-unapproved'][0].reference.answer).toBe(2.0);
      expect(packaged.preference['dev-unapproved'].length).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('merges dual annotations, detects disagreements, adjudicates, and enforces release gates', () => {
    const dReady = diagnoseSpatialCorrespondence(basePair(), 'vertical-line-overlap');
    const dMissing = diagnoseSpatialCorrespondence({ ...basePair(), phaseMapped: false, target: { ...basePair().target, objectId: 'private-space-uid-203' } }, 'vertical-line-overlap');
    const dSemantic = diagnoseSpatialCorrespondence(
      { ...basePair(), target: { ...basePair().target, objectId: 'private-space-uid-204' } },
      'point-containment',
      { requestAreaOrVolumeRatio: true },
    );
    const checklist = buildSpatialReviewChecklist('P000901', [dReady, dMissing, dSemantic]);
    const [pReady, pMissing, pSemantic] = checklist.items.map(i => i.pairDigest);

    // Reject same reviewer ID acting as both Reviewer A and Reviewer B
    expect(() => mergeSpatialAnnotations(
      checklist,
      [{ pairDigest: pReady, reviewerId: 'rev-1', decision: 'match' }],
      [{ pairDigest: pReady, reviewerId: 'rev-1', decision: 'match' }],
    )).toThrow(/同一审阅人/);

    // Merge independent annotations with one disagreement on pMissing
    const merged = mergeSpatialAnnotations(
      checklist,
      [
        { pairDigest: pReady, reviewerId: 'rev-A', decision: 'match' },
        { pairDigest: pMissing, reviewerId: 'rev-A', decision: 'insufficient-evidence' },
        { pairDigest: pSemantic, reviewerId: 'rev-A', decision: 'insufficient-evidence' },
      ],
      [
        { pairDigest: pReady, reviewerId: 'rev-B', decision: 'match' },
        { pairDigest: pMissing, reviewerId: 'rev-B', decision: 'no-correspondence' },
        { pairDigest: pSemantic, reviewerId: 'rev-B', decision: 'insufficient-evidence' },
      ],
    );
    expect(merged.checklist.reviewStatus).toBe('needs-adjudication');
    expect(merged.summary.bothAnnotated).toBe(3);
    expect(merged.summary.agreed).toBe(2);
    expect(merged.summary.disagreed).toBe(1);
    expect(merged.summary.disagreedPairs).toEqual([pMissing]);
    expect(merged.summary.agreementRate).toBeCloseTo(2 / 3, 6);

    // Reject adjudicating a disagreement without resolvedDisagreement=true and rationale
    expect(() => adjudicateSpatialChecklist(merged.checklist, [
      { pairDigest: pMissing, adjudicatorId: 'adj-1', decision: 'insufficient-evidence', resolvedDisagreement: false, rationale: '' },
    ])).toThrow(/双人分歧/);

    // Reject adjudicating a C1 semantic-mismatch item as match
    expect(() => adjudicateSpatialChecklist(merged.checklist, [
      { pairDigest: pSemantic, adjudicatorId: 'adj-1', decision: 'match', resolvedDisagreement: false, rationale: 'override' },
    ])).toThrow(/语义不匹配/);

    // Release gate blocks non-adjudicated checklist
    const preGate = validateAdjudicatedChecklistForRelease([merged.checklist]);
    expect(preGate.ok).toBe(false);

    // Full valid adjudication
    const adjudicated = adjudicateSpatialChecklist(merged.checklist, [
      { pairDigest: pReady, adjudicatorId: 'adj-1', decision: 'match', resolvedDisagreement: false, rationale: '双人一致，竖向交段 2.0 m 核验通过。' },
      { pairDigest: pMissing, adjudicatorId: 'adj-1', decision: 'insufficient-evidence', resolvedDisagreement: true, rationale: '缺少阶段映射，按缺证处理。' },
      { pairDigest: pSemantic, adjudicatorId: 'adj-1', decision: 'insufficient-evidence', resolvedDisagreement: false, rationale: '离散点不可换算体积占比。' },
    ]);
    expect(adjudicated.checklist.reviewStatus).toBe('adjudicated');
    expect(adjudicated.summary.readyForRelease).toBe(true);
    expect(adjudicated.summary.resolvedDisagreements).toBe(1);

    // Release gate passes for clean, isolated adjudicated checklist
    const cleanGate = validateAdjudicatedChecklistForRelease([adjudicated.checklist], {
      groupSplits: { P000901: 'test' },
      forbidPatterns: ['SecretProjectName'],
    });
    expect(cleanGate.ok).toBe(true);
    expect(cleanGate.adjudicatedPairs).toBe(3);
    expect(cleanGate.byDecision.match).toBe(1);
    expect(cleanGate.byDecision['insufficient-evidence']).toBe(2);

    // Release gate blocks cross-split pairDigest leakage
    const duplicatedOtherGroup = { ...adjudicated.checklist, projectGroup: 'P000902' };
    const splitLeakGate = validateAdjudicatedChecklistForRelease([adjudicated.checklist, duplicatedOtherGroup], {
      groupSplits: { P000901: 'train', P000902: 'test' },
    });
    expect(splitLeakGate.ok).toBe(false);
    expect(splitLeakGate.issues.some(i => i.includes('跨集合重复'))).toBe(true);

    // Release gate blocks de-identification leakage (e.g. host path in rationale)
    const leaky = {
      ...adjudicated.checklist,
      items: adjudicated.checklist.items.map((item, idx) =>
        idx === 0 && item.adjudication
          ? { ...item, adjudication: { ...item.adjudication, rationale: '来源 /Users/alice/model.rvt' } }
          : item,
      ),
    };
    const leakGate = validateAdjudicatedChecklistForRelease([leaky]);
    expect(leakGate.ok).toBe(false);
    expect(leakGate.issues.some(i => i.includes('脱敏检查失败'))).toBe(true);
  });
});
