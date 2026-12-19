import { describe, expect, it } from 'vitest';
import { spatialSites, verifySpatialLink } from './linked-spaces.js';
import type { SpatialCorrespondenceDiagnosis } from './spatial-correspondence.js';
import {
  CUBIC_FEET_TO_CUBIC_METRES,
  SOLID_VOLUME_ALGORITHM_VERSION,
  aabbsIntersect,
  crossCheckSpatialLayers,
  screenSpatialBboxCandidates,
  transformAabbCorners,
  verifyMultiTargetUnionCoverage,
  verifyVolumeOverlapMetrics,
  type Aabb3D,
  type RigidTransform3D,
} from './solid-overlap.js';

describe('V25 3D solid overlap pure screening & numeric verification', () => {
  it('transforms all 8 corners under 45-degree rotation and detects narrow grid-missed pairs', () => {
    const c = Math.SQRT1_2;
    const rot45: RigidTransform3D = {
      originM: [10, 5, 0],
      basisX: [c, c, 0],
      basisY: [-c, c, 0],
      basisZ: [0, 0, 1],
    };
    const localBox: Aabb3D = { min: [0, 0, 0], max: [2, 1, 3] };
    const worldBox = transformAabbCorners(localBox, rot45);
    // Corner (0,1,0) -> (10 - c, 5 + c, 0); corner (2,0,0) -> (10 + 2c, 5 + 2c, 0); corner (2,1,0) -> (10 + c, 5 + 3c, 0)
    expect(worldBox.min[0]).toBeCloseTo(10 - c, 6);
    expect(worldBox.max[0]).toBeCloseTo(10 + 2 * c, 6);
    expect(worldBox.min[1]).toBeCloseTo(5, 6);
    expect(worldBox.max[1]).toBeCloseTo(5 + 3 * c, 6);
    expect(worldBox.min[2]).toBe(0);
    expect(worldBox.max[2]).toBe(3);

    // Narrow host room intersecting the rotated linked space near its corner, missed by 3x3 grid
    const hostRoomBox: Aabb3D = { min: [10 - c - 0.1, 5 + c - 0.1, 0], max: [10 - c + 0.1, 5 + c + 0.1, 3] };
    expect(aabbsIntersect(hostRoomBox, worldBox)).toBe(true);

    const screen = screenSpatialBboxCandidates(
      [
        { id: 'R1', kind: 'room', phaseId: 'P1', bboxM: hostRoomBox },
        { id: 'R_nobox', kind: 'room', phaseId: 'P1', bboxM: null },
        { id: 'R_unmapped', kind: 'room', phaseId: 'P_unmapped', bboxM: hostRoomBox },
      ],
      [
        { id: 'S1', kind: 'mep-space', phaseId: 'LP1', bboxM: localBox },
        { id: 'S_nobox', kind: 'mep-space', phaseId: 'LP1', bboxM: null },
      ],
      new Map([['P1', 'LP1']]),
      rot45,
      new Set(), // 3x3 grid missed the narrow overlap
    );

    expect(screen.candidates).toHaveLength(1);
    expect(screen.candidates[0]).toMatchObject({ sourceId: 'R1', targetId: 'S1', candidateSource: 'bbox-only' });
    expect(screen.gridMissedPairs).toHaveLength(1);
    expect(screen.noBoundingBoxHost).toEqual(['R_nobox']);
    expect(screen.noBoundingBoxLinked).toEqual(['S_nobox']);
    expect(screen.incomparableHost).toEqual(['R_unmapped']);
  });

  it('verifies volume bounds, ft3->m3 conversion, ratio denominators, and exchange symmetry', () => {
    const ab = verifyVolumeOverlapMetrics({
      sourceVolumeM3: 30,
      targetVolumeM3: 20,
      overlapVolumeM3: 10,
      sourceVolumeFt3: 30 / CUBIC_FEET_TO_CUBIC_METRES,
      targetVolumeFt3: 20 / CUBIC_FEET_TO_CUBIC_METRES,
      overlapVolumeFt3: 10 / CUBIC_FEET_TO_CUBIC_METRES,
      sourceRatio: 1 / 3,
      targetRatio: 0.5,
      relationClass: 'positive-overlap',
    });
    const ba = verifyVolumeOverlapMetrics({
      sourceVolumeM3: 20,
      targetVolumeM3: 30,
      overlapVolumeM3: 10,
      relationClass: 'positive-overlap',
    });
    expect(ab.overlapVolumeM3).toBe(ba.overlapVolumeM3);
    expect(ab.sourceRatio).toBe(ba.targetRatio);
    expect(ab.targetRatio).toBe(ba.sourceRatio);
    expect(ab.nativeReviewStatus).toBe('pending-independent-geometry-check');

    // Touch-only and disjoint with zero overlap
    expect(verifyVolumeOverlapMetrics({
      sourceVolumeM3: 12, targetVolumeM3: 15, overlapVolumeM3: 0, relationClass: 'touch-only',
    }).sourceRatio).toBe(0);

    // Zero denominator -> ratio must be null
    const zeroDen = verifyVolumeOverlapMetrics({
      sourceVolumeM3: 0, targetVolumeM3: 10, overlapVolumeM3: 0, sourceRatio: null, targetRatio: 0, relationClass: 'disjoint',
    });
    expect(zeroDen.sourceRatio).toBeNull();
    expect(() => verifyVolumeOverlapMetrics({
      sourceVolumeM3: 0, targetVolumeM3: 10, overlapVolumeM3: 0, sourceRatio: 0, relationClass: 'disjoint',
    })).toThrow(/分母为零/);

    // Reject overlap exceeding min(source, target)
    expect(() => verifyVolumeOverlapMetrics({
      sourceVolumeM3: 10, targetVolumeM3: 20, overlapVolumeM3: 10.5, relationClass: 'positive-overlap',
    })).toThrow(/上界/);

    // Reject positive overlap labeled as disjoint
    expect(() => verifyVolumeOverlapMetrics({
      sourceVolumeM3: 10, targetVolumeM3: 20, overlapVolumeM3: 1.0, relationClass: 'disjoint',
    })).toThrow(/不能携带正交叠/);

    // Reject tampered ft3 conversion
    expect(() => verifyVolumeOverlapMetrics({
      sourceVolumeM3: 10, targetVolumeM3: 20, overlapVolumeM3: 5,
      overlapVolumeFt3: 1, relationClass: 'positive-overlap',
    })).toThrow(/单位换算/);
  });

  it('verifies multi-target union coverage bounds and flags when summing overlaps exceeds source volume', () => {
    // Source room = 20 m3, overlapping two mutually-overlapping targets (14 m3 and 12 m3); true union = 18 m3
    const ok = verifyMultiTargetUnionCoverage(20, [14, 12], 18);
    expect(ok.sumExceedsSource).toBe(true);
    expect(ok.unionRatio).toBe(0.9);

    // Reject blindly summing 14 + 12 = 26 > 20
    expect(() => verifyMultiTargetUnionCoverage(20, [14, 12], 26)).toThrow(/上界/);
    // Reject union smaller than max single overlap
    expect(() => verifyMultiTargetUnionCoverage(20, [14, 12], 10)).toThrow(/小于单个目标/);

    // Allow 6-decimal rounding + tiny BRep union drift observed on multi-target real models, while still rejecting real violations
    expect(verifyMultiTargetUnionCoverage(55.214969, [55.135749, 0.000886], 55.136636).unionCoverageM3).toBe(55.136636);
    const fourteenTargets = [170.729461, 2.0, 2.0, 2.0, 1.0, 1.0, 1.0, 0.5, 0.2, 0.1, 0.1, 0.1, 0.1, 0.036375];
    expect(verifyMultiTargetUnionCoverage(192.684497, fourteenTargets, 180.865851).unionCoverageM3).toBe(180.865851);
    expect(() => verifyMultiTargetUnionCoverage(192.684497, fourteenTargets, 180.8669)).toThrow(/上界/);
  });

  it('cross-checks V23 point hits, V24 vertical overlap, and V25 solid overlap', () => {
    expect(crossCheckSpatialLayers({ v23HitCount: 3, v24PositiveOverlapCount: 1, v25RelationClass: 'positive-overlap' }))
      .toBe('consistent');
    expect(crossCheckSpatialLayers({ v23HitCount: 0, v24PositiveOverlapCount: 0, v25RelationClass: 'positive-overlap' }))
      .toBe('grid-missed-but-solid-overlap');
    expect(crossCheckSpatialLayers({ v23HitCount: 0, v24PositiveOverlapCount: 1, v25RelationClass: 'disjoint' }))
      .toBe('conflict');
    expect(crossCheckSpatialLayers({ v23HitCount: 1, v24PositiveOverlapCount: 0, v25RelationClass: 'disjoint' }))
      .toBe('conflict');
    expect(crossCheckSpatialLayers({ v23HitCount: 0, v24PositiveOverlapCount: 0, v25RelationClass: 'sub-tolerance-indeterminate' }))
      .toBe('indeterminate');
  });
});

describe('V25 solid-overlap integration inside verifySpatialLink', () => {
  function v25Fixture() {
    const pt = [1, 1, 1];
    const gridSamples = Array.from({ length: 9 }, (_, i) => ({
      status: 'inside',
      pointM: [0.5 + (i % 3), 0.5 + Math.floor(i / 3), 1],
    }));
    const host: any = {
      version: 25,
      linksEnabled: true,
      modelRevision: 'host-rev-25',
      coverage: { execution: { space: { requested: true } } },
      phaseOrder: ['p1'],
      spatialSites: {
        r1: { kind: 'room', phaseId: 'p1', status: 'inside', pointM: pt, grid: { status: 'observed', boundsM: [0, 0, 3, 3], samples: gridSamples } },
        r2: { kind: 'room', phaseId: 'p1', status: 'inside', pointM: [5, 5, 1], grid: { status: 'observed', boundsM: [4, 4, 7, 7], samples: gridSamples.map(s => ({ status: 'inside', pointM: [s.pointM[0] + 4, s.pointM[1] + 4, 1] })) } },
      },
    };
    const childManifest: any = {
      version: 25,
      linksEnabled: true,
      modelRevision: 'child-rev-25',
      coverage: { execution: { space: { requested: true } } },
      phaseOrder: ['cp1'],
      spatialSites: {
        s1: { kind: 'mep-space', phaseId: 'cp1', status: 'inside', pointM: pt, grid: { status: 'observed', boundsM: [0, 0, 3, 3], samples: gridSamples } },
        s2: { kind: 'mep-space', phaseId: 'cp1', status: 'inside', pointM: [5, 5, 1], grid: { status: 'observed', boundsM: [4, 4, 7, 7], samples: gridSamples.map(s => ({ status: 'inside', pointM: [s.pointM[0] + 4, s.pointM[1] + 4, 1] })) } },
      },
    };
    const identity = { originM: [0, 0, 0], basisX: [1, 0, 0], basisY: [0, 1, 0], basisZ: [0, 0, 1] };
    const hitProbe = (targetId: string, pointM: number[]) => ({
      status: 'hit', targetId, targetKind: 'mep-space', targetPhaseId: 'cp1', pointM, parentPointM: pointM,
    });
    const missProbe = (pointM: number[]) => ({
      status: 'no-hit', targetId: null, targetKind: null, targetPhaseId: 'cp1', pointM, parentPointM: pointM,
    });
    const solid: any = {
      status: 'completed',
      hostRevision: 'host-rev-25',
      linkedDocumentId: 'D1',
      linkedRevision: 'child-rev-25',
      placementPath: ['link-uid-25'],
      referenceFrame: 'host-internal-xyz',
      sourceUnit: 'ft3',
      canonicalUnit: 'm3',
      boundaryOption: 'finish',
      volumeToleranceM3: 1e-6,
      algorithmVersion: SOLID_VOLUME_ALGORITHM_VERSION,
      budget: { maxPairs: 100, processedPairs: 3, truncated: false, unprocessedPairs: 0 },
      omissions: { gridMissedPairs: 1, noBoundingBoxCount: 0, incomparableCount: 0 },
      records: [
        {
          sourceId: 'r1', sourceKind: 'room', targetId: 's1', targetKind: 'mep-space',
          sourcePhaseId: 'p1', targetPhaseId: 'cp1', candidateSource: 'grid-and-bbox',
          status: 'completed', sourceVolumeM3: 27, targetVolumeM3: 27, overlapVolumeM3: 20,
          sourceRatio: 20 / 27, targetRatio: 20 / 27, relationClass: 'positive-overlap',
          unionCoverageM3: 20,
        },
        {
          sourceId: 'r2', sourceKind: 'room', targetId: 's2', targetKind: 'mep-space',
          sourcePhaseId: 'p1', targetPhaseId: 'cp1', candidateSource: 'bbox-only',
          status: 'completed', sourceVolumeM3: 15, targetVolumeM3: 15, overlapVolumeM3: 3,
          relationClass: 'positive-overlap',
        },
        {
          sourceId: 'r1', sourceKind: 'room', targetId: 's2', targetKind: 'mep-space',
          sourcePhaseId: 'p1', targetPhaseId: 'cp1', candidateSource: 'bbox-only',
          status: 'degraded-mirror', reason: 'mirrored-boolean-unsupported',
        },
      ],
    };
    const link: any = {
      revitUniqueId: 'link-uid-25',
      transform: identity,
      content: { documentId: 'D1', sourceRevision: { versionGuid: 'child-rev-25' } },
      spatialCheck: {
        status: 'observed',
        phaseMap: { p1: 'cp1' },
        probes: { r1: hitProbe('s1', pt), r2: missProbe([5, 5, 1]) },
        grids: {
          r1: gridSamples.map(s => ({ ...hitProbe('s1', s.pointM), slices: { status: 'same-height' } })),
          r2: gridSamples.map(s => missProbe([s.pointM[0] + 4, s.pointM[1] + 4, 1])),
        },
        solid,
      },
    };
    return { host, childManifest, link, solid };
  }

  it('validates v25 solid overlap records, union checks, cross-layer counts and V26 diagnoses', () => {
    const { host, childManifest, link, solid } = v25Fixture();
    const diagnoses: SpatialCorrespondenceDiagnosis[] = [];
    const res = verifySpatialLink(spatialSites(host), spatialSites(childManifest), link, {
      placementPath: ['link-uid-25'],
      documentId: 'D1',
      linkedRevision: 'child-rev-25',
      onDiagnosis: d => diagnoses.push(d),
    }) as any;

    expect(res.solid).toMatchObject({
      status: 'completed',
      nativeReviewStatus: 'pending-independent-geometry-check',
      requested: 3,
      positiveOverlap: 2,
      degradedMirror: 1,
      bboxOnlyCandidates: 2,
      unionChecksPassed: 1,
      crossLayer: {
        consistent: 1,
        gridMissedButSolidOverlap: 1,
        indeterminate: 0,
        conflict: 0,
      },
    });
    expect(diagnoses).toHaveLength(3);
    expect(diagnoses.filter(d => d.concept === 'solid-volume-overlap' && d.status === 'ready')).toHaveLength(2);
    expect(diagnoses.filter(d => d.concept === 'solid-volume-overlap' && d.status === 'missing-data')).toHaveLength(1);

    // Reject solid evidence on v24
    host.version = 24;
    expect(() => verifySpatialLink(spatialSites(host), spatialSites(childManifest), link)).toThrow(/旧版/);
    host.version = 25;

    // Reject truncated budget claiming 0 unprocessed pairs
    solid.budget = { maxPairs: 2, processedPairs: 2, truncated: true, unprocessedPairs: 0 };
    expect(() => verifySpatialLink(spatialSites(host), spatialSites(childManifest), link)).toThrow(/预算截断/);
  });
});
