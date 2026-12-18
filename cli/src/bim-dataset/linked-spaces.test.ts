import { expect, it } from 'vitest';
import { spatialSites, verifySpatialLink } from './linked-spaces.js';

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
