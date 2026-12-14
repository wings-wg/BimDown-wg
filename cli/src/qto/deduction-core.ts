import type {
  QtoDeductionDetail,
  QtoDeductionPolicy,
  QtoElementRecord,
  QtoLengthUnit,
  QtoOpeningRecord,
  SourcedNumber,
} from './types.js';

export const GEOM_TOLERANCE_M = 1e-4;
const OVERLAP_AREA_EPS = 1e-7;
const THRESHOLD_EPS = 1e-9;

export function lengthUnitToMetres(unit: QtoLengthUnit): number {
  switch (unit) {
    case 'm':
      return 1;
    case 'mm':
      return 0.001;
    case 'ft':
      return 0.3048;
    case 'in':
      return 0.0254;
  }
}

export function toMetres(measure: SourcedNumber | undefined, fallbackUnit: QtoLengthUnit): number | undefined {
  if (!measure) return undefined;
  if (!Number.isFinite(measure.value)) return undefined;
  const unit =
    measure.unit === 'm' || measure.unit === 'mm' || measure.unit === 'ft' || measure.unit === 'in'
      ? measure.unit
      : fallbackUnit;
  return measure.value * lengthUnitToMetres(unit);
}

export interface Rect2D {
  ref: string;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface WallOpeningAnalysis {
  details: QtoDeductionDetail[];
  /** Net deducted area in m² after threshold filtering and overlap merging. */
  netDeductedAreaM2: number;
  /** Area removed from sum(applied) due to overlapping openings (0 when disjoint). */
  overlapAdjustmentAreaM2: number;
  /** Overlapping pairs detected among applied openings. */
  overlappingPairs: [string, string][];
  /** Openings whose geometry extends outside the host wall bounds. */
  outOfBoundsOpenings: { ref: string; reason: string }[];
  /** Openings missing required width/height or with invalid shape dimensions. */
  invalidOpenings: { ref: string; reason: string }[];
}

export function computeWallOpeningRawAreaM2(
  widthM: number,
  heightM: number,
  shape: 'rect' | 'round' | 'arch' = 'rect',
): { areaM2?: number; error?: string } {
  if (!Number.isFinite(widthM) || !Number.isFinite(heightM) || widthM <= 0 || heightM <= 0) {
    return { error: 'Opening width and height must be positive finite numbers' };
  }
  switch (shape) {
    case 'rect':
      return { areaM2: widthM * heightM };
    case 'round':
      return { areaM2: Math.PI * (widthM / 2) * (heightM / 2) };
    case 'arch': {
      const radius = widthM / 2;
      if (heightM < radius - GEOM_TOLERANCE_M) {
        return { error: 'Arch opening height cannot be smaller than half its width' };
      }
      const rectHeight = Math.max(0, heightM - radius);
      return { areaM2: widthM * rectHeight + 0.5 * Math.PI * radius * radius };
    }
  }
}

/** Exact union area of axis-aligned 2D rectangles via coordinate compression. */
export function unionAreaRects2D(rects: readonly Rect2D[]): number {
  if (rects.length === 0) return 0;
  if (rects.length === 1) {
    const r = rects[0];
    return Math.max(0, r.x1 - r.x0) * Math.max(0, r.z1 - r.z0);
  }
  const xs = [...new Set(rects.flatMap(r => [r.x0, r.x1]))].sort((a, b) => a - b);
  let totalArea = 0;
  for (let i = 0; i < xs.length - 1; i++) {
    const xLeft = xs[i];
    const xRight = xs[i + 1];
    const dx = xRight - xLeft;
    if (dx <= 0) continue;
    const zIntervals: [number, number][] = [];
    for (const r of rects) {
      if (r.x0 <= xLeft + 1e-12 && r.x1 >= xRight - 1e-12 && r.z1 > r.z0) {
        zIntervals.push([r.z0, r.z1]);
      }
    }
    if (!zIntervals.length) continue;
    zIntervals.sort((a, b) => a[0] - b[0]);
    let coveredZ = 0;
    let [curStart, curEnd] = zIntervals[0];
    for (let j = 1; j < zIntervals.length; j++) {
      const [s, e] = zIntervals[j];
      if (s <= curEnd) {
        curEnd = Math.max(curEnd, e);
      } else {
        coveredZ += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    coveredZ += curEnd - curStart;
    totalArea += dx * coveredZ;
  }
  return totalArea;
}

function rectIntersectionArea(a: Rect2D, b: Rect2D): number {
  const dx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const dz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
  return dx > 0 && dz > 0 ? dx * dz : 0;
}

export function analyzeWallOpenings(
  wall: QtoElementRecord,
  hostedOpenings: readonly QtoOpeningRecord[],
  policy: QtoDeductionPolicy,
  projectUnit: QtoLengthUnit,
): WallOpeningAnalysis {
  const wallLengthM = toMetres(wall.length, projectUnit);
  const wallHeightM = toMetres(wall.height, projectUnit);

  const details: QtoDeductionDetail[] = [];
  const appliedRects: Rect2D[] = [];
  const appliedNoPosAreas: number[] = [];
  const overlappingPairs: [string, string][] = [];
  const outOfBoundsOpenings: { ref: string; reason: string }[] = [];
  const invalidOpenings: { ref: string; reason: string }[] = [];

  for (const opening of hostedOpenings) {
    if (!policy.deductTables.includes(opening.table)) continue;
    const widthM = toMetres(opening.width, projectUnit);
    const heightM = toMetres(opening.height, projectUnit);
    if (widthM === undefined || heightM === undefined) {
      invalidOpenings.push({ ref: opening.ref, reason: 'Opening missing width or height' });
      continue;
    }
    const shape = opening.shape ?? 'rect';
    const raw = computeWallOpeningRawAreaM2(widthM, heightM, shape);
    if (raw.error || raw.areaM2 === undefined) {
      invalidOpenings.push({ ref: opening.ref, reason: raw.error ?? 'Invalid opening dimensions' });
      continue;
    }

    const posM = toMetres(opening.position, projectUnit);
    const baseOffsetM = toMetres(opening.baseOffset, projectUnit) ?? 0;

    if (wallLengthM !== undefined && wallHeightM !== undefined) {
      if (widthM > wallLengthM + GEOM_TOLERANCE_M || heightM > wallHeightM + GEOM_TOLERANCE_M) {
        outOfBoundsOpenings.push({
          ref: opening.ref,
          reason: `Opening (${widthM.toFixed(3)}m x ${heightM.toFixed(3)}m) exceeds host wall (${wallLengthM.toFixed(3)}m x ${wallHeightM.toFixed(3)}m)`,
        });
        continue;
      }
      if (posM !== undefined) {
        const x0 = posM - widthM / 2;
        const x1 = posM + widthM / 2;
        const z0 = baseOffsetM;
        const z1 = baseOffsetM + heightM;
        if (
          x0 < -GEOM_TOLERANCE_M ||
          x1 > wallLengthM + GEOM_TOLERANCE_M ||
          z0 < -GEOM_TOLERANCE_M ||
          z1 > wallHeightM + GEOM_TOLERANCE_M
        ) {
          outOfBoundsOpenings.push({
            ref: opening.ref,
            reason: `Opening bounds [${x0.toFixed(3)}, ${x1.toFixed(3)}] x [${z0.toFixed(3)}, ${z1.toFixed(3)}] exceed host wall [0, ${wallLengthM.toFixed(3)}] x [0, ${wallHeightM.toFixed(3)}]`,
          });
          continue;
        }
      }
    }

    const applied = raw.areaM2 > policy.minSingleOpeningAreaM2 + THRESHOLD_EPS;
    details.push({
      openingRef: opening.ref,
      rawAreaM2: raw.areaM2,
      applied,
      reason: applied
        ? `Opening area ${raw.areaM2.toFixed(4)} m2 > threshold ${policy.minSingleOpeningAreaM2} m2`
        : `Opening area ${raw.areaM2.toFixed(4)} m2 <= threshold ${policy.minSingleOpeningAreaM2} m2 (not deducted)`,
      deductedValue: applied ? raw.areaM2 : 0,
    });

    if (applied) {
      if (posM !== undefined && shape === 'rect') {
        appliedRects.push({
          ref: opening.ref,
          x0: posM - widthM / 2,
          x1: posM + widthM / 2,
          z0: baseOffsetM,
          z1: baseOffsetM + heightM,
        });
      } else {
        appliedNoPosAreas.push(raw.areaM2);
      }
    }
  }

  for (let i = 0; i < appliedRects.length; i++) {
    for (let j = i + 1; j < appliedRects.length; j++) {
      if (rectIntersectionArea(appliedRects[i], appliedRects[j]) > OVERLAP_AREA_EPS) {
        overlappingPairs.push([appliedRects[i].ref, appliedRects[j].ref]);
      }
    }
  }

  const rawRectSum = appliedRects.reduce((acc, r) => acc + (r.x1 - r.x0) * (r.z1 - r.z0), 0);
  const unionRectArea = unionAreaRects2D(appliedRects);
  const overlapAdjustmentAreaM2 = Math.max(0, rawRectSum - unionRectArea);
  const noPosSum = appliedNoPosAreas.reduce((acc, a) => acc + a, 0);
  const netDeductedAreaM2 = unionRectArea + noPosSum;

  return {
    details,
    netDeductedAreaM2,
    overlapAdjustmentAreaM2,
    overlappingPairs,
    outOfBoundsOpenings,
    invalidOpenings,
  };
}
