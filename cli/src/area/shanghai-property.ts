import { cents, decimalSum, halfUp, squareMetres } from '../engineering/decimal.js';
import { geoJsonToJsts, type JstsGeometry } from '../geo/geojson-to-jsts.js';
import { polygonArea } from './index.js';
import { projectGeometryPath } from './project-input.js';
import { measureRevitGrossAreas, readLevelElevations, RevitAreaPlanError, REVIT_AREA_PLANS_PATH, type RevitGrossAreaSelection } from './revit-area-plans.js';
import { calculatePropertyTiers, inspectPropertyServiceScopes, PropertyTierError, type PropertyTierGroup } from './tiered-property-allocation.js';
import { calculateLocalResidentialAllocation, LocalResidentialError, type LocalResidentialReview } from './local-residential-allocation.js';
import { inspectPropertySurveyTolerance, type PropertySurveyCheck } from './property-survey-tolerance.js';
import { BOUNDARY_LENGTH_RULE, measurePropertyBoundaryLengths, type PropertyBoundaryLengthItem } from './property-boundary-lengths.js';
import { comparePublishedPropertyResults, type PublishedPropertyResults } from './property-published-results.js';
import { inspectPropertySpecialUseLedger, type PropertySpecialUseLedger } from './property-special-use.js';
import { inspectPropertyFloorCoverage, type PropertyFloorCoverage } from './property-floor-coverage.js';
import { calculateParcelUnitTransfer, type ParcelUnitTransfer } from './parcel-unit-allocation.js';

export const PROPERTY_AREA_PATH = 'property_area.json';
export const SHANGHAI_PROFILE = 'sh-property-2022-single-building';
export const SHANGHAI_TIERED_PROFILE = 'sh-property-2022-tiered-building';
export const SHANGHAI_LOCAL_PROFILE = 'sh-property-2022-non-suite-housing';
export const SHANGHAI_ENTRANCE_PROFILE = 'sh-property-2022-residential-entrance';
export const SHANGHAI_RULE = '沪房市场〔2022〕49号；附件 1.2.1、1.2.2、3.3.1、3.3.2、3.3.3（1）';
const tieredRule = '沪房市场〔2022〕49号；附件 1.2.1、1.2.2、3.3.1、3.3.2、3.3.3（2）';
const localRule = '沪房市场〔2022〕49号；附件 1.2.1、1.2.2、3.3.3（1）、3.4.12';
type TextReader = (path: string) => Promise<string | null | undefined> | string | null | undefined;
type Basis = 'building-perimeter' | 'unit-wall-centerline' | 'unit-usable' | 'unit-wall-share' |
  'balcony-perimeter' | 'balcony-eligible-footprint' | 'common-wall-centerline' | 'outer-half-wall' | 'deduction';
type ReviewedBoundary = {
  level: string; id: string; frame: string; unit: 'm';
  boundaryApproximation?: 'revit-curve-tessellation';
  outline: { type: 'Polygon'; coordinates: [number, number][][] };
  source: { path: string; snapshot: string; boundaryReview: string; useReview: string };
};
type Measurement = { id: string; source: string; basis: Basis } &
  ({ areaM2: number; geometry?: never; reviewedBoundary?: never } |
   { geometry: { level: string; id: string }; areaM2?: never; reviewedBoundary?: never } |
   { reviewedBoundary: ReviewedBoundary; areaM2?: never; geometry?: never });
type UnitPart = Measurement & { treatment?: 'enclosed' | 'open-eligible' | 'excluded' };
export interface ShanghaiPropertyPlan {
  version: 1;
  profile: typeof SHANGHAI_PROFILE | typeof SHANGHAI_TIERED_PROFILE | typeof SHANGHAI_LOCAL_PROFILE | typeof SHANGHAI_ENTRANCE_PROFILE;
  modelRevision: string;
  building: { id: string; parcelId: string; scope: 'whole-residential-building' |
    'whole-single-use-nonresidential-building' | 'whole-non-suite-residential-building'; source: string; entranceRosterSource?: string };
  business: { type: 'new-survey'; measuredOn: string; source: string };
  review: { confirmed: boolean; source: string };
  frame?: string;
  gross: Measurement | { id: string; source: string; basis: 'building-perimeter'; areaM2?: never; geometry?: never; reviewedBoundary?: never;
    revitAreaPlan: RevitGrossAreaSelection };
  units: { id: string; ownershipSource: string; parts: UnitPart[]; entranceId?: string }[];
  deductions: (Measurement & { kind: 'independent-use' | 'non-allocatable' })[];
  common: { scope: 'whole-building' | 'tiered' | 'residential-local-equal'; source: string; beneficiaryUnitIds: string[];
    parts: Measurement[]; groups?: PropertyTierGroup[]; localEqual?: LocalResidentialReview };
  surveyChecks?: PropertySurveyCheck[];
  publishedResults?: PublishedPropertyResults;
  specialUseLedger?: PropertySpecialUseLedger;
  commonFloorCoverage?: PropertyFloorCoverage;
  includeBoundaryLengths?: boolean;
  parcelTransfer?: ParcelUnitTransfer;
}

const tool = 'shanghai-single-building-allocation@1';
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const scales = new Map(Object.entries({ m: 1, mm: 0.001, ft: 0.3048, in: 0.0254 }));
const tolerance = 0.000001;
type DiagnosticKind = 'missing-data' | 'needs-review' | 'unsupported' | 'conflict' | 'invalid';
type CommonBalanceEvidence = {
  parcelId: string;
  buildingId: string;
  rawDifferenceM2: number;
  displayedDifferenceM2: number;
  adoptedDifferenceM2: number;
  deficit: boolean;
  totals: { label: 'gross' | 'units' | 'deductions' | 'balance' | 'common'; rawM2: number; roundedM2: number }[];
  items: { kind: 'gross' | 'unit' | 'common' | 'independent-use' | 'non-allocatable'; id: string; unitId?: string; source: string; rawM2: number }[];
};
class EvidenceError extends Error {
  constructor(readonly kind: DiagnosticKind, readonly field: string, message: string) { super(message); }
}
function requireEvidence(condition: unknown, kind: DiagnosticKind, field: string, message: string): asserts condition {
  if (!condition) throw new EvidenceError(kind, field, message);
}

function adoptedDate(date: unknown) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const value = new Date(date);
  return !Number.isNaN(value.getTime()) && value.toISOString().slice(0, 10) === date && date >= '2022-07-01';
}

const base = { tool, ruleSource: SHANGHAI_RULE, unit: 'm2' };
export const isShanghaiTieredProfile = (profile: unknown) => profile === SHANGHAI_TIERED_PROFILE || profile === SHANGHAI_ENTRANCE_PROFILE;
export const isShanghaiPropertyProfile = (profile: unknown) =>
  profile === SHANGHAI_PROFILE || isShanghaiTieredProfile(profile) || profile === SHANGHAI_LOCAL_PROFILE;
const tieredBase = { ...base, tool: 'shanghai-tiered-allocation@1', ruleSource: tieredRule };
const localBase = { ...base, tool: 'shanghai-local-equal-allocation@1', ruleSource: localRule };

async function measureGross(text: TextReader, plan: ShanghaiPropertyPlan, lengths?: PropertyBoundaryLengthItem[]) {
  const item = plan.gross;
  requireEvidence(item && hasText(item.id) && hasText(item.source) && item.basis === 'building-perimeter',
    'needs-review', 'gross', '请确认幢外围和自然层范围并填写幢总量依据。');
  requireEvidence(item.geometry === undefined && item.reviewedBoundary === undefined,
    'needs-review', 'gross', '请提供独立核定面积或已复核的 Revit 面积方案对象。');
  const measurement = { id: item.id, basis: item.basis, source: item.source };
  if ('revitAreaPlan' in item) {
    requireEvidence(item.areaM2 === undefined, 'conflict', 'gross', '采用 Revit 面积方案时，幢总量须使用单一来源。');
    const [inventory, levels] = await Promise.all([text(REVIT_AREA_PLANS_PATH), text('global/level.csv')]);
    const areaPlan = measureRevitGrossAreas(inventory, plan.modelRevision, levels, item.revitAreaPlan, lengths
      ? ({ levelId, id }, rings) => lengths.push({ partId: item.id, field: 'gross', source: item.source, status: 'measured',
        geometry: { level: levelId, id, path: REVIT_AREA_PLANS_PATH, frame: 'revit-host-internal-xy' },
        rings: measurePropertyBoundaryLengths(rings, 1) }) : undefined);
    requireEvidence(areaPlan.rawArea > 0 && areaPlan.rawArea <= 1e9, 'invalid', 'gross', '核定幢总面积须为有效正平方米数。');
    return { ...measurement, rawArea: areaPlan.rawArea, areaPlan };
  }
  requireEvidence(typeof item.areaM2 === 'number' && Number.isFinite(item.areaM2) && item.areaM2 > 0 && item.areaM2 <= 1e9,
    'invalid', 'gross', '核定幢总面积须为有效正平方米数。');
  lengths?.push({ partId: item.id, field: 'gross', source: item.source, status: 'unavailable', reason: 'area-only' });
  return { ...measurement, rawArea: item.areaM2 };
}

async function requireCurrentDraft(text: TextReader, plan: ShanghaiPropertyPlan) {
  const metadata = JSON.parse(await text('project_metadata.json') ?? 'null');
  requireEvidence(plan?.version === 1 && isShanghaiPropertyProfile(plan.profile) &&
    String(metadata?.format_version) === '2' && hasText(metadata?.engineering_revision) &&
    metadata.engineering_revision === plan.modelRevision, 'conflict', 'modelRevision', '专项草稿须匹配当前 BIMDown 导出版本。');
}

/** Resolve the same gross measurement for the ledger without approving a formal allocation. */
export async function readShanghaiDraftGross(text: TextReader, plan: ShanghaiPropertyPlan) {
  await requireCurrentDraft(text, plan);
  return measureGross(text, plan);
}

export async function inspectShanghaiDraftSurvey(text: TextReader, plan: ShanghaiPropertyPlan) {
  await requireCurrentDraft(text, plan);
  requireEvidence(plan.business?.type === 'new-survey' && adoptedDate(plan.business.measuredOn) && hasText(plan.business.source),
    'unsupported', 'business', '请确认本次新测算的日期、适用依据及 2022 版适用性。');
  return inspectPropertySurveyTolerance(plan.surveyChecks, plan.building?.id,
    Array.isArray(plan.units) ? plan.units.flatMap(unit => hasText(unit?.id) ? [unit.id] : []) : []);
}

async function bindShanghaiPropertyArea(text: TextReader, planText: string | undefined, approval?: { confirmed: boolean }) {
  let modelRevision: string | undefined;
  let contract = base;
  let publishedComparison: ReturnType<typeof comparePublishedPropertyResults>;
  let specialUseReconciliation: ReturnType<typeof inspectPropertySpecialUseLedger> | undefined;
  let commonFloorReconciliation: ReturnType<typeof inspectPropertyFloorCoverage> | undefined;
  let commonBalanceEvidence: CommonBalanceEvidence | undefined;
  let serviceScopeVerification: ReturnType<typeof inspectPropertyServiceScopes>;
  try {
    const metadataText = await text('project_metadata.json');
    requireEvidence(metadataText, 'missing-data', 'project_metadata.json', '缺少 BIMDown 项目元数据。');
    const metadata = JSON.parse(metadataText);
    modelRevision = hasText(metadata?.engineering_revision) ? metadata.engineering_revision : undefined;
    const raw = planText ?? await text(PROPERTY_AREA_PATH);
    if (!raw?.trim()) return { ...base, status: 'input-incomplete' as const,
      modelRevision,
      diagnostics: [
        { kind: 'missing-data', field: PROPERTY_AREA_PATH, message: '缺少有来源的测算任务和已确认规则版本。' },
        { kind: 'missing-data', field: 'gross / units', message: '补独立核定的幢总量、权属单元及已复核套内边界或量测分项。' },
        { kind: 'missing-data', field: 'common / deductions', message: '补共有台账、独立空间扣除及全幢受益范围依据。' },
      ] };
    const plan = JSON.parse(raw) as ShanghaiPropertyPlan | null;
    requireEvidence(plan?.version === 1 && isShanghaiPropertyProfile(plan.profile),
      'unsupported', 'version / profile', '本入口支持住宅差额法、成套住宅门栋分摊、单用途非住宅分级及非成套住宅局部等份。');
    const tiered = isShanghaiTieredProfile(plan.profile);
    const byEntrance = plan.profile === SHANGHAI_ENTRANCE_PROFILE;
    const localEqual = plan.profile === SHANGHAI_LOCAL_PROFILE;
    if (byEntrance) contract = { ...base, tool: 'shanghai-residential-entrance-allocation@1', ruleSource: plan.business?.source ?? '' };
    else if (tiered) contract = tieredBase;
    if (localEqual) contract = localBase;
    requireEvidence(String(metadata?.format_version) === '2' && hasText(metadata?.engineering_revision) &&
      metadata.engineering_revision === plan.modelRevision,
    'conflict', 'modelRevision', '测算证据须与当前 BIMDown 导出版本匹配。');
    requireEvidence(plan.includeBoundaryLengths === undefined || typeof plan.includeBoundaryLengths === 'boolean',
      'invalid', 'includeBoundaryLengths', '边长明细开关须为布尔值。');
    const lengths: PropertyBoundaryLengthItem[] | undefined = approval && plan.includeBoundaryLengths ? [] : undefined;
    requireEvidence(plan.business?.type === 'new-survey' && adoptedDate(plan.business.measuredOn) && hasText(plan.business.source),
      'unsupported', 'business', '本入口需要有业务依据的 2022-07-01 起适用的新测算。历史预测、原成果纠错、登记变更及改扩建需另核。');
    const scope = plan.profile === SHANGHAI_TIERED_PROFILE ? 'whole-single-use-nonresidential-building' :
      localEqual ? 'whole-non-suite-residential-building' : 'whole-residential-building';
    requireEvidence(plan.building?.scope === scope &&
      [plan.building.id, plan.building.parcelId, plan.building.source].every(hasText),
    'needs-review', 'building', plan.profile === SHANGHAI_TIERED_PROFILE ? '请确认单宗地单幢、分层或分区使用的单用途非住宅范围及依据。'
      : localEqual ? '请确认本计划的单宗地单幢非成套住宅范围及依据。' : '请确认单宗地单幢住宅的全幢范围及来源。');
    if (byEntrance) requireEvidence(hasText(plan.building.entranceRosterSource),
      'needs-review', 'building.entranceRosterSource', '请填写本幢门栋及所属户清单的复核依据。');
    requireEvidence(Array.isArray(plan.units) && plan.units.length > 0 && plan.units.length <= 2_000 &&
      Array.isArray(plan.deductions) && Array.isArray(plan.common?.parts),
    'missing-data', 'units / deductions / common', '套内、扣除项和共有台账须完整列出。');
    const unitIds = new Set<string>();
    for (const unit of plan.units) {
      requireEvidence(unit && hasText(unit.id) && !unitIds.has(unit.id) && hasText(unit.ownershipSource) &&
        Array.isArray(unit.parts) && unit.parts.length > 0,
      'invalid', 'units', '权属单元须有唯一 ID、产权来源和完整套内分项。');
      unitIds.add(unit.id);
    }
    publishedComparison = comparePublishedPropertyResults(plan.publishedResults, plan.building.id, unitIds);
    serviceScopeVerification = inspectPropertyServiceScopes(plan.common.groups, plan.building.id, plan.modelRevision, unitIds);
    const serviceScopeIssue = serviceScopeVerification?.rows.find(row => row.diagnostics.length);
    if (serviceScopeIssue) throw new EvidenceError('conflict', serviceScopeIssue.groupId, serviceScopeIssue.diagnostics[0]);
    if (plan.specialUseLedger !== undefined) specialUseReconciliation = inspectPropertySpecialUseLedger(plan.specialUseLedger);
    if (approval) {
      requireEvidence(approval.confirmed && plan.review?.confirmed === true && hasText(plan.review.source),
        'needs-review', 'review', '请确认测算依据、分项和权属范围，并记录复核来源。');
    }
    requireEvidence(plan.common.scope === (tiered ? 'tiered' : localEqual ? 'residential-local-equal' : 'whole-building') &&
      (tiered || plan.common.groups === undefined) && (localEqual || plan.common.localEqual === undefined) && hasText(plan.common.source) &&
      Array.isArray(plan.common.beneficiaryUnitIds) && plan.common.beneficiaryUnitIds.length === unitIds.size &&
      new Set(plan.common.beneficiaryUnitIds).size === unitIds.size && plan.common.beneficiaryUnitIds.every(id => unitIds.has(id)),
    'conflict', 'common.beneficiaryUnitIds', '共有台账须明确适用的分摊方式及本幢完整权属单元清单。');
    const totalParts = plan.units.reduce((sum, unit) => sum + unit.parts.length, 0) + plan.common.parts.length + plan.deductions.length;
    requireEvidence(totalParts <= 2_000, 'unsupported', 'parts', '单次测算最多支持 2,000 个分项。');

    const used = new Set<string>();
    const usedGeometry = new Set<string>();
    const geometryByLevel = new Map<string, { id: string; polygon: JstsGeometry }[]>();
    const collections = new Map<string, Map<string, unknown[]>>();
    let reviewedRoomLevels: ReturnType<typeof readLevelElevations> | undefined;
    const reviewedRoomDatums = new Map<number, string>();
    async function measure(item: Measurement, allowed: readonly Basis[], field: string) {
      requireEvidence(item && hasText(item.id) && !used.has(item.id) && hasText(item.source) && allowed.includes(item.basis),
        'conflict', field, '分项 ID 重复、缺少来源或测量边界口径不匹配。');
      used.add(item.id);
      requireEvidence(!('revitAreaPlan' in item) &&
        [item.areaM2, item.geometry, item.reviewedBoundary].filter(value => value !== undefined).length === 1,
        'invalid', item.id, '每个分项须选用一种证据，已复核面积或已复核产权轮廓。');
      if (item.areaM2 !== undefined) {
        requireEvidence(typeof item.areaM2 === 'number' && Number.isFinite(item.areaM2) && item.areaM2 >= 0 && item.areaM2 <= 1e9,
          'invalid', item.id, '复核面积须为有效非负平方米数。');
        lengths?.push({ partId: item.id, field, source: item.source, status: 'unavailable', reason: 'area-only' });
        return { id: item.id, basis: item.basis, source: item.source, rawArea: item.areaM2 };
      }
      const boundary = item.reviewedBoundary;
      const ref = boundary ?? item.geometry;
      requireEvidence(ref && hasText(ref.level) && hasText(ref.id) && hasText(plan!.frame),
        'needs-review', item.id, '分项轮廓须有楼层、ID 和共同坐标基准。');
      const { level, id } = ref;
      const sidecar = projectGeometryPath({ level, table: 'property_boundary' });
      const path = boundary ? `${PROPERTY_AREA_PATH}#reviewedBoundary` : sidecar;
      const key = JSON.stringify([level, id]);
      requireEvidence(!usedGeometry.has(key), 'conflict', item.id, '同一产权轮廓被重复计量。');
      usedGeometry.add(key);
      let outline: { coordinates?: unknown } | undefined;
      let geometrySource: string;
      let tessellated = false;
      let scale = 1;
      if (boundary) {
        requireEvidence(boundary.outline?.type === 'Polygon' && boundary.unit === 'm' && boundary.frame === plan!.frame &&
          boundary.source && [boundary.source.path, boundary.source.snapshot, boundary.source.boundaryReview, boundary.source.useReview].every(hasText),
        'invalid', item.id, '草稿中的复核轮廓须为米制 Polygon，并保留原房间、快照和复核来源。');
        requireEvidence(['unit-wall-centerline', 'common-wall-centerline', 'deduction'].includes(item.basis),
          'unsupported', item.id, '整幢台账轮廓仅支持中心线套内、全幢共有和扣除项。');
        if (!reviewedRoomLevels) {
          const levelCsv = await text('global/level.csv');
          requireEvidence(levelCsv, 'missing-data', 'global/level.csv', '缺少复核房间所用的楼层清单。');
          reviewedRoomLevels = readLevelElevations(levelCsv);
        }
        const elevations = reviewedRoomLevels.get(level);
        requireEvidence(elevations?.length === 1 && Number.isFinite(elevations[0]),
          'conflict', item.id, `复核房间的楼层 ${level} 无法唯一绑定有效标高。`);
        const datum = elevations[0];
        const otherLevel = reviewedRoomDatums.get(datum);
        requireEvidence(!otherLevel || otherLevel === level, 'conflict', item.id, `楼层 ${level} 与 ${otherLevel} 同标高，请核对自然层。`);
        reviewedRoomDatums.set(datum, level);
        outline = boundary.outline;
        geometrySource = boundary.source.boundaryReview;
        tessellated = boundary.boundaryApproximation === 'revit-curve-tessellation';
      } else {
        const projectScale = scales.get(metadata.units);
        requireEvidence(projectScale !== undefined, 'invalid', item.id, '项目缺少支持的平面坐标单位。');
        scale = projectScale;
        if (!collections.has(sidecar)) {
          const raw = await text(sidecar);
          requireEvidence(raw, 'missing-data', sidecar, '缺少本层已审核的产权测算轮廓。');
          const geojson = JSON.parse(raw);
          requireEvidence(geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features),
            'invalid', sidecar, '产权轮廓须为 GeoJSON FeatureCollection。');
          requireEvidence(geojson.modelRevision === modelRevision,
            'conflict', sidecar, '产权轮廓与当前 BIMDown 导出版本不匹配。');
          const index = new Map<string, unknown[]>();
          for (const feature of geojson.features) {
            const id = feature?.properties?.id;
            if (typeof id === 'string') index.set(id, [...(index.get(id) ?? []), feature]);
          }
          collections.set(sidecar, index);
        }
        const matches = collections.get(sidecar)!.get(id);
        const feature = matches?.[0] as { geometry?: { type?: unknown; coordinates?: unknown };
          properties?: { frame?: unknown; boundary_basis?: unknown; reviewed?: unknown; source?: unknown;
            boundary_approximation?: unknown } } | undefined;
        requireEvidence(matches?.length === 1 && feature?.geometry?.type === 'Polygon' &&
          feature.properties?.frame === plan!.frame && feature.properties.boundary_basis === item.basis &&
          feature.properties.reviewed === true && hasText(feature.properties.source),
        'conflict', `${sidecar} · ${id}`, '轮廓须唯一、已复核且口径与坐标系一致。');
        outline = feature.geometry;
        geometrySource = feature.properties.source;
        tessellated = feature.properties.boundary_approximation === 'revit-curve-tessellation';
      }
      requireEvidence(Array.isArray(outline.coordinates), 'invalid', item.id, '产权轮廓缺少坐标。');
      const sourceRings = outline.coordinates as number[][][];
      const rings = sourceRings.map(ring =>
        ring.map(point => point.map(value => typeof value === 'number' ? value * scale : Number.NaN)));
      const origin = rings[0]?.[0];
      requireEvidence(origin?.length === 2, 'invalid', item.id, '产权轮廓缺少二维外环。');
      const rawArea = polygonArea(rings.map(ring => ring.map(point => point.map((coordinate, axis) => coordinate - origin[axis]))));
      const polygon = geoJsonToJsts({ type: 'Polygon', coordinates: rings as [number, number][][] });
      requireEvidence(polygon && polygon.isValid() && Number.isFinite(rawArea) && rawArea <= 1e9,
        'invalid', item.id, '产权轮廓自交、洞口无效或面积超出范围。');
      const previous = geometryByLevel.get(level) ?? [];
      for (const other of previous) {
        if (!other.polygon.intersects(polygon)) continue;
        const overlap = other.polygon.intersection(polygon) as JstsGeometry & { getArea(): number };
        requireEvidence(overlap.getArea() <= tolerance, 'conflict', item.id, `与分项 ${other.id} 存在正面积重叠。`);
      }
      previous.push({ id: item.id, polygon });
      geometryByLevel.set(level, previous);
      if (lengths) {
        const address = { partId: item.id, field, source: geometrySource, geometry: { level, id, path, frame: plan!.frame } };
        lengths.push(tessellated ? { ...address, status: 'unavailable', reason: 'tessellated-curve' } :
          { ...address, status: 'measured', rings: measurePropertyBoundaryLengths(sourceRings, scale) });
      }
      return { id: item.id, basis: item.basis, source: item.source, rawArea,
        geometry: { level, id, path, frame: plan!.frame, source: geometrySource,
          ...(boundary && { review: boundary.source }) } };
    }

    const gross = await measureGross(text, plan, lengths);
    used.add(gross.id);
    const units = [];
    for (const unit of plan.units) {
      const core = unit.parts.filter(part => part?.basis !== 'balcony-perimeter' && part?.basis !== 'balcony-eligible-footprint');
      const centerline = core.some(part => part?.basis === 'unit-wall-centerline');
      requireEvidence(centerline ? core.every(part => part?.basis === 'unit-wall-centerline')
        : core.some(part => part?.basis === 'unit-usable') && core.some(part => part?.basis === 'unit-wall-share') &&
          core.every(part => part?.basis === 'unit-usable' || part?.basis === 'unit-wall-share'),
      'conflict', unit.id, '套界中心线法与净使用面积加墙体分项法只能择一。分项法须同时列出使用和墙体面积。');
      const parts = [];
      for (const part of unit.parts) {
        let factor = 1;
        if (part.basis === 'balcony-perimeter' || part.basis === 'balcony-eligible-footprint') {
          requireEvidence(part.treatment === 'excluded' || (part.basis === 'balcony-perimeter' && part.treatment === 'enclosed') ||
            (part.basis === 'balcony-eligible-footprint' && part.treatment === 'open-eligible'),
          'needs-review', part.id, '阳台须确认封闭全计、不封闭合资格投影半计或不计入。');
          factor = part.treatment === 'excluded' ? 0 : part.treatment === 'open-eligible' ? 0.5 : 1;
        } else requireEvidence(part.treatment === undefined, 'conflict', part.id, '阳台计入方式不能用于非阳台分项。');
        const measured = await measure(part, ['unit-wall-centerline', 'unit-usable', 'unit-wall-share',
          'balcony-perimeter', 'balcony-eligible-footprint'], unit.id);
        parts.push({ ...measured, treatment: part.treatment, factor, countedArea: measured.rawArea * factor });
      }
      const values = parts.map(part => part.countedArea);
      const adopted = cents(values);
      requireEvidence(adopted > 0n, 'conflict', unit.id, '套内建筑面积取位后须为正。');
      units.push({ id: unit.id, ownershipSource: unit.ownershipSource, parts, adopted, raw: decimalSum(values).raw,
        ...(byEntrance && { entranceId: unit.entranceId }) });
    }
    const deductions = [];
    for (const item of plan.deductions) {
      requireEvidence(item?.kind === 'independent-use' || item?.kind === 'non-allocatable',
        'needs-review', 'deductions', '扣除项须有已确认的独立使用或不分摊分类。');
      deductions.push({ ...await measure(item, ['deduction'], 'deductions'), kind: item.kind });
    }
    const common = [];
    for (const item of plan.common.parts) common.push(await measure(item, ['common-wall-centerline', 'outer-half-wall'], 'common'));
    if (plan.commonFloorCoverage !== undefined) {
      const levelCsv = await text('global/level.csv');
      requireEvidence(levelCsv, 'missing-data', 'global/level.csv', '缺少共有分项所用的模型楼层表。');
      const coverage = plan.commonFloorCoverage;
      requireEvidence(coverage?.modelRevision === modelRevision && coverage?.buildingId === plan.building.id,
        'conflict', 'commonFloorCoverage', '层次核对资料须匹配专项草稿的物理幢与模型版本。');
      commonFloorReconciliation = inspectPropertyFloorCoverage(coverage, {
        buildingId: plan.building.id, modelRevision: plan.modelRevision, levels: readLevelElevations(levelCsv), common,
      });
      const pending = commonFloorReconciliation.rows.find(row => row.diagnostics.length);
      if (pending) throw new EvidenceError('conflict', 'commonPartId' in pending && pending.commonPartId || pending.id, pending.diagnostics[0]);
    }
    if (plan.specialUseLedger !== undefined) {
      specialUseReconciliation = inspectPropertySpecialUseLedger(plan.specialUseLedger, {
        parcelId: plan.building.parcelId, buildingId: plan.building.id, grossM2: gross.rawArea,
        parts: [
          ...units.flatMap(unit => unit.parts.map(part => ({
            id: part.id, role: 'unit-private' as const, unitId: unit.id, areaM2: part.countedArea,
          }))),
          ...deductions.map(part => ({ id: part.id, role: part.kind, areaM2: part.rawArea })),
          ...common.map(part => ({ id: part.id, role: 'allocatable-common' as const, areaM2: part.rawArea })),
        ],
      });
      const issue = specialUseReconciliation.diagnostics[0];
      if (issue) throw new EvidenceError('conflict', issue.field, issue.message);
    }
    if (reviewedRoomDatums.size && 'areaPlan' in gross && gross.areaPlan) {
      const grossLevels = new Set(gross.areaPlan.parts.map(part => part.levelId));
      requireEvidence(grossLevels.size === reviewedRoomDatums.size && [...reviewedRoomDatums.values()].every(level => grossLevels.has(level)),
        'conflict', 'gross.revitAreaPlan', 'Revit 幢总量采用的自然层，须与草稿房间台账的自然层一致。');
    }
    const rawInputs = [gross.rawArea, ...units.flatMap(unit => unit.parts.map(part => -part.countedArea)),
      ...deductions.map(item => -item.rawArea)];
    const rawShared = decimalSum(rawInputs).raw;
    const commonValues = common.map(item => item.rawArea);
    const ledger = cents(commonValues);
    const balance = cents(rawInputs);
    const adoptedGross = cents([gross.rawArea]);
    const deductionAreas = deductions.map(item => item.rawArea);
    const adoptedDeductions = cents(deductionAreas);
    const denominator = units.reduce((sum, unit) => sum + unit.adopted, 0n);
    const shared = adoptedGross - adoptedDeductions - denominator;
    const ledgerRaw = decimalSum(commonValues).raw;
    commonBalanceEvidence = {
      parcelId: plan.building.parcelId,
      buildingId: plan.building.id,
      rawDifferenceM2: decimalSum([...rawInputs, ...commonValues.map(value => -value)]).raw,
      displayedDifferenceM2: squareMetres(balance - ledger),
      adoptedDifferenceM2: squareMetres(shared - ledger),
      deficit: rawShared < 0 || shared < 0n,
      totals: [
        { label: 'gross', rawM2: gross.rawArea, roundedM2: squareMetres(adoptedGross) },
        { label: 'units', rawM2: decimalSum(units.flatMap(unit => unit.parts.map(part => part.countedArea))).raw,
          roundedM2: squareMetres(denominator) },
        { label: 'deductions', rawM2: decimalSum(deductionAreas).raw, roundedM2: squareMetres(adoptedDeductions) },
        { label: 'balance', rawM2: rawShared, roundedM2: squareMetres(balance) },
        { label: 'common', rawM2: ledgerRaw, roundedM2: squareMetres(ledger) },
      ],
      items: [
        { kind: 'gross', id: gross.id, source: gross.source, rawM2: gross.rawArea },
        ...units.flatMap(unit => unit.parts.map(part => ({
          kind: 'unit' as const, id: part.id, unitId: unit.id, source: part.source, rawM2: part.countedArea,
        }))),
        ...deductions.map(part => ({ kind: part.kind, id: part.id, source: part.source, rawM2: part.rawArea })),
        ...common.map(part => ({ kind: 'common' as const, id: part.id, source: part.source, rawM2: part.rawArea })),
      ],
    };
    requireEvidence(rawShared >= 0, 'conflict', 'common', '独立幢总量扣除套内和独立空间后为负值。');
    requireEvidence(balance === ledger, 'conflict', 'common',
      `独立幢总量差额为 ${squareMetres(balance).toFixed(2)} m²，共有台账为 ${squareMetres(ledger).toFixed(2)} m²，` +
      `差额减台账为 ${squareMetres(balance - ledger).toFixed(2)} m²。`);
    requireEvidence(shared >= 0n, 'conflict', 'gross', '取位后的幢总量小于套内及扣除项之和。');
    const tiers = tiered ? calculatePropertyTiers(plan.common.groups, units, common, shared, byEntrance) : null;
    const locals = localEqual ? calculateLocalResidentialAllocation(plan.common.localEqual, units, common, shared) : null;
    const surveyVerification = inspectPropertySurveyTolerance(plan.surveyChecks, plan.building.id, unitIds);
    let parcelTransfer: ReturnType<typeof calculateParcelUnitTransfer> | undefined;
    if (plan.parcelTransfer !== undefined) {
      try {
        parcelTransfer = calculateParcelUnitTransfer(plan.parcelTransfer, {
          parcelId: plan.building.parcelId, buildingId: plan.building.id, modelRevision: plan.modelRevision,
        }, units, new Set(common.map(part => part.id)));
      } catch (error) {
        throw new EvidenceError('conflict', 'parcelTransfer', error instanceof Error ? error.message : '跨幢转入份额无法复算。');
      }
    }
    return { status: 'bound' as const, contract, plan, units, common, deductions, gross, tiers, locals, surveyVerification, lengths,
      publishedComparison, unitIds, specialUseReconciliation, commonFloorReconciliation, serviceScopeVerification,
      adoptedGross, adoptedDeductions, denominator, shared, rawShared, ledger, ledgerRaw, commonBalanceEvidence, parcelTransfer };
  } catch (error) {
    const diagnostic = error instanceof EvidenceError ? error : error instanceof RevitAreaPlanError
      ? new EvidenceError(error.kind, 'gross.revitAreaPlan', error.message) : error instanceof PropertyTierError || error instanceof LocalResidentialError
      ? new EvidenceError(error.kind, error.field, error.message) : new EvidenceError('invalid', PROPERTY_AREA_PATH,
      error instanceof Error ? error.message : '无法读取或复算测算证据。');
    return { ...contract, modelRevision, status: 'input-incomplete' as const, ...(publishedComparison && { publishedComparison }),
      ...(specialUseReconciliation && { specialUseReconciliation }),
      ...(commonFloorReconciliation && { commonFloorReconciliation }),
      ...(commonBalanceEvidence && { commonBalanceEvidence }),
      ...(serviceScopeVerification && { serviceScopeVerification }),
      diagnostics: [{ kind: diagnostic.kind, field: diagnostic.field, message: diagnostic.message }] };
  }
}

/** Check the evidence and reconciliation without approving it or producing allocations. */
export async function inspectShanghaiPropertyArea(text: TextReader, planText?: string) {
  const binding = await bindShanghaiPropertyArea(text, planText);
  if (binding.status === 'input-incomplete') return binding;
  const { plan, units, contract, tiers, locals, surveyVerification, publishedComparison, specialUseReconciliation,
    commonFloorReconciliation, serviceScopeVerification } = binding;
  return { ...contract, status: 'ready-for-review' as const, modelRevision: plan.modelRevision,
    buildingId: plan.building.id, unitCount: units.length, hasReviewSource: hasText(plan.review?.source),
    commonBalanceEvidence: binding.commonBalanceEvidence,
    ...(tiers && { tierCount: tiers.pools.length }), ...(locals && { localEqualCount: locals.pools.length }),
    ...(surveyVerification && { surveyVerification }), ...(publishedComparison && { publishedComparison }),
    ...(specialUseReconciliation && { specialUseReconciliation }), ...(commonFloorReconciliation && { commonFloorReconciliation }),
    ...(serviceScopeVerification && { serviceScopeVerification }),
    ...(binding.parcelTransfer && { parcelTransfer: binding.parcelTransfer.details }) };
}

/** Run the reviewed single-building plan without changing BIMDown evidence. */
export async function executeShanghaiPropertyArea(text: TextReader, planText?: string, userConfirmed = true) {
  const binding = await bindShanghaiPropertyArea(text, planText, { confirmed: userConfirmed });
  if (binding.status === 'input-incomplete') return binding;
  const { contract, plan, units, gross, common, deductions, adoptedGross, adoptedDeductions, denominator,
    shared, rawShared, ledger, ledgerRaw, tiers, locals, surveyVerification, lengths, specialUseReconciliation, commonFloorReconciliation,
    serviceScopeVerification, parcelTransfer } = binding;
  let distributed = 0n;
  const rows = units.map(({ adopted, raw, ...unit }) => {
    const quota = shared * adopted;
    const scoped = tiers?.rows.get(unit.id);
    const local = locals?.rows.get(unit.id);
    const rawShare = scoped?.rawShare ?? local?.rawShare ?? Number(quota) / Number(denominator) / 100;
    const share = scoped?.share ?? local?.share ?? halfUp(quota, denominator);
    const incoming = parcelTransfer?.totals.get(unit.id) ?? 0n;
    distributed += share;
    return { ...unit, internalAreaRaw: raw, internalArea: squareMetres(adopted),
      sharedAreaRaw: rawShare + squareMetres(incoming), sharedArea: squareMetres(share + incoming),
      totalAreaRaw: squareMetres(adopted + incoming) + rawShare, totalArea: squareMetres(adopted + share + incoming),
      ...(parcelTransfer && { buildingSharedArea: squareMetres(share), parcelSharedArea: squareMetres(incoming) }),
      ...(scoped && { allocation: { groupIds: scoped.groupIds, coefficient: scoped.coefficient } }),
      ...(local && { localAllocation: { groupIds: local.localGroupIds, localRawM2: local.localRawM2, wholeBuildingRawM2: local.wholeRawM2 } }) };
  });
  const publishedComparison = comparePublishedPropertyResults(plan.publishedResults, plan.building.id, binding.unitIds,
    rows.map(row => ({ ...row, coefficient: (!parcelTransfer ? row.allocation?.coefficient : undefined) ?? row.sharedAreaRaw / row.internalArea })));
  return { ...contract, status: 'success' as const, modelRevision: plan.modelRevision, plan,
    units: rows, common, deductions, gross,
    commonBalanceEvidence: binding.commonBalanceEvidence,
    ...(tiers && { tieredPools: tiers.pools, tieredRawDistributedM2: tiers.rawSum }),
    ...(locals && { localEqualPools: locals.pools, localEqualRawDistributedM2: locals.rawSum,
      localEqualTotalM2: locals.localTotalM2, wholeBuildingPool: locals.wholeBuilding }),
    ...(surveyVerification && { surveyVerification }),
    ...(publishedComparison && { publishedComparison }),
    ...(specialUseReconciliation && { specialUseReconciliation }),
    ...(commonFloorReconciliation && { commonFloorReconciliation }),
    ...(serviceScopeVerification && { serviceScopeVerification }),
    ...(parcelTransfer && { parcelTransfer: parcelTransfer.details }),
    ...(lengths && { boundaryLengths: { ruleSource: BOUNDARY_LENGTH_RULE, method: 'xy-coordinate-distance',
      unit: 'm' as const, incrementM: 0.01, items: lengths } }),
    reconciliation: { adoptedGross: squareMetres(adoptedGross), adoptedDeductions: squareMetres(adoptedDeductions),
      denominator: squareMetres(denominator), rawShared, shared: squareMetres(shared),
      ledgerRaw, ledgerAdopted: squareMetres(ledger),
      ledgerRoundingDifference: squareMetres(shared - ledger), coefficient: tiers || locals ? null : Number(shared) / Number(denominator),
      distributed: squareMetres(distributed), reportRoundingDifference: squareMetres(distributed - shared) } };
}
