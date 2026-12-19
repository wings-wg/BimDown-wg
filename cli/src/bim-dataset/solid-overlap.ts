export const SOLID_VOLUME_ALGORITHM_VERSION = 'solid-volume-overlap@1' as const;
export const DEFAULT_VOLUME_TOLERANCE_M3 = 1e-6;
export const CUBIC_FEET_TO_CUBIC_METRES = 0.028316846592;

export type Vec3 = readonly [number, number, number];

export type Aabb3D = {
  readonly min: Vec3;
  readonly max: Vec3;
};

export type RigidTransform3D = {
  readonly originM: Vec3;
  readonly basisX: Vec3;
  readonly basisY: Vec3;
  readonly basisZ: Vec3;
};

export type SpatialBboxEntry = {
  readonly id: string;
  readonly kind: 'room' | 'mep-space';
  readonly phaseId: string;
  readonly bboxM: Aabb3D | null;
};

export type SolidCandidateSource = 'grid-and-bbox' | 'bbox-only' | 'grid-only';

export type ScreenedSpatialCandidate = {
  sourceId: string;
  sourceKind: 'room' | 'mep-space';
  sourcePhaseId: string;
  targetId: string;
  targetKind: 'room' | 'mep-space';
  targetPhaseId: string;
  candidateSource: SolidCandidateSource;
};

export type BboxScreeningResult = {
  candidates: ScreenedSpatialCandidate[];
  gridMissedPairs: ScreenedSpatialCandidate[];
  gridOnlyPairs: ScreenedSpatialCandidate[];
  noBoundingBoxHost: string[];
  noBoundingBoxLinked: string[];
  incomparableHost: string[];
};

export type SolidOverlapRelationClass =
  | 'positive-overlap'
  | 'touch-only'
  | 'disjoint'
  | 'sub-tolerance-indeterminate';

export type VolumeOverlapInput = {
  sourceVolumeM3: number;
  targetVolumeM3: number;
  overlapVolumeM3: number;
  sourceVolumeFt3?: number;
  targetVolumeFt3?: number;
  overlapVolumeFt3?: number;
  sourceRatio?: number | null;
  targetRatio?: number | null;
  relationClass: SolidOverlapRelationClass;
  toleranceM3?: number;
};

export type VerifiedVolumeOverlap = {
  sourceVolumeM3: number;
  targetVolumeM3: number;
  overlapVolumeM3: number;
  sourceRatio: number | null;
  targetRatio: number | null;
  relationClass: SolidOverlapRelationClass;
  nativeReviewStatus: 'pending-independent-geometry-check';
};

export type MultiTargetUnionCheckResult = {
  sourceVolumeM3: number;
  maxSingleOverlapM3: number;
  sumOfOverlapsM3: number;
  unionCoverageM3: number;
  unionRatio: number | null;
  /** True when summing individual overlaps would exceed source volume (proving targets overlap each other). */
  sumExceedsSource: boolean;
};

export type CrossLayerConsistency =
  | 'consistent'
  | 'grid-missed-but-solid-overlap'
  | 'indeterminate'
  | 'conflict';

const round6 = (n: number) => Number(n.toFixed(6));

export function isValidAabb(box: unknown): box is Aabb3D {
  if (!box || typeof box !== 'object') return false;
  const b = box as { min?: unknown; max?: unknown };
  if (!Array.isArray(b.min) || b.min.length !== 3 || !Array.isArray(b.max) || b.max.length !== 3) return false;
  for (let i = 0; i < 3; i++) {
    const lo = b.min[i];
    const hi = b.max[i];
    if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) {
      return false;
    }
  }
  return true;
}

export function transformPoint3D(point: Vec3, t: RigidTransform3D): [number, number, number] {
  const [x, y, z] = point;
  return [
    t.originM[0] + t.basisX[0] * x + t.basisY[0] * y + t.basisZ[0] * z,
    t.originM[1] + t.basisX[1] * x + t.basisY[1] * y + t.basisZ[1] * z,
    t.originM[2] + t.basisX[2] * x + t.basisY[2] * y + t.basisZ[2] * z,
  ];
}

/**
 * Transforms all 8 corners of a local AABB under a rigid (or mirrored) transform
 * and returns the conservative enclosing AABB in the target frame.
 */
export function transformAabbCorners(box: Aabb3D, transform: RigidTransform3D): Aabb3D {
  if (!isValidAabb(box)) throw new Error('无效的三维包围盒');
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const xs = [box.min[0], box.max[0]];
  const ys = [box.min[1], box.max[1]];
  const zs = [box.min[2], box.max[2]];
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const [tx, ty, tz] = transformPoint3D([x, y, z], transform);
        if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) {
          throw new Error('包围盒角点变换结果非有限值');
        }
        if (tx < minX) minX = tx;
        if (tx > maxX) maxX = tx;
        if (ty < minY) minY = ty;
        if (ty > maxY) maxY = ty;
        if (tz < minZ) minZ = tz;
        if (tz > maxZ) maxZ = tz;
      }
    }
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/** Conservative 3D AABB overlap test (touching within tolerance counts as intersecting for screening). */
export function aabbsIntersect(a: Aabb3D, b: Aabb3D, toleranceM = 1e-6): boolean {
  if (!isValidAabb(a) || !isValidAabb(b)) return false;
  for (let i = 0; i < 3; i++) {
    if (a.max[i] < b.min[i] - toleranceM || b.max[i] < a.min[i] - toleranceM) return false;
  }
  return true;
}

/**
 * V25 Step 1: Screens Room <-> MEP Space candidate pairs within mapped phases using
 * 8-corner transformed conservative AABBs, then unions with v22 grid-hit pairs so
 * narrow/slanted rooms missed by the 3x3 grid are explicitly flagged as `bbox-only`.
 */
export function screenSpatialBboxCandidates(
  hostEntries: readonly SpatialBboxEntry[],
  linkedEntries: readonly SpatialBboxEntry[],
  phaseMap: ReadonlyMap<string, string>,
  linkToHostTransform: RigidTransform3D,
  gridHitPairs: ReadonlySet<string>,
  toleranceM = 1e-6,
): BboxScreeningResult {
  const noBoundingBoxHost: string[] = [];
  const noBoundingBoxLinked: string[] = [];
  const incomparableHost: string[] = [];

  const linkedByPhase = new Map<string, Array<{ entry: SpatialBboxEntry; hostBox: Aabb3D }>>();
  for (const entry of linkedEntries) {
    if (!entry.bboxM || !isValidAabb(entry.bboxM)) {
      noBoundingBoxLinked.push(entry.id);
      continue;
    }
    const hostBox = transformAabbCorners(entry.bboxM, linkToHostTransform);
    const bucket = linkedByPhase.get(entry.phaseId);
    if (bucket) bucket.push({ entry, hostBox });
    else linkedByPhase.set(entry.phaseId, [{ entry, hostBox }]);
  }

  const pairKey = (sId: string, tId: string, sPhase: string, tPhase: string) =>
    `${sId}\0${tId}\0${sPhase}\0${tPhase}`;

  const bboxKeys = new Set<string>();
  const candidates: ScreenedSpatialCandidate[] = [];
  const gridMissedPairs: ScreenedSpatialCandidate[] = [];
  const gridOnlyPairs: ScreenedSpatialCandidate[] = [];

  const hostMap = new Map<string, SpatialBboxEntry>(hostEntries.map(e => [e.id, e]));
  const linkedMap = new Map<string, SpatialBboxEntry>(linkedEntries.map(e => [e.id, e]));

  for (const host of hostEntries) {
    const mappedPhase = phaseMap.get(host.phaseId);
    if (!mappedPhase) {
      incomparableHost.push(host.id);
      continue;
    }
    if (!host.bboxM || !isValidAabb(host.bboxM)) {
      noBoundingBoxHost.push(host.id);
      continue;
    }
    const targets = linkedByPhase.get(mappedPhase) ?? [];
    for (const { entry: linked, hostBox } of targets) {
      if (host.kind === linked.kind) continue;
      if (!aabbsIntersect(host.bboxM, hostBox, toleranceM)) continue;
      const key = pairKey(host.id, linked.id, host.phaseId, linked.phaseId);
      bboxKeys.add(key);
      const source: SolidCandidateSource = gridHitPairs.has(key) ? 'grid-and-bbox' : 'bbox-only';
      const cand: ScreenedSpatialCandidate = {
        sourceId: host.id,
        sourceKind: host.kind,
        sourcePhaseId: host.phaseId,
        targetId: linked.id,
        targetKind: linked.kind,
        targetPhaseId: linked.phaseId,
        candidateSource: source,
      };
      candidates.push(cand);
      if (source === 'bbox-only') gridMissedPairs.push(cand);
    }
  }

  for (const key of gridHitPairs) {
    if (bboxKeys.has(key)) continue;
    const [sourceId, targetId, sourcePhaseId, targetPhaseId] = key.split('\0');
    const host = hostMap.get(sourceId);
    const linked = linkedMap.get(targetId);
    if (!host || !linked) continue;
    const cand: ScreenedSpatialCandidate = {
      sourceId,
      sourceKind: host.kind,
      sourcePhaseId,
      targetId,
      targetKind: linked.kind,
      targetPhaseId,
      candidateSource: 'grid-only',
    };
    candidates.push(cand);
    gridOnlyPairs.push(cand);
  }

  return {
    candidates,
    gridMissedPairs,
    gridOnlyPairs,
    noBoundingBoxHost,
    noBoundingBoxLinked,
    incomparableHost,
  };
}

/**
 * V25 Step 2 & 3: Verifies numeric conservation bounds, ft3->m3 unit conversion,
 * ratio denominators (null when denominator <= 0), and relation classification consistency.
 * Symmetric under swapping source and target.
 */
export function verifyVolumeOverlapMetrics(input: VolumeOverlapInput): VerifiedVolumeOverlap {
  const tol = input.toleranceM3 ?? DEFAULT_VOLUME_TOLERANCE_M3;
  if (!Number.isFinite(tol) || tol <= 0 || tol > 1e-2) {
    throw new Error('体积容差无效');
  }
  const { sourceVolumeM3, targetVolumeM3, overlapVolumeM3, relationClass } = input;
  if (!Number.isFinite(sourceVolumeM3) || sourceVolumeM3 < 0 ||
      !Number.isFinite(targetVolumeM3) || targetVolumeM3 < 0 ||
      !Number.isFinite(overlapVolumeM3) || overlapVolumeM3 < 0) {
    throw new Error('空间体积或交体积必须为非负有限值');
  }

  const checkFt3 = (ft3: number | undefined, m3: number, label: string) => {
    if (ft3 === undefined) return;
    if (!Number.isFinite(ft3) || ft3 < 0) throw new Error(`${label} 英尺体积无效`);
    const unitTol = Math.max(tol, 1e-6);
    if (Math.abs(ft3 * CUBIC_FEET_TO_CUBIC_METRES - m3) > unitTol) {
      throw new Error(`${label} 体积单位换算不一致`);
    }
  };
  checkFt3(input.sourceVolumeFt3, sourceVolumeM3, '源对象');
  checkFt3(input.targetVolumeFt3, targetVolumeM3, '目标对象');
  checkFt3(input.overlapVolumeFt3, overlapVolumeM3, '交叠体积');

  const upperBound = Math.min(sourceVolumeM3, targetVolumeM3);
  if (overlapVolumeM3 > upperBound + tol) {
    throw new Error('交叠体积超过单方最小体积上界');
  }

  if (relationClass === 'positive-overlap') {
    if (overlapVolumeM3 <= tol) throw new Error('positive-overlap 交叠体积未超过容差');
  } else if (relationClass === 'disjoint' || relationClass === 'touch-only') {
    if (overlapVolumeM3 > tol) throw new Error(`${relationClass} 不能携带正交叠体积`);
  } else if (relationClass === 'sub-tolerance-indeterminate') {
    if (overlapVolumeM3 > tol) throw new Error('sub-tolerance-indeterminate 交叠体积超出容差');
  } else {
    throw new Error('未知的三维交叠关系分类');
  }

  const computeRatio = (den: number, provided: number | null | undefined, label: string): number | null => {
    if (den <= 0) {
      if (provided !== undefined && provided !== null) {
        throw new Error(`${label}体积分母为零时不得计算比例`);
      }
      return null;
    }
    const expected = Math.min(1, overlapVolumeM3 / den);
    if (provided !== undefined) {
      if (provided === null || !Number.isFinite(provided) || provided < 0 || provided > 1 + 1e-6) {
        throw new Error(`${label}体积比例无效`);
      }
      const ratioTol = Math.max(1e-5, tol / den);
      if (Math.abs(provided - expected) > ratioTol) {
        throw new Error(`${label}体积比例复算不一致`);
      }
    }
    return round6(expected);
  };

  const sourceRatio = computeRatio(sourceVolumeM3, input.sourceRatio, '源对象');
  const targetRatio = computeRatio(targetVolumeM3, input.targetRatio, '目标对象');

  return {
    sourceVolumeM3: round6(sourceVolumeM3),
    targetVolumeM3: round6(targetVolumeM3),
    overlapVolumeM3: round6(overlapVolumeM3),
    sourceRatio,
    targetRatio,
    relationClass,
    nativeReviewStatus: 'pending-independent-geometry-check',
  };
}

/**
 * V25 Step 3: Verifies multi-target union coverage bounds for one source object.
 * Never sums individual target overlaps directly when targets may overlap each other.
 */
export function verifyMultiTargetUnionCoverage(
  sourceVolumeM3: number,
  singleOverlapsM3: readonly number[],
  reportedUnionM3: number,
  toleranceM3 = DEFAULT_VOLUME_TOLERANCE_M3,
): MultiTargetUnionCheckResult {
  if (!Number.isFinite(sourceVolumeM3) || sourceVolumeM3 < 0 ||
      !Number.isFinite(reportedUnionM3) || reportedUnionM3 < 0) {
    throw new Error('多目标并集覆盖体积参数无效');
  }
  let maxSingle = 0;
  let sum = 0;
  for (const v of singleOverlapsM3) {
    if (!Number.isFinite(v) || v < 0) throw new Error('单对交叠体积无效');
    if (v > maxSingle) maxSingle = v;
    sum += v;
  }
  const lowerTolerance = toleranceM3 + 1e-6 + 1e-7 * maxSingle;
  if (reportedUnionM3 < maxSingle - lowerTolerance) {
    throw new Error('并集覆盖体积小于单个目标交叠体积');
  }
  const upperBound = Math.min(sourceVolumeM3, sum);
  // Account for independent 6-decimal rounding of N single overlaps + reported union, plus 1e-7 relative BRep union drift.
  const upperTolerance = toleranceM3 + (singleOverlapsM3.length + 1) * 5e-7 + 1e-7 * Math.max(sourceVolumeM3, sum);
  if (reportedUnionM3 > upperBound + upperTolerance) {
    throw new Error('并集覆盖体积超过源体积或各目标交叠之和上界');
  }
  return {
    sourceVolumeM3: round6(sourceVolumeM3),
    maxSingleOverlapM3: round6(maxSingle),
    sumOfOverlapsM3: round6(sum),
    unionCoverageM3: round6(reportedUnionM3),
    unionRatio: sourceVolumeM3 > 0 ? round6(Math.min(1, reportedUnionM3 / sourceVolumeM3)) : null,
    sumExceedsSource: sum > sourceVolumeM3 + toleranceM3,
  };
}

/**
 * Cross-checks V23 discrete point hits, V24 vertical line overlaps, and V25 solid overlap relation.
 */
export function crossCheckSpatialLayers(input: {
  v23HitCount: number;
  v24PositiveOverlapCount: number;
  v25RelationClass: SolidOverlapRelationClass;
}): CrossLayerConsistency {
  if (input.v25RelationClass === 'sub-tolerance-indeterminate') return 'indeterminate';
  if (input.v25RelationClass === 'disjoint' && (input.v24PositiveOverlapCount > 0 || input.v23HitCount > 0)) {
    return 'conflict';
  }
  if (input.v25RelationClass === 'positive-overlap' && input.v23HitCount === 0) {
    return 'grid-missed-but-solid-overlap';
  }
  return 'consistent';
}
