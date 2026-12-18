import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VERTICAL_TOLERANCE_M,
  FEET_TO_METRES,
  classifySampleAgainstIntervals,
  convertIntervalsToMetres,
  intersectVerticalIntervals,
  normalizeIntervals,
} from './vertical-intervals.js';

describe('vertical-intervals pure math (V24.2)', () => {
  it('handles empty interval sets cleanly without fabricating overlap', () => {
    const bothEmpty = intersectVerticalIntervals([], []);
    expect(bothEmpty.status).toBe('disjoint');
    expect(bothEmpty.totalOverlapM).toBe(0);
    expect(bothEmpty.intersections).toEqual([]);
    expect(bothEmpty.touchPointsM).toEqual([]);
    expect(bothEmpty.nearBoundary).toBe(false);

    const oneEmpty = intersectVerticalIntervals([[0, 3]], []);
    expect(oneEmpty.status).toBe('disjoint');
    expect(oneEmpty.totalOverlapM).toBe(0);
    expect(oneEmpty.source.totalLengthM).toBe(3);
    expect(oneEmpty.target.totalLengthM).toBe(0);
  });

  it('rejects non-finite endpoints, reversed endpoints, invalid tolerance, and bad units', () => {
    expect(() => normalizeIntervals([[Number.NaN, 1]])).toThrow(/有限/);
    expect(() => normalizeIntervals([[0, Number.POSITIVE_INFINITY]])).toThrow(/有限/);
    expect(() => normalizeIntervals([[3, 1]])).toThrow(/逆序/);
    expect(() => intersectVerticalIntervals([[0, 2]], [[1, 0]])).toThrow(/逆序/);
    expect(() => intersectVerticalIntervals([[0, 2]], [[0, 2]], -1e-6)).toThrow(/容差/);
    expect(() => convertIntervalsToMetres([[0, 1]], 'km' as any)).toThrow(/单位/);
  });

  it('sorts, deduplicates, merges internal overlaps, and preserves real gaps', () => {
    const normalized = normalizeIntervals([
      [5, 7],
      [1, 3],
      [1, 3],
      [2, 4],
      [4, 4.5],
      [8, 9],
    ]);
    expect(normalized.intervals).toEqual([
      { startM: 1, endM: 4.5 },
      { startM: 5, endM: 7 },
      { startM: 8, endM: 9 },
    ]);
    expect(normalized.totalLengthM).toBeCloseTo(6.5, 12);
    expect(normalized.hasNearToleranceGap).toBe(false);
  });

  it('computes multi-segment and nested intersections while preserving gaps', () => {
    const result = intersectVerticalIntervals(
      [[0, 10]],
      [[1, 3], [4, 6], [8, 12]],
    );
    expect(result.status).toBe('overlap');
    expect(result.intersections).toEqual([
      { startM: 1, endM: 3 },
      { startM: 4, endM: 6 },
      { startM: 8, endM: 10 },
    ]);
    expect(result.totalOverlapM).toBeCloseTo(6, 12);
    expect(result.totalOverlapM).toBeLessThanOrEqual(
      Math.min(result.source.totalLengthM, result.target.totalLengthM) + result.toleranceM,
    );
    expect(result.nearBoundary).toBe(false);
  });

  it('detects exact endpoint contact (touch) without positive overlap', () => {
    const result = intersectVerticalIntervals([[0, 3]], [[3, 6]]);
    expect(result.status).toBe('touch');
    expect(result.intersections).toEqual([]);
    expect(result.totalOverlapM).toBe(0);
    expect(result.touchPointsM).toEqual([3]);
    expect(result.nearBoundary).toBe(true);
  });

  it('handles negative elevations accurately', () => {
    const result = intersectVerticalIntervals(
      [[-12.5, -6.2], [-4.0, -1.0]],
      [[-8.0, -2.5]],
    );
    expect(result.status).toBe('overlap');
    expect(result.intersections).toEqual([
      { startM: -8.0, endM: -6.2 },
      { startM: -4.0, endM: -2.5 },
    ]);
    expect(result.totalOverlapM).toBeCloseTo(3.3, 12);
  });

  it('flags sub-tolerance gaps and sub-tolerance overlaps as indeterminate without merging real gaps', () => {
    // Sub-tolerance gap between source and target (5e-7 m <= 1e-6 m)
    const tinyGap = intersectVerticalIntervals([[0, 3]], [[3 + 5e-7, 6]], DEFAULT_VERTICAL_TOLERANCE_M);
    expect(tinyGap.status).toBe('indeterminate');
    expect(tinyGap.totalOverlapM).toBe(0);
    expect(tinyGap.nearBoundary).toBe(true);

    // Sub-tolerance positive overlap (4e-7 m <= 1e-6 m)
    const tinyOverlap = intersectVerticalIntervals([[0, 3 + 4e-7]], [[3, 6]], DEFAULT_VERTICAL_TOLERANCE_M);
    expect(tinyOverlap.status).toBe('indeterminate');
    expect(tinyOverlap.totalOverlapM).toBeCloseTo(4e-7, 12);
    expect(tinyOverlap.nearBoundary).toBe(true);

    // Sub-tolerance internal gap within one object is preserved (not merged) and flagged
    const internalGap = normalizeIntervals([[0, 2], [2 + 5e-7, 4]], DEFAULT_VERTICAL_TOLERANCE_M);
    expect(internalGap.intervals).toHaveLength(2);
    expect(internalGap.hasNearToleranceGap).toBe(true);
  });

  it('supports unit conversion (ft, mm, m) and matches canonical metre intersection', () => {
    const srcFt = convertIntervalsToMetres([[0, 10]], 'ft');
    const tgtMm = convertIntervalsToMetres([[1524, 4572]], 'mm'); // 5 ft to 15 ft
    const result = intersectVerticalIntervals(srcFt, tgtMm);
    expect(result.status).toBe('overlap');
    expect(result.totalOverlapM).toBeCloseTo(5 * FEET_TO_METRES, 12);
  });

  it('is symmetric when swapping source and target', () => {
    const a: [number, number][] = [[-5, -1], [0, 2.5], [4, 4], [6, 9]];
    const b: [number, number][] = [[-3, 1], [2.5, 4], [7, 11]];
    const ab = intersectVerticalIntervals(a, b);
    const ba = intersectVerticalIntervals(b, a);
    expect(ab.status).toBe(ba.status);
    expect(ab.intersections).toEqual(ba.intersections);
    expect(ab.totalOverlapM).toBeCloseTo(ba.totalOverlapM, 12);
    expect(ab.touchPointsM).toEqual(ba.touchPointsM);
    expect(ab.nearBoundary).toBe(ba.nearBoundary);
  });

  it('is invariant under uniform vertical translation', () => {
    const a: [number, number][] = [[0.2, 3.4], [5.0, 8.2]];
    const b: [number, number][] = [[1.5, 6.0]];
    const shifts = [-100.25, -3.4798, 42.75];
    const base = intersectVerticalIntervals(a, b);
    for (const dz of shifts) {
      const shifted = intersectVerticalIntervals(
        a.map(([s, e]) => [s + dz, e + dz] as const),
        b.map(([s, e]) => [s + dz, e + dz] as const),
      );
      expect(shifted.status).toBe(base.status);
      expect(shifted.totalOverlapM).toBeCloseTo(base.totalOverlapM, 10);
      expect(shifted.nearBoundary).toBe(base.nearBoundary);
      expect(shifted.intersections).toHaveLength(base.intersections.length);
      for (let i = 0; i < base.intersections.length; i++) {
        expect(shifted.intersections[i].startM - dz).toBeCloseTo(base.intersections[i].startM, 10);
        expect(shifted.intersections[i].endM - dz).toBeCloseTo(base.intersections[i].endM, 10);
      }
    }
  });

  it('classifies scalar sample heights as inside, outside, or near-boundary', () => {
    const set = normalizeIntervals([[1, 4], [6, 8]]);
    expect(classifySampleAgainstIntervals(2.5, set)).toBe('inside');
    expect(classifySampleAgainstIntervals(5.0, set)).toBe('outside');
    expect(classifySampleAgainstIntervals(1 + 5e-7, set)).toBe('near-boundary');
    expect(classifySampleAgainstIntervals(4 - 1e-6, set)).toBe('near-boundary');
    expect(classifySampleAgainstIntervals(6 - 5e-7, set)).toBe('near-boundary');
  });
});
