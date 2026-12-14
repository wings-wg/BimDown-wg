import { geoJsonToJsts, type JstsGeometry } from '../geo/geojson-to-jsts.js';
import { lengthUnitToMetres, toMetres } from './deduction-core.js';
import type {
  Polygon2D,
  QtoDeductionDetail,
  QtoDeductionPolicy,
  QtoElementRecord,
  QtoLengthUnit,
  QtoOpeningRecord,
} from './types.js';

const OVERLAP_AREA_EPS = 1e-7;
const THRESHOLD_EPS = 1e-9;

function closeRing(ring: readonly [number, number][]): [number, number][] {
  if (ring.length < 3) return [...ring];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return [...ring];
  return [...ring, [first[0], first[1]]];
}

export function polygon2DToJsts(poly: Polygon2D, projectUnit: QtoLengthUnit): JstsGeometry | null {
  const scale = lengthUnitToMetres(poly.unit ?? projectUnit);
  const scaleRing = (ring: readonly [number, number][]) =>
    closeRing(ring).map(([x, y]) => [x * scale, y * scale] as [number, number]);
  if (poly.outer.length < 3) return null;
  const coordinates = [scaleRing(poly.outer), ...(poly.holes ?? []).map(scaleRing)];
  return geoJsonToJsts({ type: 'Polygon', coordinates });
}

export interface SlabOpeningAnalysis {
  slabGrossAreaM2?: number;
  netDeductedAreaM2: number;
  overlapAdjustmentAreaM2: number;
  details: QtoDeductionDetail[];
  overlappingPairs: [string, string][];
  invalidGeometryReasons: string[];
}

export function shaftIntersectsSlabElevation(
  slab: QtoElementRecord,
  shaft: QtoOpeningRecord,
  projectUnit: QtoLengthUnit,
): boolean {
  if (shaft.kind !== 'shaft') return false;
  const slabElev = toMetres(slab.levelElevation, projectUnit);
  const shaftBot = toMetres(shaft.bottomElevation, projectUnit);
  const shaftTop = toMetres(shaft.topElevation, projectUnit);
  if (slabElev === undefined || shaftBot === undefined || shaftTop === undefined) {
    // Fallback: match same scope when elevations are unavailable on both
    return shaft.scope === slab.scope;
  }
  return slabElev >= shaftBot - 1e-4 && slabElev <= shaftTop + 1e-4;
}

export function analyzeSlabOpenings(
  slab: QtoElementRecord,
  candidateOpenings: readonly QtoOpeningRecord[],
  policy: QtoDeductionPolicy | undefined,
  projectUnit: QtoLengthUnit,
): SlabOpeningAnalysis {
  if (!slab.polygon) {
    return {
      netDeductedAreaM2: 0,
      overlapAdjustmentAreaM2: 0,
      details: [],
      overlappingPairs: [],
      invalidGeometryReasons: ['Slab missing 2D polygon'],
    };
  }
  const slabGeom = polygon2DToJsts(slab.polygon, projectUnit);
  if (!slabGeom || !slabGeom.isValid() || slabGeom.isEmpty()) {
    return {
      netDeductedAreaM2: 0,
      overlapAdjustmentAreaM2: 0,
      details: [],
      overlappingPairs: [],
      invalidGeometryReasons: ['Slab 2D polygon is invalid or empty'],
    };
  }

  const slabGrossAreaM2 = slabGeom.getArea();
  if (!policy || !policy.deductTables.length) {
    return {
      slabGrossAreaM2,
      netDeductedAreaM2: 0,
      overlapAdjustmentAreaM2: 0,
      details: [],
      overlappingPairs: [],
      invalidGeometryReasons: [],
    };
  }

  const details: QtoDeductionDetail[] = [];
  const appliedClipped: { ref: string; geom: JstsGeometry; area: number }[] = [];
  const overlappingPairs: [string, string][] = [];
  const invalidGeometryReasons: string[] = [];

  for (const opening of candidateOpenings) {
    if (!policy.deductTables.includes(opening.table)) continue;
    const isHosted = opening.kind === 'slab-opening' && opening.hostRef === slab.ref;
    const isShaft = Boolean(policy.includeShafts) && shaftIntersectsSlabElevation(slab, opening, projectUnit);
    if (!isHosted && !isShaft) continue;

    if (!opening.polygon) {
      invalidGeometryReasons.push(`Opening ${opening.ref} missing 2D polygon`);
      continue;
    }
    const opGeom = polygon2DToJsts(opening.polygon, projectUnit);
    if (!opGeom || !opGeom.isValid() || opGeom.isEmpty()) {
      invalidGeometryReasons.push(`Opening ${opening.ref} has invalid or empty 2D polygon`);
      continue;
    }

    const clipped = slabGeom.intersection(opGeom);
    const clippedArea = clipped.isEmpty() ? 0 : clipped.getArea();
    if (isShaft && clippedArea <= OVERLAP_AREA_EPS) {
      // Shaft does not intersect this slab in plan; ignore cleanly
      continue;
    }

    const rawAreaM2 = opGeom.getArea();
    const applied = rawAreaM2 > policy.minSingleOpeningAreaM2 + THRESHOLD_EPS && clippedArea > OVERLAP_AREA_EPS;
    details.push({
      openingRef: opening.ref,
      rawAreaM2,
      applied,
      reason: applied
        ? `Slab opening area ${rawAreaM2.toFixed(4)} m2 > threshold ${policy.minSingleOpeningAreaM2} m2 (clipped: ${clippedArea.toFixed(4)} m2)`
        : `Slab opening area ${rawAreaM2.toFixed(4)} m2 <= threshold ${policy.minSingleOpeningAreaM2} m2 (not deducted)`,
      deductedValue: applied ? clippedArea : 0,
    });

    if (applied) {
      appliedClipped.push({ ref: opening.ref, geom: clipped, area: clippedArea });
    }
  }

  for (let i = 0; i < appliedClipped.length; i++) {
    for (let j = i + 1; j < appliedClipped.length; j++) {
      const inter = appliedClipped[i].geom.intersection(appliedClipped[j].geom);
      if (!inter.isEmpty() && inter.getArea() > OVERLAP_AREA_EPS) {
        overlappingPairs.push([appliedClipped[i].ref, appliedClipped[j].ref]);
      }
    }
  }

  let unionArea = 0;
  if (appliedClipped.length === 1) {
    unionArea = appliedClipped[0].area;
  } else if (appliedClipped.length > 1) {
    let acc = appliedClipped[0].geom;
    for (let i = 1; i < appliedClipped.length; i++) {
      acc = acc.union(appliedClipped[i].geom);
    }
    unionArea = acc.getArea();
  }

  const sumApplied = appliedClipped.reduce((s, item) => s + item.area, 0);
  const overlapAdjustmentAreaM2 = Math.max(0, sumApplied - unionArea);

  return {
    slabGrossAreaM2,
    netDeductedAreaM2: unionArea,
    overlapAdjustmentAreaM2,
    details,
    overlappingPairs,
    invalidGeometryReasons,
  };
}
