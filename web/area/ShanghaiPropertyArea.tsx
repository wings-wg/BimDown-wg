import { useEffect, useMemo, useRef, useState } from 'react';
import { useDataSource, useEditorState } from 'bimdown-editor';
import { executeShanghaiPropertyArea, inspectShanghaiDraftSurvey, inspectShanghaiPropertyArea, isShanghaiPropertyProfile,
  isShanghaiTieredProfile, PROPERTY_AREA_PATH, SHANGHAI_PROFILE, SHANGHAI_ENTRANCE_PROFILE,
  SHANGHAI_TIERED_PROFILE, SHANGHAI_LOCAL_PROFILE, type ShanghaiPropertyPlan } from './core/shanghai-property.js';
import { PROPERTY_TIERS, RESIDENTIAL_ENTRANCE_TIERS, type PropertyTierGroup } from './core/tiered-property-allocation.js';
import { inspectPropertyModelEvidence, type PropertyModelEvidence } from './core/property-model-evidence.js';
import type { WorkspaceCommandRequest } from './editor-commands.js';
import { PropertyBoundaryReview } from './PropertyBoundaryReview.tsx';
import { PropertyBuildingLedger } from './PropertyBuildingLedger.tsx';
import { RevitAreaPlanReview } from './RevitAreaPlanReview.tsx';
import { PropertyLocalReview, localSpaceLabels } from './PropertyLocalReview.tsx';
import { PropertySurveyResult, PropertySurveyReview } from './PropertySurveyReview.tsx';
import { PropertySpecialUsePanel } from './PropertySpecialUsePanel.tsx';
import { PropertyProjectSummaryPanel } from './PropertyProjectSummaryPanel.tsx';
import { comparePropertyBalances } from './core/property-balance-comparison.js';
import { propertySurveyScope, readSurveyProjectName, renderPropertySurveyDraft } from './core/property-survey-draft.js';
import { inspectSurveyAttachments, SURVEY_ATTACHMENTS_PATH } from './core/property-survey-attachments.js';
import { PropertySurveyAttachments, surveyAttachmentDigest } from './PropertySurveyAttachments.tsx';
import { PropertyMeasurementImport } from './PropertyMeasurementImport.tsx';
import { ParcelSurveyAssembly } from './ParcelSurveyAssembly.tsx';
import { ParcelAllocationPanel } from './ParcelAllocationPanel.tsx';
import { packagePropertySurvey } from './core/property-survey-bundle.js';
import { PropertySurveyHistory } from './PropertySurveyHistory.tsx';
import { capturePropertySurveyReplay } from './core/property-survey-replay.js';
import type { comparePublishedPropertyResults } from './core/property-published-results.js';
import { measureRevitGrossAreas, REVIT_AREA_PLANS_PATH, type RevitGrossAreaSelection } from './core/revit-area-plans.js';

type Result = Awaited<ReturnType<typeof executeShanghaiPropertyArea>>;
type Readiness = Awaited<ReturnType<typeof inspectShanghaiPropertyArea>>;
type BoundaryLengths = NonNullable<Extract<Result, { status: 'success' }>['boundaryLengths']>;
const tierLabels = { local: '局部', 'within-floor': '层内', 'partial-floors': '部分层',
  'function-zone': '功能区', 'between-zones': '功能区间', entrance: '门栋', 'whole-building': '全幢' };
const area = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const openingLabels: Record<PropertyModelEvidence['levels'][number]['openings'][number]['status'], string> = {
  'hosted-cut': '按宿主投影扣除',
  'already-in-host-hole': '原板轮廓已留洞',
  'partially-in-host': '仅部分落在宿主有效面内',
  'outside-host': '洞口位于宿主轮廓外',
  'unresolved-host': '无法唯一确认同层宿主',
  'cross-level-shaft': '待审核跨层洞口或井道',
  'missing-geometry': '缺洞口轮廓',
  'geometry-error': '洞口几何无效或叠置失败',
};
const diagnosticLabels: Record<string, string> = {
  ...openingLabels,
  'missing-model-revision': '缺工程导出版本',
  'engineering-revision-mismatch': '工程观测与导出版本不匹配',
  'unscoped-railing': '护栏缺少楼层绑定',
  'duplicate-railing-observation': '护栏路径观测重复',
  'invalid-railing-observation': '护栏路径观测格式或单位无效',
  'missing-railing-observation': '缺少本版本护栏路径观测',
  'invalid-engineering-evidence': '工程观测文件无效',
  'duplicate-surface-observation': '同一构件的实体面观测重复',
  'invalid-physical-surfaces': '实体面坐标、标高或来源无效',
  'missing-wall-sides': '该表存在缺少本版本实体侧面观测的墙',
  'duplicate-wall-side-observation': '同一墙的实体侧面观测重复',
  'invalid-wall-sides': '墙实体侧面坐标、标高或来源无效',
  'missing-column-faces': '该表存在缺少本版本水平实体面观测的柱',
  'duplicate-column-face-observation': '同一柱的水平实体面观测重复',
  'invalid-column-faces': '柱水平实体面的坐标、朝向、标高或来源无效',
  'missing-id': '缺对象编号',
  'duplicate-id': '文件内对象编号重复',
  'invalid-feature-collection': '轮廓文件无效',
  'invalid-elevation': '缺有效标高',
  'missing-surface-polygon': '板或屋面缺轮廓',
  'missing-surface-row': '板或屋面轮廓缺关联属性',
  'invalid-surface-polygon': '板或屋面轮廓无效',
  'surface-overlay-failed': '板或屋面投影叠置失败',
  'no-surface-polygons': '缺可用板或屋面轮廓',
  'orphan-room-outline': '轮廓缺对应房间记录',
  'invalid-room-boundary-line': '房间边界线无效',
  'unscoped-global-wall': '全局墙缺可核对的竖向范围',
  'no-space-rows': '缺房间表记录',
  'no-space-outlines': '缺可用房间轮廓',
};
const roomBasisLabels = {
  'wall-centerline': '墙中心线', 'revit-room-finish': 'Revit 房间完成面', 'unknown-saved-boundary': '已保存轮廓，边界口径待核',
};
const roomIssueLabels: Record<string, string> = {
  'invalid-or-redundant-saved-outline': '已保存轮廓无效、重复或标记为冗余',
  'seed-outside-saved-outline': '定位点落在已保存轮廓之外',
  'invalid-room-seed': '缺有效定位点',
  'no-room-boundary-walls': '缺可用墙线或房间分隔线',
  'shared-room-face': '多个房间落在同一闭合区域',
  'unbounded-room': '定位点周边墙线未闭合',
  'nested-room-face': '墙线存在内圈，需核对洞口边界',
  'invalid-derived-room-outline': '无法生成有效单一轮廓',
  'overlapping-room-outlines': '与其他房间存在正面积重叠',
  'room-overlap-check-failed': '无法完成房间轮廓重叠校核',
};
const candidateInput = /^(global\/level\.csv|engineering_evidence\.json|[^/]+\/(slab|structure_slab|roof|opening|space|wall|structure_wall|curtain_wall|column|structure_column|room_separator)\.(csv|geojson))$/;
const displayArea = (value: number | null) => value === null ? '待补' : area.format(value);
function download(name: string, value: BlobPart, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([value], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Locate = (level: string, id?: string) => void;
type PhysicalSurfaces = NonNullable<PropertyModelEvidence['levels'][number]['surfaces'][number]['physicalSurfaces']>;
type WallSideCandidates = PropertyModelEvidence['globalWallSides'];
const elevation = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
const faceLabels = { horizontal: '水平面', vertical: '垂直面', inclined: '倾斜面', nonplanar: '非平面' };

function SurfaceSideView({ label, side }: { label: string; side: PhysicalSurfaces['top'] }) {
  return <div>
    <strong>{label} · {side.faces.length} 个面</strong>
    {side.status === 'unavailable' ? ' · 未取得几何' : side.status === 'partial' ? ' · 提取不完整' : ''}
    <ul>{side.faces.map((face, i) => <li key={i}>
      {face.kind === 'horizontal' ? `水平面标高 ${elevation.format(face.horizontalElevationM!)} m`
        : `${faceLabels[face.kind]}边界标高 ${elevation.format(face.minBoundaryZM)} 至 ${elevation.format(face.maxBoundaryZM)} m`}
      {' · '}{face.boundaryLoopCount} 个边界环
    </li>)}</ul>
    {side.diagnostics.map((diagnostic, i) => <p key={i}><small>{diagnostic}</small></p>)}
  </div>;
}

function PhysicalSurfaceView({ surfaces }: { surfaces: PhysicalSurfaces }) {
  return <details>
    <summary>Revit 实体顶底面（待复核）</summary>
    <p>标高以 Revit 宿主内部坐标为基准。斜面和曲面只显示已导出边界点的高程范围。</p>
    <SurfaceSideView label="顶面" side={surfaces.top} />
    <SurfaceSideView label="底面" side={surfaces.bottom} />
    <small>{surfaces.path} · {surfaces.source}</small>
  </details>;
}

function WallSidesView({ walls, objectLink }: {
  walls: WallSideCandidates; objectLink?: (id: string, label: string) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!walls.length) return null;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{objectLink ? '本层墙体' : '全局墙体（无楼层绑定）'}实体侧面候选（{walls.length}）</summary>
    {open && <>
      <p>内外侧按 Revit 墙体定义，标高以宿主内部坐标为基准。建筑外围和产权边界待复核。</p>
      <ul>{walls.map(({ table, id, observation }) => <li key={`${table}/${id}`}>
        <details>
          <summary>{table} · {id} · 外侧 {observation.exterior.faces.length} 面 · 内侧 {observation.interior.faces.length} 面</summary>
          {objectLink?.(id, '定位墙体')}
          <SurfaceSideView label="墙体外侧" side={observation.exterior} />
          <SurfaceSideView label="墙体内侧" side={observation.interior} />
          <small>{[observation.wallKind, observation.wallFunction, observation.path, observation.source].filter(Boolean).join(' · ')}</small>
        </details>
      </li>)}</ul>
    </>}
  </details>;
}

function ColumnFacesView({ columns, objectLink }: {
  columns: PropertyModelEvidence['globalColumnFaces']; objectLink?: (id: string, label: string) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!columns.length) return null;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{objectLink ? '本层柱' : '全局柱（无楼层绑定）'}水平实体面候选（{columns.length}）</summary>
    {open && <>
      <p>每个面保留自己的标高和边界环。测算标高处的柱截面需另行复核。</p>
      <ul>{columns.map(({ table, id, observation }) => <li key={`${table}/${id}`}>
        <details>
          <summary>{table} · {id} · 朝上 {observation.upward.faces.length} 面 · 朝下 {observation.downward.faces.length} 面</summary>
          {objectLink?.(id, '定位柱')}
          <SurfaceSideView label="朝上水平面" side={observation.upward} />
          <SurfaceSideView label="朝下水平面" side={observation.downward} />
          <small>{observation.path} · {observation.source}</small>
        </details>
      </li>)}</ul>
    </>}
  </details>;
}

function ModelEvidenceView({ evidence, locate, currentLevel, active, configText, draftText, onDraft }: {
  evidence: PropertyModelEvidence; locate: Locate; currentLevel: string; active: boolean; configText: string;
  draftText: string; onDraft: (value: string) => void;
}) {
  const [levelId, selectLevel] = useState(currentLevel);
  const [reviewRevision, setReviewRevision] = useState(0);
  const level = evidence.levels.find(item => item.id === levelId) ?? evidence.levels[0];
  const issues = [...evidence.diagnostics, ...level.diagnostics];
  const floorsWithRooms = evidence.levels.filter(item => item.rooms.rowCount > 0).length;
  const floorsWithOutlines = evidence.levels.filter(item => item.rooms.outlineIds.length + item.rooms.derivedOutlineIds.length > 0).length;
  const ids = [...level.surfaces.map(item => item.id), ...level.openings.map(item => item.ref.id),
    ...level.rooms.items.map(item => item.id), ...level.railings.map(item => item.id),
    ...level.wallSides.map(item => item.id), ...level.columnFaces.map(item => item.id)];
  const objectLink = (id: string, label: string) => ids.indexOf(id) === ids.lastIndexOf(id)
    ? <button type="button" onClick={() => locate(level.id, id)}>{label}</button>
    : <strong>{label}</strong>;
  return <section aria-label="模型候选证据">
    <p>{evidence.levels.length} 个标高层 · {floorsWithRooms} 层有房间记录 · {floorsWithOutlines} 层有房间轮廓</p>
    <p>板面投影和房间几何面积供边界复核。自然层、产权套界及共有受益户仍需确认。</p>
    <div className="area-actions">
      <label>候选证据楼层<select value={level.id} onChange={event => selectLevel(event.target.value)}>
        {evidence.levels.map(item => <option key={item.id} value={item.id}>{item.name} · {item.elevationM === null ? '待核标高' : `${item.elevationM} m`}</option>)}
      </select></label>
      <button type="button" onClick={() => locate(level.id)}>定位楼层</button>
    </div>
    <dl>
      <dt>板面合并投影（m²）</dt><dd>{displayArea(level.projectedAreaM2)}</dd>
      <dt>扣除有宿主洞口后的投影（m²）</dt><dd>{displayArea(level.netProjectionM2)}</dd>
      <dt>房间轮廓候选</dt><dd>已保存 {level.rooms.outlineIds.length} · 由定位点推导 {level.rooms.derivedOutlineIds.length} · 待核 {level.rooms.needsReviewCount}</dd>
    </dl>
    <PropertyBoundaryReview key={level.id} evidence={evidence} level={level} configText={configText}
      active={active} locate={locate} download={download} onSaved={() => setReviewRevision(value => value + 1)} />
    <PropertyBuildingLedger evidence={evidence} configText={configText} revision={reviewRevision} download={download}
      draftText={draftText} onDraft={onDraft}
      locate={(id, room) => { selectLevel(id); locate(id, room); }} />
    {!level.rooms.rowCount && <p>可从 Revit 补导房间及轮廓，或在网页自动创建房间。</p>}
    {!!level.rooms.items.length && <details><summary>逐间查看面积与边界（{level.rooms.rowCount}）</summary>
      <ul className="area-room-preview">
        {level.rooms.items.map(item => <li key={item.id}>
          {objectLink(item.id, `${item.name} · ${item.id}`)}{' '}
          {item.areaM2 === null ? `待核 · ${roomIssueLabels[item.issue ?? ''] ?? item.issue}`
            : `${displayArea(item.areaM2)} m² · ${item.basis ? roomBasisLabels[item.basis] : ''}`}
        </li>)}
      </ul>
    </details>}
    {level.roleHint && <p>楼层用途线索 {level.roleHint === 'roof-datum-by-name' ? '名称含屋顶' : level.roleHint}，请复核自然层归属。</p>}
    {!!level.sameElevationLevelIds.length && <p>同一标高另有 {level.sameElevationLevelIds.join('、')}，请复核重复计量。</p>}
    {!!level.surfaces.length && <details><summary>板或屋面来源（{level.surfaces.length}）</summary><ul>
      {level.surfaces.map(item => <li key={`${item.table}/${item.id}`}>
        {objectLink(item.id, `${item.table} · ${item.id}`)}{' '}
        {area.format(item.polygonAreaM2)} m² <small>{item.path}</small>
        {item.physicalSurfaces && <PhysicalSurfaceView surfaces={item.physicalSurfaces} />}
      </li>)}
    </ul></details>}
    <WallSidesView key={`walls/${level.id}`} walls={level.wallSides} objectLink={objectLink} />
    <WallSidesView walls={evidence.globalWallSides} />
    <ColumnFacesView key={`columns/${level.id}`} columns={level.columnFaces} objectLink={objectLink} />
    <ColumnFacesView columns={evidence.globalColumnFaces} />
    {!!level.railings.length && <details><summary>护栏路径候选（{level.railings.length}）</summary>
      <p>路径供定位。护栏用途、边侧及覆盖范围待复核。</p><ul>
        {level.railings.map(item => <li key={item.id}>
          {objectLink(item.id, item.id)}{' '}
          {item.observation ? <>
            {item.observation.availability === 'unavailable' ? '路径缺失' : `${item.observation.segmentCount} 段路径`}
            {item.observation.availability === 'partial' && ' · 提取不完整'}
            {item.observation.tessellatedSegments > 0 && ` · ${item.observation.tessellatedSegments} 段离散采样`}
            {item.observation.hostClass && ` · 宿主 ${item.observation.hostClass}`}
            {' '}<small>{item.observation.path}</small>
          </> : '缺少有效的 Revit 路径观测'}
        </li>)}
      </ul></details>}
    {!!level.openings.length && <details><summary>洞口来源（{level.openings.length}）</summary><ul>
      {level.openings.map(item => <li key={item.ref.id}>
        {objectLink(item.ref.id, item.ref.id)}{' '}
        {openingLabels[item.status]}{item.host && ` · ${item.host.table}/${item.host.id}`}
      </li>)}
    </ul></details>}
    {!!issues.length && <ul aria-label="候选证据待核项">
      {issues.map((item, i) => <li key={`${item.path}/${item.id ?? ''}/${item.code}/${i}`}>
        {diagnosticLabels[item.code] ?? item.code} <small>{item.path}{item.id && ` · ${item.id}`}</small>
      </li>)}
    </ul>}
    <button type="button" onClick={() => download('property-model-evidence.json', JSON.stringify(evidence, null, 2))}>下载模型候选证据</button>
  </section>;
}

function PropertyTierReview({ plan, busy, onDraft }: {
  plan: ShanghaiPropertyPlan; busy: boolean; onDraft: (text: string) => void;
}) {
  const groups = plan.common?.groups;
  if (!Array.isArray(groups) || !groups.length)
    return <p>从整幢台账带入共用分项，或在专项证据中填写分级范围。</p>;
  if (groups.some(group => !group || !Array.isArray(group.beneficiaryUnitIds) || !Array.isArray(group.partIds))) return null;
  const byEntrance = plan.profile === SHANGHAI_ENTRANCE_PROFILE;
  const tiers: readonly NonNullable<PropertyTierGroup['tier']>[] = byEntrance ? RESIDENTIAL_ENTRANCE_TIERS : PROPERTY_TIERS;
  const units = Array.isArray(plan.units) ? plan.units.filter(unit => unit && typeof unit.id === 'string') : [];
  const entranceIds = [...new Set(units.flatMap(unit => unit.entranceId ? [unit.entranceId] : []))].sort();
  const save = (updated: ShanghaiPropertyPlan) => onDraft(JSON.stringify({
    ...updated, review: { ...updated.review, confirmed: false },
  }, null, 2));
  const update = (id: string, patch: Partial<PropertyTierGroup>) =>
    save({ ...plan,
      common: { ...plan.common, groups: groups.map(group => group.id === id ? { ...group, ...patch } : group) },
    });
  return <details>
    <summary>复核共有分级（{groups.length} 个范围）</summary>
    {byEntrance && <details>
      <summary>复核权属单元与门栋</summary>
      <fieldset disabled={busy}>
        <label>门栋户清单依据<input value={plan.building?.entranceRosterSource ?? ''} onChange={event =>
          save({ ...plan, building: { ...plan.building, entranceRosterSource: event.target.value } })} /></label>
        {units.map(unit => <label key={unit.id}>{unit.id} 所属门栋<input value={unit.entranceId ?? ''} onChange={event => {
          const entranceId = event.target.value;
          save({ ...plan, units: plan.units.map(row => row?.id === unit.id ? { ...row, entranceId } : row) });
        }} /></label>)}
      </fieldset>
    </details>}
    {groups.map(group => {
      const rank = tiers.findIndex(tier => tier === group.tier);
      const parents = groups.filter(parent => parent !== group && rank >= 0 &&
        tiers.findIndex(tier => tier === parent.tier) > rank &&
        group.beneficiaryUnitIds.every(id => parent.beneficiaryUnitIds.includes(id)));
      const scopeReview = group.serviceScopeReview;
      const reviewedIds = Array.isArray(scopeReview?.beneficiaryUnitIds) ? scopeReview.beneficiaryUnitIds : [];
      const staleScope = scopeReview && (scopeReview.reference !== group.serviceScopeRef ||
        scopeReview.buildingId !== plan.building?.id || scopeReview.modelRevision !== plan.modelRevision);
      return <fieldset key={group.id} disabled={busy}>
        <legend>{group.tier === 'whole-building' ? '全幢' : group.id}</legend>
        <p>受益单元 {group.beneficiaryUnitIds.join('、')} · {group.partIds.length} 个分项</p>
        {group.tier !== 'whole-building' && <>
          <label>分摊级别<select value={group.tier ?? ''} onChange={event =>
            update(group.id, { tier: tiers.find(tier => tier === event.target.value) ?? null, parentId: null })}>
            <option value="">选择级别</option>
            {tiers.filter(tier => tier !== 'whole-building').map(tier =>
              <option key={tier} value={tier}>{tierLabels[tier]}</option>)}
          </select></label>
          <label>上级共有范围<select value={group.parentId ?? ''} onChange={event => update(group.id, { parentId: event.target.value || null })}>
            <option value="">选择上级</option>
            {parents.map(parent => <option key={parent.id} value={parent.id}>{parent.id}</option>)}
          </select></label>
        </>}
        {group.tier === 'entrance' && <label>服务门栋<select value={group.entranceId ?? ''} onChange={event =>
          update(group.id, { entranceId: event.target.value || undefined })}>
          <option value="">选择门栋</option>
          {entranceIds.map(id => <option key={id} value={id}>{id}</option>)}
        </select></label>}
        <label>服务对象原始引用<input value={group.serviceScopeRef ?? ''} onChange={event =>
          update(group.id, { serviceScopeRef: event.target.value || undefined })} /></label>
        {typeof group.serviceScopeRef === 'string' && group.serviceScopeRef.trim() && plan.building?.id && (!scopeReview || staleScope) && <button type="button" onClick={() =>
          update(group.id, { serviceScopeReview: { reference: group.serviceScopeRef!, buildingId: plan.building.id,
            modelRevision: plan.modelRevision, source: '', beneficiaryUnitIds: [] } })}>
          {staleScope ? '重新复核服务对象' : '添加复核名册'}
        </button>}
        {scopeReview && <>
          <button type="button" onClick={() => update(group.id, { serviceScopeReview: undefined })}>移除复核名册</button>
          <label>服务对象名册来源<input value={scopeReview.source ?? ''} onChange={event =>
            update(group.id, { serviceScopeReview: { ...scopeReview, source: event.target.value } })} /></label>
          <details><summary>选取复核名册中的权属单元（{reviewedIds.length} 户）</summary>
            {units.map(unit => <label key={unit.id}><input type="checkbox" checked={reviewedIds.includes(unit.id)}
              onChange={event => update(group.id, { serviceScopeReview: { ...scopeReview, beneficiaryUnitIds: event.target.checked
                ? [...reviewedIds, unit.id] : reviewedIds.filter(id => id !== unit.id) } })} />{unit.id}</label>)}
          </details>
        </>}
        <label>分级和受益范围依据<input value={group.source ?? ''} onChange={event => update(group.id, { source: event.target.value })} /></label>
      </fieldset>;
    })}
  </details>;
}

function PropertyBalanceComparison({ current, download }: {
  current: unknown; download: (name: string, text: string) => void;
}) {
  const [baseline, setBaseline] = useState<unknown>();
  const [error, setError] = useState('');
  const generation = useRef(0);
  const comparison = useMemo(() => {
    if (baseline === undefined) return undefined;
    try { return { report: comparePropertyBalances(baseline, current) }; }
    catch (issue) { return { error: issue instanceof Error ? issue.message : '无法比较差额报告。' }; }
  }, [baseline, current]);
  return <details>
    <summary>比较前次差额报告</summary>
    <label className="area-file">读取前次差额 JSON<input type="file" accept=".json" onChange={async event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file) return;
      const reading = ++generation.current;
      setBaseline(undefined);
      setError('');
      try {
        if (file.size > 4 * 1024 * 1024) throw new Error('差额报告不能超过 4 MB。');
        const parsed = JSON.parse(await file.text());
        if (reading === generation.current) setBaseline(parsed);
      } catch (issue) {
        if (reading === generation.current) setError(issue instanceof Error ? issue.message : '无法读取差额报告。');
      }
    }} /></label>
    {(error || comparison?.error) && <p role="alert">{error || comparison?.error}</p>}
    {comparison?.report && <>
      <p>原值差由 {comparison.report.rawDifference.beforeM2} m² 变为 {comparison.report.rawDifference.afterM2} m² ·
        变动 {comparison.report.rawDifference.changeM2} m²</p>
      <ul>{comparison.report.changes.map(row => <li key={row.id}>
        {row.id} · {({ added: '新增', removed: '移除', modified: '修改' })[row.change]} ·
        对差额的影响 {row.rawDifferenceImpactM2} m²
        <small>{row.before && `原值 ${row.before.rawM2} m² · ${row.before.source}`}</small>
        <small>{row.after && `当前 ${row.after.rawM2} m² · ${row.after.source}`}</small>
      </li>)}</ul>
      <button type="button" onClick={() => download('common-balance-comparison.json', JSON.stringify(comparison.report, null, 2))}>下载差额比较</button>
    </>}
  </details>;
}

function PropertyBoundaryLengthsView({ lengths }: { lengths: BoundaryLengths }) {
  const [selection, setSelection] = useState<number>();
  const index = selection ?? Math.max(0, lengths.items.findIndex(item => item.status === 'measured'));
  const part = lengths.items[index];
  const measured = lengths.items.filter(item => item.status === 'measured').length;
  if (!part) return null;
  return <details>
    <summary>水平边长取位（{measured} 个轮廓 · {lengths.items.length - measured} 项待核）</summary>
    <p>逐段按坐标复算并取至 0.01 m。闭合轮廓仍用于面积计算。{lengths.ruleSource}</p>
    <label>查看分项<select value={index} onChange={event => setSelection(Number(event.target.value))}>
      {lengths.items.map((item, i) => <option value={i} key={i}>{item.partId}
        {item.geometry && ` · ${item.geometry.level}/${item.geometry.id}`}</option>)}
    </select></label>
    <p>{part.source}{part.geometry && ` · ${part.geometry.path} · ${part.geometry.frame}`}</p>
    {part.status === 'unavailable' ? <p>{part.reason === 'area-only' ? '该分项只有核定面积，缺少边长轮廓。'
      : '该轮廓为曲线离散结果，需复核原边长。'}</p> : <table>
      <thead><tr><th>边界段</th><th>原长（m）</th><th>取位值（m）</th><th>取位差（m）</th></tr></thead>
      <tbody>{part.rings.flatMap(ring => ring.segments.map(segment => <tr key={`${ring.ring}/${segment.segment}`}>
        <th>{ring.role === 'outer' ? '外环' : '洞口'} {ring.ring} · 第 {segment.segment} 段</th>
        <td>{Number(segment.rawLengthM.toPrecision(12))}</td>
        <td>{area.format(segment.adoptedLengthM)}
          {segment.status === 'zero-length' ? ' · 重复顶点' : segment.status === 'rounds-to-zero' ? ' · 取位为零' : ''}</td>
        <td>{Number(segment.roundingDifferenceM.toPrecision(10))}</td>
      </tr>))}</tbody>
    </table>}
  </details>;
}

function PropertyPublishedComparison({ comparison }: {
  comparison: NonNullable<ReturnType<typeof comparePublishedPropertyResults>>;
}) {
  const status = { pending: '待核', differences: '有差异', matched: '一致' };
  const figures = (internal: number, shared: number, total: number) =>
    [internal, shared, total].map(value => area.format(value)).join(' / ');
  return <details open>
    <summary>公布成果对账 · {status[comparison.status]}</summary>
    {'source' in comparison && <p>{comparison.source} · {comparison.coverage === 'complete' ? '全幢' : '抽查'}</p>}
    {!comparison.calculationAvailable && <p>逐户复算值待取得，已列出可核对的公布值。</p>}
    {'listedSharedM2' in comparison && <p>已列户分摊合计 {area.format(comparison.listedSharedM2)} m²
      {comparison.ledgerDifferenceM2 !== undefined && ` · 公布共有台账 ${area.format(comparison.publishedLedgerM2!)} m² · 分户合计减台账 ${area.format(comparison.ledgerDifferenceM2)} m²`}</p>}
    {comparison.diagnostics.length > 0 && <ul>{comparison.diagnostics.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
    {comparison.rows.length > 0 && <table><thead><tr>
      <th>权属单元</th><th>公布套内 / 分摊 / 建筑面积（m²）</th><th>复算三项（m²）</th>
      <th>复算减公布（m²）</th><th>公布系数 / 复算系数</th><th>按公布系数推算分摊（m²）</th>
    </tr></thead><tbody>{comparison.rows.map(row => <tr key={row.reference.unitId}>
      <th>{row.reference.unitId}{row.reference.source && <small>{row.reference.source}</small>}</th>
      <td>{figures(row.reference.internalM2, row.reference.sharedM2, row.reference.totalM2)}
        {row.publishedTotalDifferenceM2 !== 0 && <small>公布套内加分摊与建筑面积相差 {area.format(row.publishedTotalDifferenceM2)} m²</small>}</td>
      <td>{row.actual ? figures(row.actual.internalArea, row.actual.sharedArea, row.actual.totalArea) : '待核'}</td>
      <td>{row.delta ? figures(row.delta.internalM2, row.delta.sharedM2, row.delta.totalM2) : '—'}</td>
      <td>{row.reference.coefficient ?? '—'} / {row.actual?.coefficient.toPrecision(12) ?? '—'}
        {row.coefficientMatch === false && <small>同精度下有差异</small>}</td>
      <td>{row.byDisplayedCoefficient ? `${area.format(row.byDisplayedCoefficient.shareM2)}（差 ${area.format(row.byDisplayedCoefficient.differenceM2)}）` : '—'}</td>
    </tr>)}</tbody></table>}
  </details>;
}

export function ShanghaiPropertyArea({ locate, outlineRevision, command, configText, active }: {
  locate: Locate; outlineRevision: number; command?: WorkspaceCommandRequest; configText: string; active: boolean;
}) {
  const ds = useDataSource();
  const { currentLevel, lastMutation, floorWrites } = useEditorState();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState('');
  const parsedDraft = useMemo(() => {
    try {
      return JSON.parse(draft) as ShanghaiPropertyPlan | null;
    } catch { return undefined; }
  }, [draft]);
  const tieredDraft = isShanghaiTieredProfile(parsedDraft?.profile) ? parsedDraft : undefined;
  const localDraft = parsedDraft?.profile === SHANGHAI_LOCAL_PROFILE ? parsedDraft : undefined;
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Result>();
  const [readiness, setReadiness] = useState<Readiness>();
  const [surveyPreview, setSurveyPreview] = useState<Awaited<ReturnType<typeof inspectShanghaiDraftSurvey>>>();
  const [modelEvidence, setModelEvidence] = useState<PropertyModelEvidence>();
  const [error, setError] = useState('');
  const generation = useRef(0);
  const latestSurvey = useRef({ ds, draft, report });
  latestSurvey.current = { ds, draft, report };
  const details = useRef<HTMLDetailsElement>(null);
  const handledCommand = useRef<WorkspaceCommandRequest>(undefined);

  useEffect(() => {
    const keys = [...(lastMutation?.keys ?? []), ...(floorWrites?.writes.at(-1)?.keys ?? [])];
    if (!keys.some(key => /\/(space|wall|structure_wall|curtain_wall|column|structure_column|room_separator|opening|slab|structure_slab|roof|railing)$/.test(key))) return;
    generation.current++;
    setModelEvidence(undefined);
    setBusy(false);
  }, [lastMutation, floorWrites]);

  useEffect(() => {
    generation.current++;
    setModelEvidence(undefined);
    setBusy(false);
  }, [outlineRevision]);

  useEffect(() => {
    generation.current++;
    setDraft('');
    setReviewed(false);
    setReport(undefined);
    setReadiness(undefined);
    setSurveyPreview(undefined);
    setModelEvidence(undefined);
    setError('');
    setBusy(false);
    const stopWatching = ds.watchChanges(path => {
      const reportChanged = path === 'project_metadata.json' || path === PROPERTY_AREA_PATH || path === REVIT_AREA_PLANS_PATH ||
        path === 'global/level.csv' || path.endsWith('/property_boundary.geojson');
      const modelChanged = path === 'project_metadata.json' || path === REVIT_AREA_PLANS_PATH || candidateInput.test(path);
      if (!reportChanged && !modelChanged && path !== SURVEY_ATTACHMENTS_PATH && !path.startsWith('survey_attachments/')) return;
      generation.current++;
      if (reportChanged) {
        setReviewed(false);
        setReport(undefined);
        setReadiness(undefined);
        setSurveyPreview(undefined);
      }
      if (modelChanged) setModelEvidence(undefined);
      setBusy(false);
    });
    return () => { generation.current++; stopWatching(); };
  }, [ds]);

  function edit(text: string) {
    setDraft(text);
    setReviewed(false);
    setReport(undefined);
    setReadiness(undefined);
    setSurveyPreview(undefined);
    setError('');
  }

  async function run(action: (isCurrent: () => boolean) => Promise<void>) {
    if (busy) return;
    const id = ++generation.current;
    const isCurrent = () => id === generation.current;
    setBusy(true);
    setError('');
    try { await action(isCurrent); }
    catch (error) { if (isCurrent()) setError(error instanceof Error ? error.message : String(error)); }
    finally { if (isCurrent()) setBusy(false); }
  }

  const read = (path: string) => ds.fetchText(path);

  async function prepareSurvey(bundle: boolean, freeze = false) {
    const [metadata, register, plan] = await Promise.all([read('project_metadata.json'), read(SURVEY_ATTACHMENTS_PATH),
      draft.trim() || read(PROPERTY_AREA_PATH)]);
    const captured = freeze ? await capturePropertySurveyReplay(report?.status === 'success' ? 'calculate' : 'inspect',
      read, report?.status === 'success' ? JSON.stringify(report.plan) : plan ?? undefined) : undefined;
    const result = captured?.result ?? report ?? readiness ?? await inspectShanghaiPropertyArea(read, plan ?? undefined);
    const scope = propertySurveyScope(result, plan);
    const attachments = await inspectSurveyAttachments(register, scope, async path => ds.fetchBinary?.(path) ?? null,
      surveyAttachmentDigest);
    const html = renderPropertySurveyDraft(result, readSurveyProjectName(metadata),
      { attachments, includeAttachmentLinks: bundle, scope });
    return { html, archive: bundle ? packagePropertySurvey(result, scope, html, attachments, captured?.replay) : undefined };
  }

  function downloadSurvey(bundle: boolean) {
    return run(async current => {
      const { html, archive } = await prepareSurvey(bundle);
      if (!current()) return;
      if (archive) download('property-survey-draft.zip', new Uint8Array(archive).buffer, 'application/zip');
      else download('property-survey-draft.html', html, 'text/html;charset=utf-8');
    });
  }

  async function captureSurvey() {
    const id = generation.current;
    const { archive } = await prepareSurvey(true, true);
    const latest = latestSurvey.current;
    if (generation.current !== id || latest.ds !== ds || latest.draft !== draft || latest.report !== report)
      throw new Error('归档期间专项草稿或模型资料已变化，请重新归档。');
    return archive!;
  }

  function inspectModel() {
    return run(async current => {
      const evidence = await inspectPropertyModelEvidence(read, { centerlineRooms: true });
      if (current()) setModelEvidence(evidence);
    });
  }

  function useRevitAreas(selection: RevitGrossAreaSelection, reviewSource: string) {
    return run(async current => {
      const [text, inventory, levels] = await Promise.all([
        draft.trim() || read(PROPERTY_AREA_PATH), read(REVIT_AREA_PLANS_PATH), read('global/level.csv'),
      ]);
      if (!current()) return;
      if (!text?.trim()) throw new Error('请先新建证据草稿或读取已复核的专项证据。');
      const plan = JSON.parse(text) as ShanghaiPropertyPlan | null;
      if (plan?.version !== 1 || !isShanghaiPropertyProfile(plan.profile) ||
          plan.modelRevision !== modelEvidence?.modelRevision)
        throw new Error('专项草稿须匹配当前模型版本和单幢房产面积方案。');
      measureRevitGrossAreas(inventory, plan.modelRevision, levels, selection);
      edit(JSON.stringify({ ...plan, review: { ...plan.review, confirmed: false },
        gross: { id: plan.gross?.id || 'gross', basis: 'building-perimeter', source: reviewSource, revitAreaPlan: selection },
        ...(Array.isArray(plan.surveyChecks) && { surveyChecks: plan.surveyChecks.map(check =>
          check?.target?.kind === 'building-gross' && check.review ? { ...check, review: { ...check.review, confirmed: false } } : check) }),
      }, null, 2));
    });
  }

  function checkConditions() {
    return run(async current => {
      setReport(undefined);
      setReadiness(undefined);
      const text = draft.trim() ? draft : await read(PROPERTY_AREA_PATH);
      if (!current()) return;
      if (!draft.trim() && text?.trim()) edit(text);
      const result = await inspectShanghaiPropertyArea(read, text ?? '');
      if (current()) setReadiness(result);
    });
  }

  function newDraft(profile: ShanghaiPropertyPlan['profile']) {
    return run(async current => {
      const raw = await read('project_metadata.json');
      const version = raw ? JSON.parse(raw).engineering_revision : '';
      const tiered = isShanghaiTieredProfile(profile);
      const local = profile === SHANGHAI_LOCAL_PROFILE;
      if (current()) edit(JSON.stringify({ version: 1,
        profile, modelRevision: version ?? '',
        building: { id: '', parcelId: '',
          scope: profile === SHANGHAI_TIERED_PROFILE ? 'whole-single-use-nonresidential-building' :
            local ? 'whole-non-suite-residential-building' : 'whole-residential-building', source: '' },
        business: { type: 'new-survey', measuredOn: '', source: '' }, review: { confirmed: false, source: '' },
        gross: { id: 'gross', basis: 'building-perimeter', areaM2: null, source: '' },
        units: [], deductions: [], common: { scope: tiered ? 'tiered' : local ? 'residential-local-equal' : 'whole-building', source: '',
          beneficiaryUnitIds: [], parts: [], ...(tiered && { groups: [] }),
          ...(local && { localEqual: { householdBasis: null, householdSource: '', wholeBuildingPartIds: [],
            wholeBuildingBasis: null, wholeBuildingSource: '', groups: [] } }) },
      }, null, 2));
    });
  }

  useEffect(() => {
    if (busy || command?.plan.action !== 'editor.property-area' || handledCommand.current === command) return;
    handledCommand.current = command;
    if (details.current) {
      details.current.open = true;
      details.current.scrollIntoView({ block: 'nearest' });
    }
    if (command.plan.task === 'inspect') void inspectModel();
    else void checkConditions();
  }, [command, busy, inspectModel, checkConditions]);

  const diagnostics = report?.status === 'input-incomplete' ? report.diagnostics
    : !report && readiness?.status === 'input-incomplete' ? readiness.diagnostics : undefined;
  const publishedComparison = report?.publishedComparison ?? readiness?.publishedComparison;
  const serviceScopes = report?.serviceScopeVerification ?? readiness?.serviceScopeVerification;
  const commonBalance = report?.commonBalanceEvidence ?? readiness?.commonBalanceEvidence;
  return <details ref={details} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>上海 2022 版单幢房产面积</summary>
    <p>使用已核定的幢总面积和已复核的套内、扣除项及共有台账，按套内建筑面积比例复算。</p>
    <div className="area-actions">
      <button type="button" disabled={busy} onClick={() => void inspectModel()}>从当前模型提取候选证据</button>
      <button type="button" disabled={busy} onClick={() => void run(async current => {
        const text = await read(PROPERTY_AREA_PATH);
        if (!current()) return;
        if (text !== null) edit(text);
        else {
          setReport(undefined);
          setReadiness(undefined);
          const result = await inspectShanghaiPropertyArea(read, '');
          if (current()) setReadiness(result);
        }
      })}>读取项目房产证据</button>
      <label className="area-file">导入复核证据<input type="file" accept=".json" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void run(async current => {
          if (file.size > 4 * 1024 * 1024) throw new Error('测算证据不能超过 4 MB。');
          const text = await file.text();
          if (current()) edit(text);
        });
      }} /></label>
      <button type="button" disabled={busy || !!draft.trim()} onClick={() => void newDraft(SHANGHAI_PROFILE)}>新建住宅差额法草稿</button>
      <button type="button" disabled={busy || !!draft.trim()} onClick={() => void newDraft(SHANGHAI_ENTRANCE_PROFILE)}>新建成套住宅门栋分摊草稿</button>
      <button type="button" disabled={busy || !!draft.trim()} onClick={() => void newDraft(SHANGHAI_TIERED_PROFILE)}>新建单用途非住宅分级草稿</button>
      <button type="button" disabled={busy || !!draft.trim()} onClick={() => void newDraft(SHANGHAI_LOCAL_PROFILE)}>新建非成套住宅局部共有草稿</button>
    </div>
    {modelEvidence && <>
      <RevitAreaPlanReview evidence={modelEvidence} busy={busy} onUse={(selection, source) => void useRevitAreas(selection, source)} />
      <ModelEvidenceView evidence={modelEvidence} locate={locate} currentLevel={currentLevel}
        active={active && expanded} configText={configText} draftText={draft} onDraft={edit} />
    </>}
    {tieredDraft && <PropertyTierReview plan={tieredDraft} busy={busy} onDraft={edit} />}
    {localDraft && <PropertyLocalReview plan={localDraft} busy={busy} onDraft={edit} />}
    {parsedDraft?.version === 1 && <PropertySurveyReview plan={parsedDraft} busy={busy} onDraft={edit} verification={surveyPreview}
      onCheck={() => void run(async current => {
        const verification = await inspectShanghaiDraftSurvey(read, parsedDraft);
        if (current()) setSurveyPreview(verification);
      })} />}
    {parsedDraft?.version === 1 && <div className="area-actions">
      <label className="area-file">导入公布成果 JSON<input type="file" accept=".json" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void run(async current => {
          if (file.size > 4 * 1024 * 1024) throw new Error('公布成果不能超过 4 MB。');
          const publishedResults = JSON.parse(await file.text());
          if (current()) edit(JSON.stringify({ ...parsedDraft, publishedResults }, null, 2));
        });
      }} /></label>
      {parsedDraft.publishedResults !== undefined && <button type="button" disabled={busy} onClick={() =>
        edit(JSON.stringify({ ...parsedDraft, publishedResults: undefined }, null, 2))}>移除公布成果</button>}
    </div>}
    <label>房产面积专项证据<textarea rows={8} disabled={busy} value={draft} onChange={event => edit(event.target.value)} /></label>
    {expanded && <PropertyMeasurementImport draft={draft} busy={busy} onDraft={edit} download={download}
      scope={parsedDraft?.building ? { parcelId: parsedDraft.building.parcelId, id: parsedDraft.building.id,
        modelRevision: parsedDraft.modelRevision } : undefined} />}
    {parsedDraft?.version === 1 && <label className="area-review">
      <input type="checkbox" checked={parsedDraft.includeBoundaryLengths === true} disabled={busy}
        onChange={event => edit(JSON.stringify({ ...parsedDraft, includeBoundaryLengths: event.target.checked || undefined }, null, 2))} />
      随复算报告生成逐段水平边长取位明细
    </label>}
    {!!draft.trim() && <small>在证据的 review.source 中填写本次复核依据。</small>}
    <PropertyProjectSummaryPanel download={download} busy={busy} draft={parsedDraft?.building && {
      buildingId: parsedDraft.building.id, modelRevision: parsedDraft.modelRevision,
      hasFloorCoverage: parsedDraft.commonFloorCoverage !== undefined,
    }} linked={report?.commonFloorReconciliation ?? readiness?.commonFloorReconciliation}
      onAttach={input => parsedDraft && edit(JSON.stringify({ ...parsedDraft, commonFloorCoverage: input }, null, 2))}
      onRemove={() => parsedDraft && edit(JSON.stringify({ ...parsedDraft, commonFloorCoverage: undefined }, null, 2))} />
    {expanded && <ParcelAllocationPanel download={download} />}
    {expanded && parsedDraft?.building && <details>
      <summary>复核跨幢转入及逐户分摊</summary>
      <p>用已对账的宗地报告生成本幢模板。逐部位填写受益权属单元及来源，确认后导回本幢草稿。</p>
      <div className="area-actions">
        <label className="area-file">选宗地报告生成模板<input type="file" accept=".json" disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void run(async current => {
            if (file.size > 8 * 1024 * 1024) throw new Error('宗地报告不能超过 8 MiB。');
            const report = JSON.parse(await file.text());
            const building = Array.isArray(report?.backfill) && report.backfill.find((row: { buildingId: string; modelRevision: string }) =>
              row?.buildingId === parsedDraft.building.id && row.modelRevision === parsedDraft.modelRevision);
            if (report?.kind !== 'bimdown.parcel-allocation' || report.status !== 'reconciled' || !report.inputs ||
                report.parcelId !== parsedDraft.building.parcelId || !building || !Array.isArray(building.items))
              throw new Error('请选择同宗地、同物理幢和模型版本的新版已对账报告。');
            const scopes = building.items.filter((item: { expectedM2: number }) => item.expectedM2 > 0)
              .map((item: { partId: string }) => ({ partId: item.partId, beneficiaryUnitIds: [], source: '' }));
            if (current()) download('parcel-unit-transfer.json', JSON.stringify({ report, scopes,
              review: { confirmed: false, source: '' } }, null, 2));
          });
        }} /></label>
        <label className="area-file">导入已复核的转入模板<input type="file" accept=".json" disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void run(async current => {
            if (file.size > 8 * 1024 * 1024) throw new Error('转入模板不能超过 8 MiB。');
            const parcelTransfer = JSON.parse(await file.text());
            if (parcelTransfer?.review?.confirmed !== true) throw new Error('请先确认模板中的转入复核。');
            const candidate = JSON.stringify({ ...parsedDraft, parcelTransfer }, null, 2);
            const inspection = await inspectShanghaiPropertyArea(read, candidate);
            if (!current()) return;
            const issue = inspection.status === 'input-incomplete' && inspection.diagnostics.find(row => row.field === 'parcelTransfer');
            if (issue) throw new Error(issue.message);
            edit(candidate);
            setReadiness(inspection);
          });
        }} /></label>
        {parsedDraft.parcelTransfer !== undefined && <button type="button" disabled={busy} onClick={() =>
          edit(JSON.stringify({ ...parsedDraft, parcelTransfer: undefined }, null, 2))}>移除跨幢转入</button>}
      </div>
    </details>}
    {expanded && <ParcelSurveyAssembly download={download} />}
    <PropertySpecialUsePanel busy={busy} draft={parsedDraft?.building && {
      buildingId: parsedDraft.building.id, parcelId: parsedDraft.building.parcelId, hasLedger: parsedDraft.specialUseLedger !== undefined,
    }} linked={report?.specialUseReconciliation ?? readiness?.specialUseReconciliation}
      modelRevision={report?.modelRevision ?? readiness?.modelRevision}
      onAttach={ledger => parsedDraft && edit(JSON.stringify({ ...parsedDraft, specialUseLedger: ledger }, null, 2))}
      onRemove={() => parsedDraft && edit(JSON.stringify({ ...parsedDraft, specialUseLedger: undefined }, null, 2))}
      download={download} />
    <p><button type="button" disabled={busy} onClick={() => void checkConditions()}>检查复算条件</button></p>
    {!report && readiness?.status === 'ready-for-review' && <p role="status">
      幢 {readiness.buildingId} 的 {readiness.unitCount} 户及共有台账通过证据检查。
      {readiness.tierCount !== undefined && `已复核 ${readiness.tierCount} 个分级共有范围。`}
      {readiness.localEqualCount !== undefined && `${readiness.localEqualCount} 个局部共有范围通过证据检查。`}
      {!readiness.hasReviewSource && '请先填写复核依据。'}
    </p>}
    {!report && readiness?.status === 'ready-for-review' && readiness.surveyVerification &&
      <PropertySurveyResult verification={readiness.surveyVerification} />}
    <label className="area-review"><input type="checkbox" checked={reviewed} disabled={busy || !draft.trim()}
      onChange={event => { setReviewed(event.target.checked); setReport(undefined); }} />
      我已复核业务类型、幢总量、套内边界、权属及共有受益范围
    </label>
    <button type="button" disabled={busy || !reviewed} onClick={() => void run(async current => {
      const plan = JSON.parse(draft);
      const reviewedText = plan && typeof plan === 'object' && !Array.isArray(plan)
        ? JSON.stringify({ ...plan, review: { ...plan.review, confirmed: reviewed } })
        : draft;
      const result = await executeShanghaiPropertyArea(read, reviewedText, reviewed);
      if (current()) setReport(result);
    })}>{tieredDraft ? '运行分级依次摊算' : localDraft ? '运行局部共有等份核算' : '运行单幢差额法'}</button>
    {!!draft.trim() && <button type="button" onClick={() => download(PROPERTY_AREA_PATH, draft)}>下载证据 JSON</button>}
    <button type="button" disabled={busy} onClick={() => void downloadSurvey(false)}>下载调查报告草稿</button>
    <button type="button" disabled={busy} onClick={() => void downloadSurvey(true)}>下载报告及附件 ZIP</button>
    {expanded && <PropertySurveyHistory capture={captureSurvey} busy={busy} download={download} />}
    {expanded && <PropertySurveyAttachments buildingId={typeof parsedDraft?.building?.id === 'string'
      ? parsedDraft.building.id : report ? propertySurveyScope(report).buildingId : readiness ? propertySurveyScope(readiness).buildingId : undefined} />}
    {error && <p role="alert">{error}</p>}
    {diagnostics && <ul aria-label="房产面积补证建议">
      {diagnostics.map(diagnostic => <li key={diagnostic.field}><strong>{diagnostic.field}</strong> · {diagnostic.message}</li>)}
    </ul>}
    {publishedComparison && <>
      <PropertyPublishedComparison comparison={publishedComparison} />
      <button type="button" onClick={() => download('published-property-comparison.json', JSON.stringify({
        modelRevision: report?.modelRevision ?? readiness?.modelRevision, ...publishedComparison,
      }, null, 2))}>下载公布成果对账</button>
    </>}
    {serviceScopes && <details open>
      <summary>服务对象核对 · {serviceScopes.status === 'matched' ? '一致' : '待核'}</summary>
      <ul>{serviceScopes.rows.map(row => <li key={row.groupId}>
        {row.groupId} · {typeof row.serviceScopeRef === 'string' && row.serviceScopeRef} · {typeof row.review?.source === 'string' && row.review.source}
        {row.missingUnitIds.length > 0 && <p>分摊名单缺少 {row.missingUnitIds.join('、')}</p>}
        {row.unexpectedUnitIds.length > 0 && <p>分摊名单多列 {row.unexpectedUnitIds.join('、')}</p>}
        {row.diagnostics.map(issue => <small key={issue}>{issue}</small>)}
      </li>)}</ul>
      <button type="button" onClick={() => download('service-scope-verification.json', JSON.stringify(serviceScopes, null, 2))}>下载服务对象核对</button>
    </details>}
    {commonBalance && <details>
      <summary>幢总量与共有台账差额 · {area.format(commonBalance.displayedDifferenceM2)} m²</summary>
      <p>幢 {commonBalance.buildingId} · 原值差 {commonBalance.rawDifferenceM2} m² · 分项取位后差 {area.format(commonBalance.adoptedDifferenceM2)} m²</p>
      <table><thead><tr><th>项目</th><th>原值（m²）</th><th>取位值（m²）</th></tr></thead>
        <tbody>{commonBalance.totals.map(row => <tr key={row.label}><th>{{ gross: '独立幢总量', units: '套内合计',
          deductions: '扣除项合计', balance: '幢总量扣除套内和扣除项后的余量', common: '独立共有台账' }[row.label]}</th>
          <td>{row.rawM2}</td><td>{area.format(row.roundedM2)}</td></tr>)}</tbody></table>
      <details><summary>参与对账的分项及来源</summary>
        <ul>{commonBalance.items.map(item => <li key={item.id}>
          {{ gross: '幢总量', unit: '套内', common: '共有', 'independent-use': '独立使用', 'non-allocatable': '计入但不分摊' }[item.kind]}
          {' · '}{item.unitId ? `${item.unitId} · ` : ''}{item.id} · {item.rawM2} m²<small>{item.source}</small>
        </li>)}</ul>
      </details>
      <button type="button" onClick={() => download('common-balance-evidence.json', JSON.stringify({
        modelRevision: report?.modelRevision ?? readiness?.modelRevision, ...commonBalance,
      }, null, 2))}>下载共有台账差额明细</button>
      <PropertyBalanceComparison current={{ modelRevision: report?.modelRevision ?? readiness?.modelRevision, ...commonBalance }} download={download} />
    </details>}
    {report?.status === 'success' && <section aria-label="单幢房产面积复算结果">
      <p>幢总面积 {area.format(report.reconciliation.adoptedGross)} m² ·
        扣除 {area.format(report.reconciliation.adoptedDeductions)} m² ·
        待分摊 {area.format(report.reconciliation.shared)} m²</p>
      {'areaPlan' in report.gross && report.gross.areaPlan &&
        <p>幢总量来自 {report.gross.areaPlan.parts.length} 个已复核的 Revit 面积对象 · {report.gross.areaPlan.path}</p>}
      <p>{report.reconciliation.coefficient !== null && `分摊系数 ${report.reconciliation.coefficient.toPrecision(8)} · `}
        报表尾差 {area.format(report.reconciliation.reportRoundingDifference)} m²</p>
      {report.parcelTransfer && <p>跨幢转入 {area.format(report.parcelTransfer.incomingM2)} m² ·
        已分至户 {area.format(report.parcelTransfer.distributedM2)} m² · 尾差 {area.format(report.parcelTransfer.differenceM2)} m²</p>}
      {report.surveyVerification && <PropertySurveyResult verification={report.surveyVerification} />}
      {report.boundaryLengths && <PropertyBoundaryLengthsView lengths={report.boundaryLengths} />}
      {report.tieredPools && <details open><summary>逐级分母与系数</summary>
        <table><thead><tr><th>范围</th><th>受益单元</th><th>套内</th><th>下级共有</th><th>本级共有</th><th>分母</th><th>乘数</th></tr></thead>
          <tbody>{report.tieredPools.map(pool => <tr key={pool.id}><th>{pool.tier && tierLabels[pool.tier]} · {pool.entranceId ?? pool.id}
            {pool.serviceScopeRef && <small>{pool.serviceScopeRef}</small>}</th>
            <td>{pool.beneficiaryUnitIds.join('、')}</td><td>{area.format(pool.unitBaseM2)}</td><td>{area.format(pool.lowerCommonM2)}</td>
            <td>{area.format(pool.ownAreaM2)}</td><td>{area.format(pool.denominatorM2)}</td><td>{pool.factor.toPrecision(8)}</td>
          </tr>)}</tbody></table>
      </details>}
      {report.localEqualPools && <details open><summary>局部共有与全幢共有</summary>
        <table><thead><tr><th>共用部位</th><th>共用户</th><th>面积（m²）</th><th>每户分摊原值（m²）</th></tr></thead>
          <tbody>{report.localEqualPools.map(pool => <tr key={pool.id}>
            <th>{pool.spaceKind && localSpaceLabels[pool.spaceKind]} · {pool.id}</th>
            <td>{pool.householdCount} 户 · {pool.beneficiaryUnitIds.join('、')}</td>
            <td>{area.format(pool.areaM2)}</td><td>{pool.rawSharePerHouseholdM2.toPrecision(8)}</td>
          </tr>)}</tbody></table>
        {report.wholeBuildingPool && <p>全幢共有 {area.format(report.wholeBuildingPool.areaM2)} m² ·
          套内分母 {area.format(report.wholeBuildingPool.denominatorM2)} m² · 系数 {report.wholeBuildingPool.coefficient.toPrecision(8)}</p>}
      </details>}
      <table><thead><tr><th>权属单元</th><th>套内（m²）</th>
        {report.parcelTransfer && <><th>本幢共有（m²）</th><th>跨幢转入（m²）</th></>}
        <th>分摊（m²）</th><th>套建筑面积（m²）</th>
        {report.tieredPools && <th>分摊系数与路径</th>}
        {report.localEqualPools && <th>局部与全幢分摊原值（m²）</th>}</tr></thead>
        <tbody>{report.units.map(unit => <tr key={unit.id}><th>{unit.id}</th>
          <td>{area.format(unit.internalArea)}</td>
          {report.parcelTransfer && <><td>{area.format(unit.buildingSharedArea ?? 0)}</td><td>{area.format(unit.parcelSharedArea ?? 0)}</td></>}
          <td>{area.format(unit.sharedArea)}</td><td>{area.format(unit.totalArea)}</td>
          {unit.allocation && <td>{unit.entranceId && `门栋 ${unit.entranceId} · `}{unit.allocation.coefficient.toPrecision(8)} · {unit.allocation.groupIds.join(' → ')}</td>}
          {unit.localAllocation && <td>{unit.localAllocation.localRawM2.toPrecision(8)} + {unit.localAllocation.wholeBuildingRawM2.toPrecision(8)}</td>}
        </tr>)}</tbody>
      </table>
      <details><summary>套内分项与轮廓来源</summary>
        <ul className="area-parts">{report.units.flatMap(unit => unit.parts.map(part => <li key={part.id}>
          <strong>{unit.id} · {part.id}</strong> {area.format(part.rawArea)} × {part.factor} = {area.format(part.countedArea)} m²
          <small>{part.source}{part.geometry && ` · ${part.geometry.path} · ${part.geometry.id}`}</small>
        </li>))}</ul>
      </details>
      <button type="button" onClick={() => download(PROPERTY_AREA_PATH, JSON.stringify(report.plan, null, 2))}>下载已复核证据</button>{' '}
      <button type="button" onClick={() => download('shanghai-property-area-report.json', JSON.stringify(report, null, 2))}>下载完整复算报告</button>
    </section>}
  </details>;
}
