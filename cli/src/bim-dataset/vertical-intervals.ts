export const DEFAULT_VERTICAL_TOLERANCE_M = 1e-6;
export const FEET_TO_METRES = 0.3048;
export const VERTICAL_INTERVAL_ALGORITHM_VERSION = 'vertical-line-interval@1';

export type IntervalUnit = 'm' | 'mm' | 'ft';

export type RawIntervalInput =
  | readonly [number, number]
  | { readonly startM: number; readonly endM: number }
  | { readonly start: number; readonly end: number };

export type MetricInterval = {
  startM: number;
  endM: number;
};

export type NormalizedIntervalSet = {
  intervals: MetricInterval[];
  totalLengthM: number;
  hasDegenerateInput: boolean;
  /** True when two distinct input intervals are separated by a strictly positive gap <= toleranceM (not merged). */
  hasNearToleranceGap: boolean;
};

export type IntervalIntersectionStatus =
  | 'overlap'
  | 'disjoint'
  | 'touch'
  | 'indeterminate';

export type IntervalIntersectionResult = {
  status: IntervalIntersectionStatus;
  toleranceM: number;
  source: NormalizedIntervalSet;
  target: NormalizedIntervalSet;
  /** Strictly positive-length intersection segments (endM > startM). */
  intersections: MetricInterval[];
  /** Sum of intersection segment lengths in metres. */
  totalOverlapM: number;
  /** Exact endpoint contact heights (lo === hi) between source and target. */
  touchPointsM: number[];
  /** True when any overlap, gap, or internal gap falls within toleranceM, or an endpoint contact occurs. */
  nearBoundary: boolean;
};

export type SampleIntervalClassification = 'inside' | 'outside' | 'near-boundary';

const UNIT_FACTORS: Record<IntervalUnit, number> = {
  m: 1,
  mm: 0.001,
  ft: FEET_TO_METRES,
};

function validateTolerance(toleranceM: number): number {
  if (typeof toleranceM !== 'number' || !Number.isFinite(toleranceM) || toleranceM < 0) {
    throw new Error('区间容差必须为非负有限数值');
  }
  return toleranceM;
}

function extractEndpoints(item: RawIntervalInput): [number, number] {
  let start: unknown;
  let end: unknown;
  if (Array.isArray(item)) {
    if (item.length !== 2) throw new Error('区间端点数组长度必须为 2');
    [start, end] = item;
  } else if (item && typeof item === 'object') {
    if ('startM' in item && 'endM' in item) {
      start = item.startM;
      end = item.endM;
    } else if ('start' in item && 'end' in item) {
      start = item.start;
      end = item.end;
    } else {
      throw new Error('区间对象缺少有效的起止端点');
    }
  } else {
    throw new Error('区间输入格式无效');
  }
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
    throw new Error('区间端点必须为有限数值');
  }
  if (start > end) {
    throw new Error(`区间端点逆序: [${start}, ${end}]`);
  }
  return [start, end];
}

/**
 * Converts coaxial intervals from metres, millimetres, or feet to canonical metres.
 * Rejects non-finite values and reversed endpoints (start > end).
 */
export function convertIntervalsToMetres(
  raw: readonly RawIntervalInput[],
  unit: IntervalUnit,
): MetricInterval[] {
  if (!Array.isArray(raw)) throw new Error('区间集合必须为数组');
  if (!Object.hasOwn(UNIT_FACTORS, unit)) throw new Error(`不支持的区间单位: ${String(unit)}`);
  const factor = UNIT_FACTORS[unit];
  return raw.map(item => {
    const [start, end] = extractEndpoints(item);
    const startM = start * factor;
    const endM = end * factor;
    if (!Number.isFinite(startM) || !Number.isFinite(endM)) {
      throw new Error('单位换算后的区间端点溢出');
    }
    return { startM, endM };
  });
}

/**
 * Validates, sorts, deduplicates, and merges overlapping/exact-touching intervals within one object.
 * Strictly positive gaps are always preserved (never silently closed), while gaps <= toleranceM are flagged.
 */
export function normalizeIntervals(
  raw: readonly RawIntervalInput[],
  toleranceM = DEFAULT_VERTICAL_TOLERANCE_M,
): NormalizedIntervalSet {
  const tol = validateTolerance(toleranceM);
  if (!Array.isArray(raw)) throw new Error('区间集合必须为数组');

  const parsed: MetricInterval[] = raw.map(item => {
    const [startM, endM] = extractEndpoints(item);
    return { startM, endM };
  });

  let hasDegenerateInput = false;
  for (const seg of parsed) {
    if (seg.startM === seg.endM) hasDegenerateInput = true;
  }

  if (parsed.length === 0) {
    return { intervals: [], totalLengthM: 0, hasDegenerateInput: false, hasNearToleranceGap: false };
  }

  parsed.sort((a, b) => (a.startM !== b.startM ? a.startM - b.startM : a.endM - b.endM));

  const merged: MetricInterval[] = [];
  let hasNearToleranceGap = false;

  for (const seg of parsed) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ startM: seg.startM, endM: seg.endM });
      continue;
    }
    // Deduplicate identical intervals or merge overlapping / exact-touching intervals.
    if (seg.startM <= prev.endM) {
      if (seg.endM > prev.endM) prev.endM = seg.endM;
      continue;
    }
    // Strictly positive gap: always preserve real gap; flag if within tolerance.
    const gap = seg.startM - prev.endM;
    if (gap <= tol) hasNearToleranceGap = true;
    merged.push({ startM: seg.startM, endM: seg.endM });
  }

  let totalLengthM = 0;
  for (const seg of merged) {
    totalLengthM += seg.endM - seg.startM;
  }

  return {
    intervals: merged,
    totalLengthM,
    hasDegenerateInput,
    hasNearToleranceGap,
  };
}

/**
 * Computes the coaxial intersection of two metre-unit interval sets.
 * Symmetric in (source, target) and invariant under uniform translation.
 */
export function intersectVerticalIntervals(
  sourceRaw: readonly RawIntervalInput[],
  targetRaw: readonly RawIntervalInput[],
  toleranceM = DEFAULT_VERTICAL_TOLERANCE_M,
): IntervalIntersectionResult {
  const tol = validateTolerance(toleranceM);
  const source = normalizeIntervals(sourceRaw, tol);
  const target = normalizeIntervals(targetRaw, tol);

  const intersections: MetricInterval[] = [];
  const touchSet = new Set<number>();
  let totalOverlapM = 0;
  let hasTinyOverlap = false;
  let hasTinyGap = false;

  const aList = source.intervals;
  const bList = target.intervals;

  // Sweep all pairs; interval counts along a single vertical line are small,
  // and checking adjacent pairs ensures near-tolerance gaps are never missed.
  let i = 0;
  let j = 0;
  while (i < aList.length && j < bList.length) {
    const a = aList[i];
    const b = bList[j];
    const lo = Math.max(a.startM, b.startM);
    const hi = Math.min(a.endM, b.endM);

    if (hi > lo) {
      const length = hi - lo;
      intersections.push({ startM: lo, endM: hi });
      totalOverlapM += length;
      if (length <= tol) hasTinyOverlap = true;
    } else if (hi === lo) {
      touchSet.add(lo);
    } else {
      const gap = lo - hi;
      if (gap <= tol) hasTinyGap = true;
    }

    if (a.endM < b.endM) {
      i++;
    } else if (b.endM < a.endM) {
      j++;
    } else {
      // Equal endM: check if next interval on either side touches or has a tiny gap with the current one.
      if (i + 1 < aList.length) {
        const gapNextA = aList[i + 1].startM - b.endM;
        if (gapNextA === 0) touchSet.add(b.endM);
        else if (gapNextA > 0 && gapNextA <= tol) hasTinyGap = true;
      }
      if (j + 1 < bList.length) {
        const gapNextB = bList[j + 1].startM - a.endM;
        if (gapNextB === 0) touchSet.add(a.endM);
        else if (gapNextB > 0 && gapNextB <= tol) hasTinyGap = true;
      }
      i++;
      j++;
    }
  }

  const touchPointsM = [...touchSet].sort((x, y) => x - y);
  const internalNearGap = source.hasNearToleranceGap || target.hasNearToleranceGap;
  const nearBoundary = hasTinyOverlap || hasTinyGap || touchPointsM.length > 0 || internalNearGap;

  let status: IntervalIntersectionStatus;
  if (totalOverlapM > tol) {
    status = 'overlap';
  } else if (totalOverlapM > 0) {
    // Positive overlap exists, but total length is within tolerance -> boundary indeterminate.
    status = 'indeterminate';
  } else if (hasTinyGap) {
    // No overlap, but a strictly positive gap <= tolerance separates source and target.
    status = 'indeterminate';
  } else if (touchPointsM.length > 0) {
    status = 'touch';
  } else {
    status = 'disjoint';
  }

  return {
    status,
    toleranceM: tol,
    source,
    target,
    intersections,
    totalOverlapM,
    touchPointsM,
    nearBoundary,
  };
}

/**
 * Classifies a scalar Z sample height against a normalized interval set using toleranceM.
 */
export function classifySampleAgainstIntervals(
  zM: number,
  set: NormalizedIntervalSet,
  toleranceM = DEFAULT_VERTICAL_TOLERANCE_M,
): SampleIntervalClassification {
  const tol = validateTolerance(toleranceM);
  if (typeof zM !== 'number' || !Number.isFinite(zM)) {
    throw new Error('采样高程必须为有限数值');
  }
  for (const seg of set.intervals) {
    if (zM > seg.startM + tol && zM < seg.endM - tol) {
      return 'inside';
    }
    if (zM >= seg.startM - tol && zM <= seg.endM + tol) {
      return 'near-boundary';
    }
  }
  return 'outside';
}
