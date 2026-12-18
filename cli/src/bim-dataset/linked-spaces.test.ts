import { expect, it } from 'vitest';
import { spatialSites, verifySpatialLink } from './linked-spaces.js';
import { FEET_TO_METRES, VERTICAL_INTERVAL_ALGORITHM_VERSION } from './vertical-intervals.js';

function fixture() {
  const common = { version: 21, linksEnabled: true, coverage: { execution: { space: { requested: true } } } };
  const host = spatialSites({ ...common, phaseOrder: ['a', 'b'], spatialSites: {
    shared: { phaseId: 'b', kind: 'room', status: 'inside', pointM: [8, 21, 3] },
    missing: { phaseId: null, kind: 'room', status: 'unavailable', pointM: null },
  } });
  const child = spatialSites({ ...common, phaseOrder: ['x', 'y'], spatialSites: {
    shared: { phaseId: 'y', kind: 'mep-space', status: 'inside', pointM: [2, 1, 3] },
  } });
  const link: any = {
    transform: { originM: [10, 20, 0], basisX: [0, 1, 0], basisY: [-1, 0, 0], basisZ: [0, 0, 1] },
    spatialCheck: { status: 'observed', phaseMap: { a: 'y', b: 'y' },
      probes: { shared: { status: 'hit', pointM: [1, 2, 3], targetId: 'shared' } } },
  };
  return { host, child, link, read: () => verifySpatialLink(host, child, link) };
}

it('scopes identities by placement and verifies a rotated, translated point and many-to-one phases', () => {
  const { read, link } = fixture();
  expect(read()).toMatchObject({ sourceSkipped: 1, roomToSpace: 1 });
  link.transform.originM[0]++;
  expect(read).toThrow(/变换/);
});

it('rejects missing probes, phase reversal, wrong target kinds and out-of-phase hits', () => {
  const { read, link, child } = fixture();
  const check = link.spatialCheck;
  check.phaseMap.b = 'x';
  expect(read).toThrow(/顺序/);
  check.phaseMap.a = 'x';
  expect(read).toThrow(/目标/);
  check.phaseMap.b = 'y';
  child!.sites.get('shared').kind = 'room';
  expect(read).toThrow(/目标/);
  check.probes = {};
  expect(read).toThrow(/数量/);
});

it('keeps unmapped phases, misses and extraction errors separate from hits', () => {
  const { read, link, child } = fixture();
  const check = link.spatialCheck;
  check.probes.shared = { status: 'no-hit', pointM: [1, 2, 3], targetId: null };
  expect(read()).toMatchObject({ noHit: 1, roomToSpace: 0 });
  child!.sites.clear();
  expect(read()).toMatchObject({ noHit: 0, noKnownTarget: 1 });
  check.probes.shared = { status: 'extraction-failed' };
  expect(read()).toMatchObject({ failed: 1 });
  delete check.phaseMap.b;
  check.probes.shared = { status: 'unmapped' };
  expect(read()).toMatchObject({ unmapped: 1 });
});

function gridFixture() {
  const common = { version: 22, linksEnabled: true, coverage: { execution: { space: { requested: true } } },
    phaseOrder: ['a', 'b'] };
  const samples = Array.from({ length: 9 }, (_, i) => ({
    status: i < 3 ? 'inside' : i === 8 ? 'extraction-failed' : 'outside',
    pointM: [i % 3 + 0.5, Math.floor(i / 3) + 0.5, 1],
  }));
  const site = { kind: 'room', status: 'outside', phaseId: 'a', pointM: [0, 0, 1],
    grid: { status: 'observed', boundsM: [0, 0, 3, 3], samples } };
  const target = { ...site, kind: 'mep-space', phaseId: 'b' };
  const host = { ...common, spatialSites: { s: site, t: { ...site } } };
  const child = spatialSites({ ...common, spatialSites: { u: target, v: { ...target, pointM: [0, 0, 3], grid: { status: 'unavailable' } } } });
  const hits = (ids: (string | null)[]) => samples.map(({ pointM }, i) => i >= 3 ? null :
    { pointM, status: ids[i] ? 'hit' : 'no-hit', targetId: ids[i] });
  const grids: any = { s: hits(['u', 'v', null]), t: hits(['u', 'u', 'u']) };
  const link = { transform: { originM: [0, 0, 0], basisX: [1, 0, 0], basisY: [0, 1, 0], basisZ: [0, 0, 1] },
    spatialCheck: { status: 'observed', phaseMap: { a: 'b', b: 'b' }, probes: {}, grids } };
  return { host, samples, grids, read: () => verifySpatialLink(spatialSites(host), child, link) };
}

it('counts distinct spatial pairs per source and phase, even when the location point was outside', () => {
  const { host, read } = gridFixture();
  expect(read()).toMatchObject({ grid: { roomToSpace: 5, noHit: 1, distinctPairs: 3, mixedHitMiss: 1,
    multiTargetSources: 1, multiSourceTargets: 1, differentHeightPairs: 1, outside: 10, failedPoints: 2 } });
  host.spatialSites.t.phaseId = 'b';
  expect(read()).toMatchObject({ grid: { multiSourceTargets: 0 } });
});

it('rejects shifted grid coordinates, outside probes and missing grids', () => {
  const { grids, samples, read } = gridFixture();
  samples[0].pointM[0]++;
  expect(read).toThrow(/网格坐标/);
  samples[0].pointM[0]--;
  grids.s[3] = grids.s[1];
  expect(read).toThrow(/源空间外/);
  grids.s[3] = null;
  delete grids.t;
  expect(read).toThrow(/网格结果/);
});

function sliceFixture() {
  const fixture = gridFixture();
  fixture.host.version = 23;
  const { s, t } = fixture.grids;
  for (const probe of [s[0], ...t.slice(0, 3)]) probe.slices = { status: 'same-height' };
  const at = (z: number) => ({ pointM: [1.5, 0.5, z], hostPointM: [1.5, 0.5, z],
    sourceInside: z === 2, targetInside: true });
  s[1].slices = { status: 'observed', midpoint: at(2), reference: at(3) };
  return fixture;
}

it('distinguishes vertical overlap from a target-only reference and failed checks', () => {
  const { grids, read } = sliceFixture();
  expect(read()).toMatchObject({ slices: { sameHeight: 4, observed: 1, bothAtAllSamples: 0,
    midpoint: { both: 1 }, reference: { targetOnly: 1 } } });
  grids.s[1].slices.reference.sourceInside = true;
  expect(read()).toMatchObject({ slices: { bothAtAllSamples: 1 } });
  grids.s[1].slices = { status: 'extraction-failed' };
  expect(read()).toMatchObject({ slices: { failed: 1, observed: 0 } });
});

it('rejects wrong slice heights, host coordinates and fabricated or missing slice records', () => {
  const { grids, read } = sliceFixture();
  const probe = grids.s[1];
  probe.slices.midpoint.pointM[2]++;
  expect(read).toThrow(/切片/);
  probe.slices.midpoint.pointM[2]--;
  probe.slices.reference.hostPointM[0]++;
  expect(read).toThrow(/变换/);
  probe.slices = { status: 'same-height' };
  expect(read).toThrow(/切片/);
  delete probe.slices;
  expect(read).toThrow(/切片/);
});

function verticalFixture(transform = {
  originM: [10, 20, 5],
  basisX: [0, 1, 0],
  basisY: [1, 0, 0], // mirrored + rotated, still parallel to host Z
  basisZ: [0, 0, 1],
}) {
  const apply = (p: number[]) => [0, 1, 2].map(i =>
    transform.originM[i] + transform.basisX[i] * p[0] + transform.basisY[i] * p[1] + transform.basisZ[i] * p[2]);
  const common = {
    version: 24,
    linksEnabled: true,
    coverage: { execution: { space: { requested: true } } },
    phaseOrder: ['a', 'b'],
  };
  // Construct a canonical host grid so validateGrid passes, then transform host -> child inversely.
  const canonicalHostSamples = Array.from({ length: 9 }, (_, i) => ({
    status: i < 4 ? 'inside' : 'outside',
    pointM: [i % 3 + 0.5, Math.floor(i / 3) + 0.5, 6],
  }));
  const inv = (hp: number[]) => {
    const d = [hp[0] - transform.originM[0], hp[1] - transform.originM[1], hp[2] - transform.originM[2]];
    return [
      d[0] * transform.basisX[0] + d[1] * transform.basisX[1] + d[2] * transform.basisX[2],
      d[0] * transform.basisY[0] + d[1] * transform.basisY[1] + d[2] * transform.basisY[2],
      d[0] * transform.basisZ[0] + d[1] * transform.basisZ[1] + d[2] * transform.basisZ[2],
    ];
  };
  const host = {
    ...common,
    modelRevision: 'host-rev-1',
    spatialSites: {
      s: {
        kind: 'room',
        status: 'outside',
        phaseId: 'a',
        pointM: [0, 0, 6],
        grid: { status: 'observed', boundsM: [0, 0, 3, 3], samples: canonicalHostSamples },
      },
    },
  };
  const child = spatialSites({
    ...common,
    modelRevision: 'child-rev-1',
    spatialSites: {
      u: {
        kind: 'mep-space',
        status: 'outside',
        phaseId: 'b',
        pointM: inv([0.5, 0.5, 6]),
        grid: { status: 'unavailable' },
      },
      v: {
        kind: 'mep-space',
        status: 'outside',
        phaseId: 'b',
        pointM: [inv([1.5, 0.5, 6])[0], inv([1.5, 0.5, 6])[1], inv([1.5, 0.5, 6])[2] + 3],
        grid: { status: 'unavailable' },
      },
    },
  });

  const p0 = inv(canonicalHostSamples[0].pointM);
  const p1 = inv(canonicalHostSamples[1].pointM);
  const p2 = inv(canonicalHostSamples[2].pointM);
  const p3 = inv(canonicalHostSamples[3].pointM);
  const refU = child!.sites.get('u').pointM as number[];
  const refV = child!.sites.get('v').pointM as number[];
  const makeSlice = (p: number[], ref: number[], midSourceInside: boolean, refSourceInside: boolean) => {
    if (Math.abs(p[2] - ref[2]) <= 1e-6) return { status: 'same-height' };
    const mid = [p[0], p[1], (p[2] + ref[2]) / 2];
    const targetPt = [p[0], p[1], ref[2]];
    return {
      status: 'observed',
      midpoint: { pointM: mid, hostPointM: apply(mid), sourceInside: midSourceInside, targetInside: true },
      reference: { pointM: targetPt, hostPointM: apply(targetPt), sourceInside: refSourceInside, targetInside: true },
    };
  };

  const grids: any = {
    s: [
      { status: 'hit', pointM: p0, targetId: 'u', slices: makeSlice(p0, refU, true, true) },
      { status: 'hit', pointM: p1, targetId: 'v', slices: makeSlice(p1, refV, true, false) },
      { status: 'hit', pointM: p2, targetId: 'u', slices: makeSlice(p2, refU, true, true) },
      { status: 'hit', pointM: p3, targetId: 'u', slices: makeSlice(p3, refU, true, true) },
      null, null, null, null, null,
    ],
  };

  const makeLine = (p: number[], z0: number, z1: number) => {
    const linkedStartM = [p[0], p[1], z0];
    const linkedEndM = [p[0], p[1], z1];
    return {
      linkedStartM,
      linkedEndM,
      hostStartM: apply(linkedStartM),
      hostEndM: apply(linkedEndM),
      marginM: 0.5,
    };
  };

  const parallel = Math.abs(transform.basisZ[0]) <= 1e-6 &&
    Math.abs(transform.basisZ[1]) <= 1e-6 &&
    Math.abs(Math.abs(transform.basisZ[2]) - 1) <= 1e-6;

  const vertical: any = {
    status: 'completed',
    hostRevision: 'host-rev-1',
    linkedDocumentId: 'D1',
    linkedRevision: 'child-rev-1',
    placementPath: ['link-uid-1'],
    referenceFrame: 'linked-internal-xyz',
    sourceUnit: 'ft',
    canonicalUnit: 'm',
    geometrySource: 'revit-spatial-solid:finish',
    toleranceM: 1e-6,
    algorithmVersion: VERTICAL_INTERVAL_ALGORITHM_VERSION,
    records: [
      {
        sourceId: 's',
        sourceKind: 'room',
        targetId: 'u',
        targetKind: 'mep-space',
        sourcePhaseId: 'a',
        targetPhaseId: 'b',
        gridIndex: 0,
        status: 'completed',
        parallelToHostZ: parallel,
        line: makeLine(p0, p0[2] - 2, p0[2] + 4),
        sourceSegmentsM: [{ startM: p0[2] - 1, endM: p0[2] + 2, startFt: (p0[2] - 1) / FEET_TO_METRES, endFt: (p0[2] + 2) / FEET_TO_METRES }],
        targetSegmentsM: [{ startM: p0[2] - 0.5, endM: p0[2] + 3 }],
        reportedOverlapM: 2.5,
      },
      {
        sourceId: 's',
        sourceKind: 'room',
        targetId: 'v',
        targetKind: 'mep-space',
        sourcePhaseId: 'a',
        targetPhaseId: 'b',
        gridIndex: 1,
        status: 'completed',
        parallelToHostZ: parallel,
        line: makeLine(p1, p1[2] - 1, refV[2] + 2),
        // Contains hit p1[2] and midpoint (p1[2] + 1.5), excludes reference (p1[2] + 3)
        sourceSegmentsM: [{ startM: p1[2] - 0.5, endM: p1[2] + 2.2 }],
        targetSegmentsM: [{ startM: p1[2] - 0.5, endM: refV[2] + 1.0 }],
        reportedOverlapM: 2.7,
      },
      {
        sourceId: 's',
        sourceKind: 'room',
        targetId: 'u',
        targetKind: 'mep-space',
        sourcePhaseId: 'a',
        targetPhaseId: 'b',
        gridIndex: 2,
        status: 'unavailable',
        reason: 'missing-target-solid',
      },
      {
        sourceId: 's',
        sourceKind: 'room',
        targetId: 'u',
        targetKind: 'mep-space',
        sourcePhaseId: 'a',
        targetPhaseId: 'b',
        gridIndex: 3,
        status: 'not-requested',
      },
    ],
  };

  const link: any = {
    revitUniqueId: 'link-uid-1',
    transform,
    content: { documentId: 'D1', sourceRevision: { versionGuid: 'child-rev-1' } },
    spatialCheck: {
      status: 'observed',
      phaseMap: { a: 'b', b: 'b' },
      probes: {},
      grids,
      vertical,
    },
  };

  const context = { placementPath: ['link-uid-1'], documentId: 'D1', linkedRevision: 'child-rev-1' };
  return {
    host,
    child,
    link,
    vertical,
    p0,
    p1,
    refV,
    read: () => verifySpatialLink(spatialSites(host), child, link, context),
  };
}

it('validates and recomputes v24 vertical segments with mirrored/rotated transform and v23 cross-checks', () => {
  const { read, link, vertical, p1 } = verticalFixture();
  const res = read() as any;
  expect(res.vertical).toMatchObject({
    status: 'completed',
    algorithmVersion: VERTICAL_INTERVAL_ALGORITHM_VERSION,
    requested: 3,
    positiveOverlap: 2,
    confirmedDisjoint: 0,
    touchOnly: 0,
    boundaryIndeterminate: 0,
    unavailable: 1,
    failed: 0,
    skipped: 1,
    parallelToHostZ: 2,
    tiltedToHostZ: 0,
    v23CrossCheck: {
      checkedSamples: 4,
      consistent: 4,
      nearBoundary: 0,
      conflict: 0,
      indeterminate: 0,
    },
  });

  // Near-boundary v23 sample is reported separately from consistent and conflict
  vertical.records[1].sourceSegmentsM = [{ startM: p1[2] - 0.5, endM: p1[2] + 1.5 }]; // midpoint sits right on endpoint
  vertical.records[1].reportedOverlapM = 2.0;
  expect((read() as any).vertical.v23CrossCheck).toMatchObject({ nearBoundary: 1, conflict: 0 });

  // Clear conflict between v23 point-in-room and v24 interval is reported
  vertical.records[1].sourceSegmentsM = [{ startM: p1[2] - 0.5, endM: p1[2] + 0.5 }]; // midpoint at +1.5 is outside, but v23 says inside
  vertical.records[1].reportedOverlapM = 1.0;
  expect((read() as any).vertical.v23CrossCheck).toMatchObject({ conflict: 1 });

  // Default-off not-requested container status is accepted cleanly
  link.spatialCheck.vertical = { status: 'not-requested' };
  expect((read() as any).vertical).toEqual({ status: 'not-requested' });

  // Omitted vertical on v24 is also accepted
  delete link.spatialCheck.vertical;
  expect((read() as any).vertical).toBeUndefined();
});

it('supports tilted link transforms with parallelToHostZ=false and rejects mismatched parallelism', () => {
  const tilted = {
    originM: [1, 2, 3],
    basisX: [1, 0, 0],
    basisY: [0, 0, -1],
    basisZ: [0, 1, 0], // linked Z maps to host Y -> not parallel to host Z
  };
  const { read, vertical } = verticalFixture(tilted);
  expect((read() as any).vertical).toMatchObject({ parallelToHostZ: 0, tiltedToHostZ: 2 });

  vertical.records[0].parallelToHostZ = true;
  expect(read).toThrow(/平行/);
});

it('rejects v24 vertical evidence on v23, unit mismatch, non-collinear lines, tampered overlap and bad paths', () => {
  const { host, link, vertical, read } = verticalFixture();

  // Tampered overlap length
  vertical.records[0].reportedOverlapM = 9.9;
  expect(read).toThrow(/复算不一致/);
  vertical.records[0].reportedOverlapM = 2.5;

  // Feet-to-metres mismatch
  vertical.records[0].sourceSegmentsM[0].startFt += 1;
  expect(read).toThrow(/单位换算/);
  vertical.records[0].sourceSegmentsM[0].startFt -= 1;

  // Non-collinear linkedStartM XY
  vertical.records[0].line.linkedStartM[0] += 0.1;
  expect(read).toThrow(/不共线/);
  vertical.records[0].line.linkedStartM[0] -= 0.1;

  // Round-trip host coordinate mismatch
  vertical.records[0].line.hostEndM[2] += 0.1;
  expect(read).toThrow(/变换/);
  vertical.records[0].line.hostEndM[2] -= 0.1;

  // Segment extending beyond line bounds
  vertical.records[0].sourceSegmentsM[0].endM = vertical.records[0].line.linkedEndM[2] + 0.5;
  vertical.records[0].sourceSegmentsM[0].endFt = vertical.records[0].sourceSegmentsM[0].endM / FEET_TO_METRES;
  expect(read).toThrow(/超出射线范围/);
  vertical.records[0].sourceSegmentsM[0].endM = vertical.records[0].line.linkedEndM[2] - 2;
  vertical.records[0].sourceSegmentsM[0].endFt = vertical.records[0].sourceSegmentsM[0].endM / FEET_TO_METRES;

  // Placement path mismatch
  vertical.placementPath = ['wrong-link'];
  expect(read).toThrow(/放置路径/);
  vertical.placementPath = ['link-uid-1'];

  // Duplicate (sourceId, gridIndex)
  vertical.records.push({ ...vertical.records[3] });
  expect(read).toThrow(/重复/);
  vertical.records.pop();

  // Forbidden on v23
  host.version = 23;
  expect(read).toThrow(/旧版/);
  host.version = 24;

  // Extra fields on not-requested
  link.spatialCheck.vertical = { status: 'not-requested', records: [] };
  expect(read).toThrow(/多余字段/);
});

it('emits de-identified relative vertical records and V26 diagnoses via optional verification sinks', () => {
  const { host, child, link } = verticalFixture();
  const records: import('./linked-spaces.js').VerifiedVerticalCandidateRecord[] = [];
  const diagnoses: import('./spatial-correspondence.js').SpatialCorrespondenceDiagnosis[] = [];
  const res = verifySpatialLink(spatialSites(host), child, link, {
    placementPath: ['link-uid-1'],
    documentId: 'D1',
    linkedRevision: 'child-rev-1',
    onVerticalRecord: r => records.push(r),
    onDiagnosis: d => diagnoses.push(d),
  }) as any;

  expect(res.vertical.positiveOverlap).toBe(2);
  // 2 completed records + 1 unavailable record (not-requested is skipped) => 3 diagnoses, 2 vertical candidate records
  expect(diagnoses).toHaveLength(3);
  expect(diagnoses.filter(d => d.status === 'ready')).toHaveLength(2);
  expect(diagnoses.filter(d => d.status === 'missing-data')).toHaveLength(1);
  expect(records).toHaveLength(2);
  for (const r of records) {
    // Shifted relative intervals start at 0 so absolute Z coordinates never leak
    const minStart = Math.min(...r.sourceIntervals.map(s => s.startM), ...r.targetIntervals.map(s => s.startM));
    expect(minStart).toBe(0);
    expect(r.pairDigest).toMatch(/^[0-9a-f]{16}$/);
    expect(r.hasV23Conflict).toBe(false);
  }
  expect(records[0].overlapM).toBe(2.5);
  expect(records[1].overlapM).toBe(2.7);
});
