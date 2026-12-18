import { createHash } from 'node:crypto';
import {
  DEFAULT_VERTICAL_TOLERANCE_M,
  FEET_TO_METRES,
  VERTICAL_INTERVAL_ALGORITHM_VERSION,
  classifySampleAgainstIntervals,
  intersectVerticalIntervals,
} from './vertical-intervals.js';
import {
  diagnoseSpatialCorrespondence,
  scopedSpatialKey,
  type SpatialCorrespondenceDiagnosis,
} from './spatial-correspondence.js';
import {
  SOLID_VOLUME_ALGORITHM_VERSION,
  crossCheckSpatialLayers,
  verifyMultiTargetUnionCoverage,
  verifyVolumeOverlapMetrics,
} from './solid-overlap.js';

const record = (value: any) => value && typeof value === 'object' && !Array.isArray(value);
const triple = (value: any) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const round6 = (value: number) => Number(value.toFixed(6));
const GEOMETRY_SOURCES = new Set([
  'revit-spatial-solid',
  'revit-spatial-solid:finish',
  'revit-spatial-solid:center',
  'revit-spatial-solid:core-boundary',
  'revit-spatial-solid:core-center',
]);

export type VerifiedVerticalCandidateRecord = {
  pairDigest: string;
  sourceKind: 'room' | 'mep-space';
  targetKind: 'room' | 'mep-space';
  gridIndex: number;
  parallelToHostZ: boolean;
  toleranceM: number;
  /** Relative vertical intervals shifted so the record's minimum endpoint is 0 (no absolute Z). */
  sourceIntervals: { startM: number; endM: number }[];
  targetIntervals: { startM: number; endM: number }[];
  overlapM: number;
  intersectionStatus: 'overlap' | 'disjoint' | 'touch' | 'indeterminate';
  hasV23Conflict: boolean;
  nearBoundary: boolean;
};

export type SpatialLinkVerificationContext = {
  placementPath?: string[];
  documentId?: string;
  linkedRevision?: string;
  /** Optional sink populated with de-identified v24 vertical records and V26 diagnoses. */
  onVerticalRecord?: (record: VerifiedVerticalCandidateRecord) => void;
  onDiagnosis?: (diagnosis: SpatialCorrespondenceDiagnosis) => void;
};

function validateGrid(site: any, measured: boolean) {
  const grid = site.grid;
  if (!measured) {
    if (grid != null) throw new Error('缺少高度的空间携带网格');
    return;
  }
  if (['unavailable', 'extraction-failed'].includes(grid?.status)) {
    if (grid.boundsM != null || grid.samples != null) throw new Error('不可用网格携带样本');
    return;
  }
  if (grid?.status !== 'observed' || !Array.isArray(grid.boundsM) || grid.boundsM.length !== 4 ||
      !grid.boundsM.every(Number.isFinite) || !Array.isArray(grid.samples) || grid.samples.length !== 9)
    throw new Error('空间网格不完整');
  const [x, y, right, top] = grid.boundsM;
  if (right <= x || top <= y) throw new Error('空间网格范围无效');
  for (const [i, sample] of grid.samples.entries()) {
    const expected = [x + (right - x) * (i % 3 + 0.5) / 3, y + (top - y) * (Math.floor(i / 3) + 0.5) / 3, site.pointM[2]];
    if (!['inside', 'outside', 'extraction-failed'].includes(sample?.status) || !triple(sample.pointM) ||
        expected.some((v, axis) => !Number.isFinite(v) || Math.abs(v - sample.pointM[axis]) > 1e-6))
      throw new Error('空间网格坐标或状态无效');
  }
}

export function spatialSites(manifest: any) {
  const enabled = manifest.version >= 21 && manifest.linksEnabled && manifest.coverage?.execution?.space?.requested;
  if (!enabled) {
    if (manifest.spatialSites != null) throw new Error('未启用链接空间采样');
    return;
  }
  const sites = manifest.spatialSites;
  if (!record(sites) || !Array.isArray(manifest.phaseOrder)) throw new Error('链接空间目录缺失');
  const phases = new Map<string, number>(manifest.phaseOrder.map((id: string, i: number) => [id, i]));
  const eligible = new Map<string, any>();
  for (const [id, site] of Object.entries<any>(sites)) {
    const measured = ['inside', 'outside'].includes(site?.status);
    if (!id.trim() || !['room', 'mep-space'].includes(site?.kind) ||
        (site.phaseId !== null && !phases.has(site.phaseId)) ||
        (measured ? !site.phaseId || !triple(site.pointM) :
          !['unavailable', 'extraction-failed'].includes(site.status) || site.pointM !== null))
      throw new Error('链接空间采样记录无效');
    if (manifest.version >= 22) validateGrid(site, measured);
    if (site.status === 'inside') eligible.set(id, site);
  }
  return {
    solid: manifest.version >= 25,
    vertical: manifest.version >= 24,
    slices: manifest.version >= 23,
    multi: manifest.version >= 22,
    revision: nonEmptyString(manifest.modelRevision) ? manifest.modelRevision : undefined,
    phases,
    sites: new Map(Object.entries<any>(sites)),
    eligible,
  };
}

export function verifySpatialLink(
  host: ReturnType<typeof spatialSites>,
  child: ReturnType<typeof spatialSites>,
  link: any,
  context?: SpatialLinkVerificationContext,
) {
  const check = link.spatialCheck;
  if (!host) {
    if (check !== undefined) throw new Error('未请求链接空间核对');
    return;
  }
  if (!child || !record(check)) throw new Error('链接空间核对缺失');
  if (check.status === 'unavailable' || check.status === 'extraction-failed') {
    if (check.phaseMap !== undefined || check.probes !== undefined || check.grids !== undefined ||
        check.vertical !== undefined || check.solid !== undefined || (check.status === 'unavailable' && link.transform))
      throw new Error('不可用链接空间记录冲突');
    return { status: check.status as string };
  }
  const t = link.transform;
  if (check.status !== 'observed' || !t || !record(check.phaseMap) || !record(check.probes))
    throw new Error('链接空间映射无效');
  const mapping = new Map(Object.entries<string>(check.phaseMap));
  let previous = -1;
  for (const key of mapping.keys()) if (!host.phases.has(key)) throw new Error('宿主阶段无效');
  for (const key of host.phases.keys()) {
    if (!mapping.has(key)) continue;
    const i = child.phases.get(mapping.get(key)!);
    if (i === undefined || i < previous) throw new Error('链接阶段顺序无效');
    previous = i;
  }
  // A miss is only comparable when the mapped phase has a target of the required kind.
  const available = new Map<string, Set<string>>();
  for (const site of child.sites.values()) {
    if (!available.has(site.kind)) available.set(site.kind, new Set());
    if (site.phaseId) available.get(site.kind)!.add(site.phaseId);
  }
  const counts = () => ({
    roomToSpace: 0, spaceToRoom: 0, noHit: 0, noKnownTarget: 0, inconsistent: 0, failed: 0, unmapped: 0 });
  const verifyTransform = (point: number[], parent: number[]) => {
    const [x, y, z] = point;
    for (let i = 0; i < 3; i++) {
      const value = t.originM[i] + t.basisX[i] * x + t.basisY[i] * y + t.basisZ[i] * z;
      if (!Number.isFinite(value) || Math.abs(value - parent[i]) > 1e-6)
        throw new Error('链接空间坐标变换不一致');
    }
  };
  const outcomes = () => ({ both: 0, sourceOnly: 0, targetOnly: 0, neither: 0 });
  const slices = { sameHeight: 0, unavailable: 0, failed: 0, observed: 0, bothAtAllSamples: 0,
    midpoint: outcomes(), reference: outcomes() };
  const verifySlices = (probe: any, reference: number[] | null) => {
    const record = probe.slices;
    const [x, y, z] = probe.pointM;
    const expected = !reference ? 'unavailable' : Math.abs(z - reference[2]) <= 1e-6 ? 'same-height' : 'observed';
    if (!record || (record.status !== expected && record.status !== 'extraction-failed'))
      throw new Error('竖向切片与目标高度不一致');
    if (record.status !== 'observed') {
      if (record.midpoint !== undefined || record.reference !== undefined) throw new Error('未观测切片携带结果');
      if (record.status === 'same-height') slices.sameHeight++;
      else if (record.status === 'unavailable') slices.unavailable++;
      else slices.failed++;
      return;
    }
    slices.observed++;
    let both = true;
    for (const key of ['midpoint', 'reference'] as const) {
      const sample = record[key];
      const height = key === 'midpoint' ? (z + reference![2]) / 2 : reference![2];
      if (!triple(sample?.pointM) || !triple(sample.hostPointM) ||
          typeof sample.sourceInside !== 'boolean' || typeof sample.targetInside !== 'boolean' ||
          [x, y, height].some((v, i) => !Number.isFinite(v) || Math.abs(v - sample.pointM[i]) > 1e-6))
        throw new Error('竖向切片坐标或包含状态无效');
      verifyTransform(sample.pointM, sample.hostPointM);
      const outcome = sample.sourceInside ? (sample.targetInside ? 'both' : 'sourceOnly')
        : (sample.targetInside ? 'targetOnly' : 'neither');
      slices[key][outcome]++;
      if (outcome !== 'both') both = false;
    }
    if (both) slices.bothAtAllSamples++;
  };
  const validateProbe = (site: any, probe: any, summary: ReturnType<typeof counts>): string | undefined => {
    const phase = mapping.get(site.phaseId);
    if (!probe || (!phase && probe.status !== 'unmapped')) throw new Error('链接空间采样或阶段缺失');
    if (probe.status === 'unmapped' || probe.status === 'extraction-failed') {
      if (probe.pointM !== undefined || probe.targetId !== undefined || (phase && probe.status === 'unmapped'))
        throw new Error('链接空间失败记录冲突');
      if (phase) summary.failed++;
      else summary.unmapped++;
      return;
    }
    if (!triple(probe.pointM)) throw new Error('链接空间坐标无效');
    verifyTransform(probe.pointM, site.pointM);
    if (probe.status === 'no-hit' && probe.targetId === null) {
      const kind = site.kind === 'room' ? 'mep-space' : 'room';
      if (phase && available.get(kind)?.has(phase)) summary.noHit++;
      else summary.noKnownTarget++;
      return;
    }
    const target = child.sites.get(probe.targetId);
    if (!target || target.phaseId !== phase || target.kind === site.kind) throw new Error('链接空间目标或阶段冲突');
    if (probe.status === 'inconsistent') summary.inconsistent++;
    else if (probe.status !== 'hit') throw new Error('链接空间结果无效');
    else if (site.kind === 'room') summary.roomToSpace++;
    else summary.spaceToRoom++;
    return probe.status === 'hit' ? probe.targetId : undefined;
  };
  const summary = { status: 'observed', sourceSkipped: host.sites.size - host.eligible.size, ...counts() };
  const probes = new Map(Object.entries<any>(check.probes));
  if (probes.size !== host.eligible.size) throw new Error('链接空间采样数量不一致');
  for (const [id, site] of host.eligible) {
    if (probes.get(id)?.slices !== undefined) throw new Error('定位点不能携带网格切片');
    validateProbe(site, probes.get(id), summary);
  }
  if (!host.multi) return summary;
  if (!record(check.grids)) throw new Error('缺少链接空间网格');
  const grids = new Map(Object.entries<any>(check.grids));
  const grid = { ...counts(), unavailableSites: 0, failedSites: 0, outside: 0, failedPoints: 0,
    differentHeightPairs: 0, unknownHeightPairs: 0,
    noInteriorSamples: 0, mixedHitMiss: 0, multiTargetSources: 0, multiSourceTargets: 0, distinctPairs: 0 };
  // Multiple host phases may map to one linked phase. Keep their reverse counts separate.
  const reverse = new Map<string, number>();
  const sourceTargetCounts = new Map<string, number>();
  const gridPairHitCounts = new Map<string, number>();
  const v24PositivePairs = new Map<string, number>();
  for (const [id, site] of host.sites) {
    if (site.grid?.status !== 'observed') {
      if (site.grid?.status === 'extraction-failed' || site.status === 'extraction-failed') grid.failedSites++;
      else grid.unavailableSites++;
      continue;
    }
    const results = grids.get(id);
    if (!Array.isArray(results) || results.length !== 9) throw new Error('链接网格结果缺失');
    grids.delete(id);
    const matches = new Map<string, Set<string>>();
    let interior = 0;
    const misses = grid.noHit;
    for (const [i, sample] of site.grid.samples.entries()) {
      if (sample.status !== 'inside') {
        if (results[i] !== null) throw new Error('源空间外或未知点不能携带链接结果');
        if (sample.status === 'outside') grid.outside++;
        else grid.failedPoints++;
        continue;
      }
      interior++;
      const target = validateProbe({ phaseId: site.phaseId, kind: site.kind, pointM: sample.pointM }, results[i], grid);
      if (results[i].slices !== undefined && (!target || !host.slices)) throw new Error('非命中点或旧版携带切片');
      if (target) {
        // Both coordinates are in the child frame, even for a tilted placement.
        const reference = child.sites.get(target).pointM;
        if (host.slices) verifySlices(results[i], reference);
        const state = !reference ? 'unknown' :
          Math.abs(results[i].pointM[2] - reference[2]) > 1e-6 ? 'different' : 'same';
        if (!matches.has(target)) matches.set(target, new Set());
        matches.get(target)!.add(state);
        const mappedPhase = mapping.get(site.phaseId) ?? '';
        const pairKey = `${id}\0${target}\0${site.phaseId}\0${mappedPhase}`;
        gridPairHitCounts.set(pairKey, (gridPairHitCounts.get(pairKey) ?? 0) + 1);
      }
    }
    if (!interior) grid.noInteriorSamples++;
    if (matches.size && grid.noHit > misses) grid.mixedHitMiss++;
    if (matches.size > 1) grid.multiTargetSources++;
    sourceTargetCounts.set(id, matches.size);
    grid.distinctPairs += matches.size;
    for (const [target, heights] of matches) {
      if (heights.has('unknown')) grid.unknownHeightPairs++;
      else if (heights.has('different')) grid.differentHeightPairs++;
      const key = JSON.stringify([site.phaseId, target]);
      reverse.set(key, (reverse.get(key) ?? 0) + 1);
    }
  }
  if (grids.size) throw new Error('链接网格来源无效');
  grid.multiSourceTargets = [...reverse.values()].filter(n => n > 1).length;

  const verifyVertical = () => {
    const vertical = check.vertical;
    if (!host.vertical) {
      if (vertical !== undefined) throw new Error('旧版链接空间不能携带竖向线段');
      return undefined;
    }
    if (vertical === undefined) return undefined;
    if (!record(vertical)) throw new Error('竖向线段证据格式无效');
    if (vertical.status === 'not-requested') {
      const allowedKeys = new Set(['status']);
      if (Object.keys(vertical).some(k => !allowedKeys.has(k)))
        throw new Error('未请求竖向线段携带多余字段');
      return { status: 'not-requested' as const };
    }
    if (vertical.status === 'unavailable' || vertical.status === 'extraction-failed') {
      if (vertical.records !== undefined) throw new Error('不可用竖向线段携带记录');
      if (vertical.reason !== undefined && !nonEmptyString(vertical.reason))
        throw new Error('竖向线段诊断原因无效');
      return { status: vertical.status as 'unavailable' | 'extraction-failed' };
    }
    if (vertical.status !== 'completed') throw new Error('竖向线段状态无效');
    if (vertical.reason !== undefined) throw new Error('已完成竖向线段不能携带失败原因');
    if (!nonEmptyString(vertical.hostRevision) ||
        (host.revision !== undefined && vertical.hostRevision !== host.revision))
      throw new Error('竖向线段宿主修订不一致');
    const expectedDocId = context?.documentId ?? link.content?.documentId;
    if (!nonEmptyString(vertical.linkedDocumentId) || !/^D[1-9][0-9]*$/.test(vertical.linkedDocumentId) ||
        (expectedDocId !== undefined && vertical.linkedDocumentId !== expectedDocId))
      throw new Error('竖向线段链接文档标识不一致');
    const expectedLinkedRev = context?.linkedRevision ?? child.revision ?? link.content?.sourceRevision?.versionGuid;
    const altLinkedRev = link.content?.sourceRevision?.versionGuid;
    if (!nonEmptyString(vertical.linkedRevision) ||
        (expectedLinkedRev != null && vertical.linkedRevision !== expectedLinkedRev &&
          (altLinkedRev == null || vertical.linkedRevision !== altLinkedRev)))
      throw new Error('竖向线段链接修订不一致');
    if (!Array.isArray(vertical.placementPath) || !vertical.placementPath.length ||
        !vertical.placementPath.every(nonEmptyString))
      throw new Error('竖向线段放置路径无效');
    if (context?.placementPath) {
      if (vertical.placementPath.length !== context.placementPath.length ||
          vertical.placementPath.some((id: string, idx: number) => id !== context.placementPath![idx]))
        throw new Error('竖向线段放置路径不一致');
    } else if (nonEmptyString(link.revitUniqueId) &&
        vertical.placementPath[vertical.placementPath.length - 1] !== link.revitUniqueId) {
      throw new Error('竖向线段放置路径末项与链接实例不一致');
    }
    if (vertical.referenceFrame !== 'linked-internal-xyz' ||
        vertical.sourceUnit !== 'ft' || vertical.canonicalUnit !== 'm' ||
        !nonEmptyString(vertical.geometrySource) || !GEOMETRY_SOURCES.has(vertical.geometrySource) ||
        typeof vertical.toleranceM !== 'number' || !Number.isFinite(vertical.toleranceM) ||
        vertical.toleranceM <= 0 || vertical.toleranceM > 1e-3 ||
        vertical.algorithmVersion !== VERTICAL_INTERVAL_ALGORITHM_VERSION ||
        !Array.isArray(vertical.records))
      throw new Error('竖向线段口径或算法元信息无效');

    const tol: number = vertical.toleranceM;
    const expectedParallel = Math.abs(t.basisZ[0]) <= 1e-6 &&
      Math.abs(t.basisZ[1]) <= 1e-6 &&
      Math.abs(Math.abs(t.basisZ[2]) - 1) <= 1e-6;

    const vSummary = {
      status: 'completed' as const,
      algorithmVersion: vertical.algorithmVersion as string,
      toleranceM: tol,
      geometrySource: vertical.geometrySource as string,
      requested: 0,
      positiveOverlap: 0,
      confirmedDisjoint: 0,
      touchOnly: 0,
      boundaryIndeterminate: 0,
      unavailable: 0,
      failed: 0,
      skipped: 0,
      parallelToHostZ: 0,
      tiltedToHostZ: 0,
      v23CrossCheck: {
        checkedSamples: 0,
        consistent: 0,
        nearBoundary: 0,
        conflict: 0,
        indeterminate: 0,
      },
    };

    const validateSegments = (raw: unknown, zMin: number, zMax: number) => {
      if (!Array.isArray(raw)) throw new Error('竖向线段区间列表无效');
      const out: { startM: number; endM: number }[] = [];
      for (const seg of raw) {
        if (!record(seg) || typeof seg.startM !== 'number' || typeof seg.endM !== 'number' ||
            !Number.isFinite(seg.startM) || !Number.isFinite(seg.endM) || seg.startM > seg.endM)
          throw new Error('竖向线段区间端点无效');
        if (seg.startFt !== undefined || seg.endFt !== undefined) {
          if (typeof seg.startFt !== 'number' || typeof seg.endFt !== 'number' ||
              !Number.isFinite(seg.startFt) || !Number.isFinite(seg.endFt) || seg.startFt > seg.endFt)
            throw new Error('竖向线段英尺端点无效');
          const unitTol = Math.max(tol, 1e-6);
          if (Math.abs(seg.startFt * FEET_TO_METRES - seg.startM) > unitTol ||
              Math.abs(seg.endFt * FEET_TO_METRES - seg.endM) > unitTol)
            throw new Error('竖向线段单位换算不一致');
        }
        if (seg.startM < zMin - tol || seg.endM > zMax + tol)
          throw new Error('竖向线段超出射线范围');
        out.push({ startM: seg.startM, endM: seg.endM });
      }
      return out;
    };

    const seen = new Set<string>();
    for (const rec of vertical.records) {
      if (!record(rec) || !nonEmptyString(rec.sourceId) || !nonEmptyString(rec.targetId) ||
          !['room', 'mep-space'].includes(rec.sourceKind) || !['room', 'mep-space'].includes(rec.targetKind) ||
          rec.sourceKind === rec.targetKind ||
          !nonEmptyString(rec.sourcePhaseId) || !nonEmptyString(rec.targetPhaseId) ||
          !Number.isInteger(rec.gridIndex) || rec.gridIndex < 0 || rec.gridIndex > 8)
        throw new Error('竖向线段对象或索引标识无效');

      const key = `${rec.sourceId}\0${rec.gridIndex}`;
      if (seen.has(key)) throw new Error('竖向线段记录重复');
      seen.add(key);

      const hostSite = host.sites.get(rec.sourceId);
      const childSite = child.sites.get(rec.targetId);
      if (!hostSite || !childSite || hostSite.kind !== rec.sourceKind || childSite.kind !== rec.targetKind ||
          hostSite.phaseId !== rec.sourcePhaseId || childSite.phaseId !== rec.targetPhaseId ||
          mapping.get(rec.sourcePhaseId) !== rec.targetPhaseId)
        throw new Error('竖向线段引用范围或阶段映射冲突');

      const gridRow = check.grids[rec.sourceId];
      const gridProbe = Array.isArray(gridRow) ? gridRow[rec.gridIndex] : null;
      if (!gridProbe || gridProbe.status !== 'hit' || gridProbe.targetId !== rec.targetId)
        throw new Error('竖向线段未绑定有效网格命中点');

      if (rec.status === 'not-requested') {
        if (rec.line !== undefined || rec.sourceSegmentsM !== undefined || rec.targetSegmentsM !== undefined ||
            rec.reportedOverlapM !== undefined || rec.parallelToHostZ !== undefined || rec.reason !== undefined)
          throw new Error('未请求竖向线段记录携带结果');
        vSummary.skipped++;
        continue;
      }

      if (rec.status === 'unavailable' || rec.status === 'extraction-failed') {
        if (!nonEmptyString(rec.reason) || rec.line !== undefined ||
            rec.sourceSegmentsM !== undefined || rec.targetSegmentsM !== undefined ||
            rec.reportedOverlapM !== undefined)
          throw new Error('未完成竖向线段记录格式无效');
        vSummary.requested++;
        if (rec.status === 'unavailable') vSummary.unavailable++;
        else vSummary.failed++;
        if (context?.onDiagnosis) {
          const sourceRef = {
            placementPath: vertical.placementPath as string[],
            documentId: 'host',
            revision: vertical.hostRevision as string,
            phaseId: rec.sourcePhaseId as string,
            kind: rec.sourceKind as 'room' | 'mep-space',
            objectId: rec.sourceId as string,
          };
          const targetRef = {
            placementPath: vertical.placementPath as string[],
            documentId: vertical.linkedDocumentId as string,
            revision: vertical.linkedRevision as string,
            phaseId: rec.targetPhaseId as string,
            kind: rec.targetKind as 'room' | 'mep-space',
            objectId: rec.targetId as string,
          };
          context.onDiagnosis(diagnoseSpatialCorrespondence({
            source: sourceRef,
            target: targetRef,
            direction: 'host-to-link',
            phaseMapped: true,
            transformValid: true,
            documentMatched: true,
            sourceDistinctTargetCount: sourceTargetCounts.get(rec.sourceId) ?? 1,
            targetDistinctSourceCount: reverse.get(JSON.stringify([rec.sourcePhaseId, rec.targetId])) ?? 1,
            v24Vertical: { status: rec.status },
          }, 'vertical-line-overlap'));
        }
        continue;
      }

      if (rec.status !== 'completed') throw new Error('竖向线段记录状态无效');
      if (rec.reason !== undefined) throw new Error('已完成竖向线段记录不能携带失败原因');
      if (typeof rec.parallelToHostZ !== 'boolean' || rec.parallelToHostZ !== expectedParallel)
        throw new Error('竖向线段平行状态与变换不一致');

      const line = rec.line;
      if (!record(line) || !triple(line.linkedStartM) || !triple(line.linkedEndM) ||
          !triple(line.hostStartM) || !triple(line.hostEndM) ||
          (line.marginM !== undefined && (typeof line.marginM !== 'number' || !Number.isFinite(line.marginM) || line.marginM < 0)))
        throw new Error('竖向线段端点坐标无效');

      const [hitX, hitY, hitZ] = gridProbe.pointM;
      const xyTol = Math.max(tol, 1e-6);
      if (Math.abs(line.linkedStartM[0] - hitX) > xyTol || Math.abs(line.linkedStartM[1] - hitY) > xyTol ||
          Math.abs(line.linkedEndM[0] - hitX) > xyTol || Math.abs(line.linkedEndM[1] - hitY) > xyTol ||
          line.linkedStartM[2] >= line.linkedEndM[2])
        throw new Error('竖向线段端点不共线或范围无效');

      verifyTransform(line.linkedStartM, line.hostStartM);
      verifyTransform(line.linkedEndM, line.hostEndM);

      const srcSegs = validateSegments(rec.sourceSegmentsM, line.linkedStartM[2], line.linkedEndM[2]);
      const tgtSegs = validateSegments(rec.targetSegmentsM, line.linkedStartM[2], line.linkedEndM[2]);
      const intersection = intersectVerticalIntervals(srcSegs, tgtSegs, tol);

      if (intersection.totalOverlapM > Math.min(intersection.source.totalLengthM, intersection.target.totalLengthM) + tol)
        throw new Error('竖向交长超过单方总长');

      if (rec.reportedOverlapM !== undefined) {
        if (typeof rec.reportedOverlapM !== 'number' || !Number.isFinite(rec.reportedOverlapM) ||
            rec.reportedOverlapM < 0 || Math.abs(rec.reportedOverlapM - intersection.totalOverlapM) > tol)
          throw new Error('竖向交长复算不一致');
      }

      vSummary.requested++;
      if (rec.parallelToHostZ) vSummary.parallelToHostZ++;
      else vSummary.tiltedToHostZ++;

      if (intersection.status === 'overlap') {
        vSummary.positiveOverlap++;
        const pairKey = `${rec.sourceId}\0${rec.targetId}\0${rec.sourcePhaseId}\0${rec.targetPhaseId}`;
        v24PositivePairs.set(pairKey, (v24PositivePairs.get(pairKey) ?? 0) + 1);
      } else if (intersection.status === 'disjoint') vSummary.confirmedDisjoint++;
      else if (intersection.status === 'touch') vSummary.touchOnly++;
      else vSummary.boundaryIndeterminate++;

      let recordHasV23Conflict = false;
      let recordNearBoundary = intersection.nearBoundary;
      const v23Samples: { zM: number; sourceInside: boolean; targetInside: boolean }[] = [];
      const crossCheckSample = (zM: number, expectedSource: boolean, expectedTarget: boolean) => {
        v23Samples.push({ zM, sourceInside: expectedSource, targetInside: expectedTarget });
        vSummary.v23CrossCheck.checkedSamples++;
        const srcClass = classifySampleAgainstIntervals(zM, intersection.source, tol);
        const tgtClass = classifySampleAgainstIntervals(zM, intersection.target, tol);
        const srcConflict = (srcClass === 'inside' && !expectedSource) || (srcClass === 'outside' && expectedSource);
        const tgtConflict = (tgtClass === 'inside' && !expectedTarget) || (tgtClass === 'outside' && expectedTarget);
        if (srcConflict || tgtConflict) {
          vSummary.v23CrossCheck.conflict++;
          recordHasV23Conflict = true;
        } else if (srcClass === 'near-boundary' || tgtClass === 'near-boundary') {
          vSummary.v23CrossCheck.nearBoundary++;
          recordNearBoundary = true;
        } else {
          vSummary.v23CrossCheck.consistent++;
        }
      };

      // Cross-check original v22/v23 grid hit height (both source & target were inside).
      crossCheckSample(hitZ, true, true);
      // Cross-check v23 midpoint and reference slices when available.
      const probeSlices = gridProbe.slices;
      if (probeSlices?.status === 'observed') {
        crossCheckSample(probeSlices.midpoint.pointM[2], probeSlices.midpoint.sourceInside, probeSlices.midpoint.targetInside);
        crossCheckSample(probeSlices.reference.pointM[2], probeSlices.reference.sourceInside, probeSlices.reference.targetInside);
      } else if (probeSlices?.status === 'unavailable' || probeSlices?.status === 'extraction-failed') {
        vSummary.v23CrossCheck.indeterminate++;
      }

      if (context?.onDiagnosis || context?.onVerticalRecord) {
        const sourceRef = {
          placementPath: vertical.placementPath as string[],
          documentId: 'host',
          revision: vertical.hostRevision as string,
          phaseId: rec.sourcePhaseId as string,
          kind: rec.sourceKind as 'room' | 'mep-space',
          objectId: rec.sourceId as string,
        };
        const targetRef = {
          placementPath: vertical.placementPath as string[],
          documentId: vertical.linkedDocumentId as string,
          revision: vertical.linkedRevision as string,
          phaseId: rec.targetPhaseId as string,
          kind: rec.targetKind as 'room' | 'mep-space',
          objectId: rec.targetId as string,
        };
        if (context?.onDiagnosis) {
          context.onDiagnosis(diagnoseSpatialCorrespondence({
            source: sourceRef,
            target: targetRef,
            direction: 'host-to-link',
            phaseMapped: true,
            transformValid: true,
            documentMatched: true,
            sourceDistinctTargetCount: sourceTargetCounts.get(rec.sourceId) ?? 1,
            targetDistinctSourceCount: reverse.get(JSON.stringify([rec.sourcePhaseId, rec.targetId])) ?? 1,
            v23Samples,
            v24Vertical: {
              status: 'completed',
              toleranceM: tol,
              sourceSegmentsM: srcSegs,
              targetSegmentsM: tgtSegs,
            },
          }, 'vertical-line-overlap'));
        }
        if (context?.onVerticalRecord && srcSegs.length > 0 && tgtSegs.length > 0) {
          // Shift intervals by minimum endpoint so no absolute Z coordinate enters candidate evidence.
          const minZ = Math.min(
            ...srcSegs.map(s => s.startM),
            ...tgtSegs.map(s => s.startM),
          );
          const shift = (segs: { startM: number; endM: number }[]) =>
            segs.map(s => ({ startM: round6(s.startM - minZ), endM: round6(s.endM - minZ) }));
          const sourceIntervals = shift(srcSegs);
          const targetIntervals = shift(tgtSegs);
          const shifted = intersectVerticalIntervals(sourceIntervals, targetIntervals, DEFAULT_VERTICAL_TOLERANCE_M);
          if (shifted.status !== 'indeterminate' &&
              Math.abs(shifted.totalOverlapM - intersection.totalOverlapM) <= Math.max(tol, DEFAULT_VERTICAL_TOLERANCE_M)) {
            const pairDigest = createHash('sha256')
              .update(JSON.stringify(['vertical-line-overlap', 'host-to-link', scopedSpatialKey(sourceRef), scopedSpatialKey(targetRef)]))
              .digest('hex')
              .slice(0, 16);
            context.onVerticalRecord({
              pairDigest,
              sourceKind: rec.sourceKind,
              targetKind: rec.targetKind,
              gridIndex: rec.gridIndex,
              parallelToHostZ: rec.parallelToHostZ,
              toleranceM: tol,
              sourceIntervals,
              targetIntervals,
              overlapM: round6(shifted.totalOverlapM),
              intersectionStatus: intersection.status,
              hasV23Conflict: recordHasV23Conflict,
              nearBoundary: recordNearBoundary,
            });
          }
        }
      }
    }

    return vSummary;
  };

  const verifySolid = () => {
    const solid = check.solid;
    if (!host.solid) {
      if (solid !== undefined) throw new Error('旧版链接空间不能携带三维实体交叠');
      return undefined;
    }
    if (solid === undefined) return undefined;
    if (!record(solid)) throw new Error('三维实体交叠证据格式无效');
    if (solid.status === 'not-requested') {
      const allowedKeys = new Set(['status']);
      if (Object.keys(solid).some(k => !allowedKeys.has(k))) {
        throw new Error('未请求三维实体交叠携带多余字段');
      }
      return { status: 'not-requested' as const };
    }
    if (solid.status === 'unavailable' || solid.status === 'extraction-failed') {
      if (solid.records !== undefined) throw new Error('不可用三维实体交叠携带记录');
      if (solid.reason !== undefined && !nonEmptyString(solid.reason)) {
        throw new Error('三维实体交叠失败原因无效');
      }
      return { status: solid.status as 'unavailable' | 'extraction-failed' };
    }
    if (solid.status !== 'completed') throw new Error('三维实体交叠状态无效');
    if (solid.reason !== undefined) throw new Error('已完成三维实体交叠不能携带失败原因');
    if (!nonEmptyString(solid.hostRevision) ||
        (host.revision !== undefined && solid.hostRevision !== host.revision))
      throw new Error('三维实体交叠宿主修订不匹配');
    const expectedDocId = context?.documentId ?? link.content?.documentId;
    if (!nonEmptyString(solid.linkedDocumentId) || !/^D[1-9][0-9]*$/.test(solid.linkedDocumentId) ||
        (expectedDocId !== undefined && solid.linkedDocumentId !== expectedDocId))
      throw new Error('三维实体交叠链接文档标识不匹配');
    const expectedLinkedRev = context?.linkedRevision ?? child.revision ?? link.content?.sourceRevision?.versionGuid;
    const altLinkedRev = link.content?.sourceRevision?.versionGuid ?? child.revision;
    if (!nonEmptyString(solid.linkedRevision) ||
        (expectedLinkedRev != null && solid.linkedRevision !== expectedLinkedRev &&
          (altLinkedRev == null || solid.linkedRevision !== altLinkedRev)))
      throw new Error('三维实体交叠链接修订不匹配');
    if (!Array.isArray(solid.placementPath) || !solid.placementPath.length ||
        !solid.placementPath.every(nonEmptyString))
      throw new Error('三维实体交叠放置路径无效');
    if (context?.placementPath) {
      if (solid.placementPath.length !== context.placementPath.length ||
          solid.placementPath.some((id: string, idx: number) => id !== context.placementPath![idx]))
        throw new Error('三维实体交叠放置路径不匹配');
    } else if (nonEmptyString(link.revitUniqueId) &&
        solid.placementPath[solid.placementPath.length - 1] !== link.revitUniqueId) {
      throw new Error('三维实体交叠放置路径末段与链接实例不匹配');
    }
    if (!['host-internal-xyz', 'linked-internal-xyz'].includes(solid.referenceFrame) ||
        solid.sourceUnit !== 'ft3' || solid.canonicalUnit !== 'm3' ||
        !['finish', 'center', 'core-boundary', 'core-center'].includes(solid.boundaryOption) ||
        typeof solid.volumeToleranceM3 !== 'number' || !Number.isFinite(solid.volumeToleranceM3) ||
        solid.volumeToleranceM3 <= 0 || solid.volumeToleranceM3 > 1e-2 ||
        solid.algorithmVersion !== SOLID_VOLUME_ALGORITHM_VERSION ||
        !Array.isArray(solid.records))
      throw new Error('三维实体交叠口径或版本无效');

    const omissions = solid.omissions;
    if (!record(omissions) ||
        !Number.isInteger(omissions.gridMissedPairs) || omissions.gridMissedPairs < 0 ||
        !Number.isInteger(omissions.noBoundingBoxCount) || omissions.noBoundingBoxCount < 0 ||
        !Number.isInteger(omissions.incomparableCount) || omissions.incomparableCount < 0)
      throw new Error('三维实体交叠遗漏统计无效');

    let budgetSummary: { maxPairs: number; processedPairs: number; truncated: boolean; unprocessedPairs: number } | undefined;
    if (solid.budget !== undefined) {
      const b = solid.budget;
      if (!record(b) || !Number.isInteger(b.maxPairs) || b.maxPairs < 0 ||
          !Number.isInteger(b.processedPairs) || b.processedPairs < 0 ||
          typeof b.truncated !== 'boolean' ||
          !Number.isInteger(b.unprocessedPairs) || b.unprocessedPairs < 0 ||
          (b.truncated && b.unprocessedPairs <= 0) ||
          (!b.truncated && b.unprocessedPairs !== 0))
        throw new Error('三维实体交叠预算截断统计无效');
      budgetSummary = {
        maxPairs: b.maxPairs,
        processedPairs: b.processedPairs,
        truncated: b.truncated,
        unprocessedPairs: b.unprocessedPairs,
      };
    }

    const tol: number = solid.volumeToleranceM3;
    const sSummary = {
      status: 'completed' as const,
      algorithmVersion: solid.algorithmVersion as string,
      boundaryOption: solid.boundaryOption as string,
      volumeToleranceM3: tol,
      nativeReviewStatus: 'pending-independent-geometry-check' as const,
      omissions: {
        gridMissedPairs: omissions.gridMissedPairs as number,
        noBoundingBoxCount: omissions.noBoundingBoxCount as number,
        incomparableCount: omissions.incomparableCount as number,
      },
      ...(budgetSummary ? { budget: budgetSummary } : {}),
      requested: 0,
      positiveOverlap: 0,
      touchOnly: 0,
      disjoint: 0,
      subToleranceIndeterminate: 0,
      degradedMirror: 0,
      degradedInvalidSolid: 0,
      unavailable: 0,
      failed: 0,
      skipped: 0,
      bboxOnlyCandidates: 0,
      crossLayer: {
        consistent: 0,
        gridMissedButSolidOverlap: 0,
        indeterminate: 0,
        conflict: 0,
      },
      unionChecksPassed: 0,
    };

    const seen = new Set<string>();
    const perSourceOverlaps = new Map<string, { sourceVolumeM3: number; overlaps: number[]; unionCoverageM3?: number }>();

    for (const rec of solid.records) {
      if (!record(rec) || !nonEmptyString(rec.sourceId) || !nonEmptyString(rec.targetId) ||
          !['room', 'mep-space'].includes(rec.sourceKind) || !['room', 'mep-space'].includes(rec.targetKind) ||
          rec.sourceKind === rec.targetKind ||
          !nonEmptyString(rec.sourcePhaseId) || !nonEmptyString(rec.targetPhaseId) ||
          !['grid-and-bbox', 'bbox-only', 'grid-only'].includes(rec.candidateSource))
        throw new Error('三维实体交叠对象或候选来源标识无效');

      const pairKey = `${rec.sourceId}\0${rec.targetId}\0${rec.sourcePhaseId}\0${rec.targetPhaseId}`;
      if (seen.has(pairKey)) throw new Error('三维实体交叠记录重复');
      seen.add(pairKey);

      const hostSite = host.sites.get(rec.sourceId);
      const childSite = child.sites.get(rec.targetId);
      if (!hostSite || !childSite || hostSite.kind !== rec.sourceKind || childSite.kind !== rec.targetKind ||
          hostSite.phaseId !== rec.sourcePhaseId || childSite.phaseId !== rec.targetPhaseId ||
          mapping.get(rec.sourcePhaseId) !== rec.targetPhaseId)
        throw new Error('三维实体交叠引用范围或阶段映射冲突');

      if (rec.candidateSource === 'bbox-only') sSummary.bboxOnlyCandidates++;

      if (rec.status === 'not-requested') {
        sSummary.skipped++;
        continue;
      }

      if (rec.status === 'unavailable' || rec.status === 'extraction-failed' ||
          rec.status === 'degraded-mirror' || rec.status === 'degraded-invalid-solid') {
        if (!nonEmptyString(rec.reason)) throw new Error('未完成三维实体交叠缺少诊断原因');
        sSummary.requested++;
        if (rec.status === 'unavailable') sSummary.unavailable++;
        else if (rec.status === 'extraction-failed') sSummary.failed++;
        else if (rec.status === 'degraded-mirror') sSummary.degradedMirror++;
        else sSummary.degradedInvalidSolid++;
        if (context?.onDiagnosis) {
          context.onDiagnosis(diagnoseSpatialCorrespondence({
            source: {
              placementPath: solid.placementPath,
              documentId: 'host',
              revision: solid.hostRevision,
              phaseId: rec.sourcePhaseId,
              kind: rec.sourceKind,
              objectId: rec.sourceId,
            },
            target: {
              placementPath: solid.placementPath,
              documentId: solid.linkedDocumentId,
              revision: solid.linkedRevision,
              phaseId: rec.targetPhaseId,
              kind: rec.targetKind,
              objectId: rec.targetId,
            },
            direction: 'host-to-link',
            phaseMapped: true,
            transformValid: true,
            documentMatched: true,
            sourceDistinctTargetCount: sourceTargetCounts.get(rec.sourceId) ?? 1,
            targetDistinctSourceCount: reverse.get(JSON.stringify([rec.sourcePhaseId, rec.targetId])) ?? 1,
            v25Volume: { status: rec.status === 'unavailable' ? 'unavailable' : 'extraction-failed' },
          }, 'solid-volume-overlap'));
        }
        continue;
      }

      if (rec.status !== 'completed') throw new Error('三维实体交叠记录状态无效');
      if (rec.reason !== undefined) throw new Error('已完成三维实体交叠不能携带失败原因');

      const verified = verifyVolumeOverlapMetrics({
        sourceVolumeM3: rec.sourceVolumeM3,
        targetVolumeM3: rec.targetVolumeM3,
        overlapVolumeM3: rec.overlapVolumeM3,
        sourceVolumeFt3: rec.sourceVolumeFt3,
        targetVolumeFt3: rec.targetVolumeFt3,
        overlapVolumeFt3: rec.overlapVolumeFt3,
        sourceRatio: rec.sourceRatio,
        targetRatio: rec.targetRatio,
        relationClass: rec.relationClass,
        toleranceM3: tol,
      });

      sSummary.requested++;
      if (verified.relationClass === 'positive-overlap') sSummary.positiveOverlap++;
      else if (verified.relationClass === 'touch-only') sSummary.touchOnly++;
      else if (verified.relationClass === 'disjoint') sSummary.disjoint++;
      else sSummary.subToleranceIndeterminate++;

      const layerCheck = crossCheckSpatialLayers({
        v23HitCount: gridPairHitCounts.get(pairKey) ?? 0,
        v24PositiveOverlapCount: v24PositivePairs.get(pairKey) ?? 0,
        v25RelationClass: verified.relationClass,
      });
      if (layerCheck === 'consistent') sSummary.crossLayer.consistent++;
      else if (layerCheck === 'grid-missed-but-solid-overlap') sSummary.crossLayer.gridMissedButSolidOverlap++;
      else if (layerCheck === 'indeterminate') sSummary.crossLayer.indeterminate++;
      else sSummary.crossLayer.conflict++;

      const srcKey = `${rec.sourceId}\0${rec.sourcePhaseId}`;
      const agg = perSourceOverlaps.get(srcKey) ?? { sourceVolumeM3: verified.sourceVolumeM3, overlaps: [] };
      agg.overlaps.push(verified.overlapVolumeM3);
      if (rec.unionCoverageM3 !== undefined) agg.unionCoverageM3 = rec.unionCoverageM3;
      perSourceOverlaps.set(srcKey, agg);

      if (context?.onDiagnosis) {
        context.onDiagnosis(diagnoseSpatialCorrespondence({
          source: {
            placementPath: solid.placementPath,
            documentId: 'host',
            revision: solid.hostRevision,
            phaseId: rec.sourcePhaseId,
            kind: rec.sourceKind,
            objectId: rec.sourceId,
          },
          target: {
            placementPath: solid.placementPath,
            documentId: solid.linkedDocumentId,
            revision: solid.linkedRevision,
            phaseId: rec.targetPhaseId,
            kind: rec.targetKind,
            objectId: rec.targetId,
          },
          direction: 'host-to-link',
          phaseMapped: true,
          transformValid: true,
          documentMatched: true,
          sourceDistinctTargetCount: sourceTargetCounts.get(rec.sourceId) ?? 1,
          targetDistinctSourceCount: reverse.get(JSON.stringify([rec.sourcePhaseId, rec.targetId])) ?? 1,
          v25Volume: {
            status: 'completed',
            overlapM3: verified.overlapVolumeM3,
            sourceVolumeM3: verified.sourceVolumeM3,
            targetVolumeM3: verified.targetVolumeM3,
          },
        }, 'solid-volume-overlap'));
      }
    }

    for (const agg of perSourceOverlaps.values()) {
      if (agg.unionCoverageM3 !== undefined) {
        verifyMultiTargetUnionCoverage(agg.sourceVolumeM3, agg.overlaps, agg.unionCoverageM3, tol);
        sSummary.unionChecksPassed++;
      }
    }

    return sSummary;
  };

  const verticalSummary = verifyVertical();
  const solidSummary = verifySolid();
  return {
    ...summary,
    grid,
    ...(host.slices ? { slices } : {}),
    ...(verticalSummary ? { vertical: verticalSummary } : {}),
    ...(solidSummary ? { solid: solidSummary } : {}),
  };
}
