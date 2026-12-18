import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { executeSpaceOverlap, type SpaceOverlapCase } from './overlap.js';

const fixture = new URL('../../../research/benchmarks/overlap-input.json', import.meta.url);
const plan = JSON.parse(readFileSync(fixture, 'utf8')).cases[0] as SpaceOverlapCase;

describe('projected cross-level overlap', () => {
  it('preserves holes and scoped IDs and compares at the threshold', () => {
    const record = executeSpaceOverlap(plan);
    expect(record.status).toBe('fail');
    if (!('evidence' in record)) throw new Error('Expected overlap evidence');
    expect(record.evidence.area).toBe(6.5);
    expect(record.evidence.intersection.coordinates[0]).toHaveLength(2);
    expect(record.evidence.footprints.map(item => item.object.scope)).toEqual(['lv-1', 'lv-2']);
    expect(executeSpaceOverlap({ ...plan, rule: { ...plan.rule, threshold: 6.5 } }).status).toBe('pass');
  });

  it('normalizes units and returns zero area at an edge contact', () => {
    const millimetres = structuredClone(plan);
    millimetres.unit = 'mm';
    for (const footprint of millimetres.footprints!) {
      footprint.rings = footprint.rings.map(ring => ring.map(([x, y]) => [x * 1000, y * 1000]));
    }
    const mmResult = executeSpaceOverlap(millimetres);
    expect('evidence' in mmResult ? mmResult.evidence.area : undefined).toBe(6.5);
    const touching = structuredClone(plan);
    touching.footprints![1].rings = [[[4,0],[5,0],[5,4],[4,4],[4,0]]];
    const touchResult = executeSpaceOverlap(touching);
    expect('evidence' in touchResult ? touchResult.evidence.intersection.coordinates : undefined).toEqual([]);
    expect('evidence' in touchResult ? touchResult.evidence.area : undefined).toBe(0);
  });

  it('retains disconnected intersection polygons', () => {
    const split = structuredClone(plan);
    split.footprints![0].rings = [[[0,0],[4,0],[4,4],[3,4],[3,1],[1,1],[1,4],[0,4],[0,0]]];
    split.footprints![1].rings = [[[0,2],[4,2],[4,3],[0,3],[0,2]]];
    const record = executeSpaceOverlap(split);
    if (!('evidence' in record)) throw new Error('Expected overlap evidence');
    expect(record.evidence.intersection.coordinates).toHaveLength(2);
    expect(record.evidence.area).toBe(2);
  });

  it('requires review and rejects same-level and invalid geometry', () => {
    const missing = executeSpaceOverlap({ ...plan, footprints: undefined });
    expect('diagnostic' in missing ? missing.diagnostic.status : undefined).toBe('missing-data');
    const unreviewed = executeSpaceOverlap({ ...plan, rule: { ...plan.rule, reviewed: false } });
    expect('diagnostic' in unreviewed ? unreviewed.diagnostic.status : undefined)
      .toBe('clarification-required');
    const sameLevel = structuredClone(plan);
    sameLevel.footprints![1].object.scope = 'lv-1';
    const sameResult = executeSpaceOverlap(sameLevel);
    expect('diagnostic' in sameResult ? sameResult.diagnostic.status : undefined).toBe('clarification-required');
    const invalid = structuredClone(plan);
    invalid.footprints![0].rings = [[[0,0],[4,3],[0,4],[3,0],[0,0]]];
    const invalidResult = executeSpaceOverlap(invalid);
    expect('diagnostic' in invalidResult ? invalidResult.diagnostic.status : undefined).toBe('geometry-error');
    const unsupported = executeSpaceOverlap({ ...plan, rule: { ...plan.rule, concept: 'space.volume' } });
    expect('diagnostic' in unsupported ? unsupported.diagnostic.status : undefined)
      .toBe('unsupported');
  });
});
