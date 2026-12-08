import type { DataSource } from 'bimdown-editor';
import { validateRule } from './core/index.js';
import { hasSlabThicknessSource, slabThicknessToolId, validateSlabThicknessRuleVersion } from './core/slab-thickness-rule.js';
import { executeToolRecipe, parseToolRecipe, toolId, TOOL_PROFILES } from './core/tool-recipes.js';
import type { CheckItem } from './check-import.js';
import { DOOR_WIDTH } from './door-width.js';
import { readCheckLevels } from './check-room-model.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, readScopedObjectRows, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { readToolObjectBindings } from './tool-review-binding.js';

export type MeasurementReview = { decision: '' | 'applies' | 'does-not-apply'; applicabilitySource: string;
  group: string; boundaryRef: string; measurements: Record<string, { value: string; unit: 'm' | 'mm'; source: string }> };
export const blankMeasurementReview: MeasurementReview = { decision: '', applicabilitySource: '', group: '', boundaryRef: '', measurements: {} };
type Files = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
export function measurementReviewContract(item: CheckItem) {
  const rule = item.rule, tool = item.libraryTool;
  const recipe = tool && parseToolRecipe(tool.recipe);
  if (!rule || !tool || !recipe || recipe.concept === DOOR_WIDTH || tool.status !== 'active' || tool.id !== toolId(recipe) ||
      tool.version !== 1 || rule.unit !== 'm' || rule.concept !== recipe.concept || rule.targetTable !== TOOL_PROFILES[recipe.concept].table)
    throw new Error('量测复核需要匹配的标量规则和已启用工具；门净宽请使用逐门复核。');
  validateRule(rule);
  return { rule, tool, recipe, profile: TOOL_PROFILES[recipe.concept] };
}
export async function readMeasurementReview(ds: Pick<Files, 'fetchText' | 'listFiles'>, item: CheckItem) {
  const contract = measurementReviewContract(item);
  if (hasSlabThicknessSource(contract.rule)) {
    await validateSlabThicknessRuleVersion(contract.rule);
    if (!contract.rule.reviewed || contract.tool.id !== slabThicknessToolId)
      throw new Error('楼板规则 v1 须使用审核规则和已启用的顶底高程差工具。');
  }
  const [levelData, raw] = await Promise.all([readCheckLevels(ds), readEngineeringEvidenceText(ds)]);
  const modelRevision: unknown = levelData.raw[0] && JSON.parse(levelData.raw[0])?.engineering_revision;
  if (typeof modelRevision !== 'string' || !modelRevision.trim()) throw new Error('保存量测复核需要 engineering_revision。');
  const parsed = parseEvidence(raw, modelRevision);
  const inventory = await readScopedObjectRows(ds, levelData.levels, [contract.profile.table]);
  const bindings = await readToolObjectBindings(ds, levelData.levels, levelData.unit, [...inventory.objects.values()]);
  const files = new Map<string, string | null>([['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
    ...inventory.sources.map(source => [`${source.level.id}/${source.table}.csv`, source.text] as [string, string | null]),
    ...bindings.sources.map(source => [source.path, source.text] as [string, string | null])]);
  const listed = await ds.listFiles?.();
  if ([...files].some(([path, text]) => text === null && listed?.includes(path))) throw new Error('模型文件存在但无法读取，请刷新后复核。');
  return { ...contract, levelData, raw, modelRevision, parsed, inventory, bindings, files };
}
type Snapshot = Awaited<ReturnType<typeof readMeasurementReview>>;
type Applicability = NonNullable<ReturnType<Snapshot['parsed']['applicability']['get']>>;
type Fact = NonNullable<ReturnType<NonNullable<ReturnType<Snapshot['parsed']['facts']['get']>>['get']>>;
const applicationKey = (object: Parameters<typeof objectId>[0], rule: Snapshot['rule']) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);

export function getMeasurementReview(snapshot: Snapshot, key: string) {
  const target = snapshot.inventory.objects.get(key);
  if (!target || snapshot.inventory.ambiguous.has(key)) throw new Error('请选择唯一的量测对象。');
  const scopeKey = applicationKey(target.object, snapshot.rule);
  if (snapshot.parsed.duplicate.has(scopeKey) || snapshot.recipe.inputs.some(input => snapshot.parsed.duplicate.has(JSON.stringify([key, input]))))
    throw new Error('对象适用性或量测记录重复，请先处理冲突。');
  const decision = snapshot.parsed.applicability.get(scopeKey);
  const facts = snapshot.parsed.facts.get(key);
  const stale = (stamp: unknown) => stamp !== undefined && stamp !== snapshot.bindings.digests.get(key);
  if (stale(decision?.toolReviewFingerprint) || snapshot.recipe.inputs.some(input => stale(facts?.get(input)?.toolReviewFingerprint)))
    return { saved: false, stale: true, draft: blankMeasurementReview };
  const group = facts?.get(snapshot.recipe.inputs[0])?.measurementGroup ?? '';
  const boundary = facts?.get(snapshot.recipe.inputs[0])?.boundaryRef;
  return { saved: !!decision, stale: false, draft: { ...blankMeasurementReview, decision: decision?.decision ?? '',
    applicabilitySource: decision?.source ?? '', group, boundaryRef: typeof boundary === 'string' ? boundary : '',
    measurements: Object.fromEntries(snapshot.recipe.inputs.map(input => {
      const fact = facts?.get(input);
      return [input, { value: fact?.confirmed ? String(fact.value) : '', unit: fact?.unit ?? 'm', source: fact?.confirmed ? fact.source : '' }];
    })) } as MeasurementReview };
}

type Face = { kind?: string; horizontalElevationM?: number; loopsM?: number[][][] };
type Side = { status?: string; faces?: Face[]; diagnostics?: unknown };
function faceEdges(face: Face) {
  if (!Array.isArray(face.loopsM) || !face.loopsM.length) return undefined;
  const edges: string[] = [];
  for (const loop of face.loopsM) {
    if (!Array.isArray(loop) || loop.length < 3 ||
      loop.some(point => !Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) return undefined;
    const points = loop.map(([x, y]) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`);
    for (let i = 0; i < points.length; i++) {
      const next = points[(i + 1) % points.length];
      if (points[i] !== next) edges.push([points[i], next].sort().join(':'));
    }
  }
  return edges.length >= 3 ? edges.sort().join(';') : undefined;
}

export function slabModelCandidate(facts: Record<string, unknown> | null | undefined) {
  const surfaces = facts?.physicalSurfaces as { unit?: string; frame?: string; top?: Side; bottom?: Side } | undefined;
  if (!surfaces) return { status: 'missing' as const };
  if (surfaces.top?.status === 'unavailable' || surfaces.bottom?.status === 'unavailable') {
    const diagnostics = [surfaces.top, surfaces.bottom].flatMap(side => Array.isArray(side?.diagnostics)
      ? side.diagnostics.filter(message => typeof message === 'string' && message.trim()) : []);
    return { status: 'missing' as const, diagnostics: [...new Set(diagnostics)] };
  }
  const layers = facts?.layers as { function?: string; typeLayerWidthM?: number }[] | undefined;
  const top = surfaces.top?.faces?.[0], bottom = surfaces.bottom?.faces?.[0];
  if (surfaces.unit !== 'm' || surfaces.frame !== 'revit-host-internal-xyz' || !Array.isArray(layers) || layers.length !== 1 ||
    layers[0]?.function !== 'Structure' || facts?.variableLayerIndex !== -1 ||
    surfaces.top?.status !== 'available' || surfaces.bottom?.status !== 'available' ||
    surfaces.top.faces?.length !== 1 || surfaces.bottom.faces?.length !== 1 ||
    top?.kind !== 'horizontal' || bottom?.kind !== 'horizontal' ||
    !Number.isFinite(top.horizontalElevationM) || !Number.isFinite(bottom.horizontalElevationM) ||
    !Number.isFinite(layers[0].typeLayerWidthM)) return { status: 'ambiguous' as const };
  const edges = faceEdges(top);
  const upper = top.horizontalElevationM!, lower = bottom.horizontalElevationM!;
  const thickness = upper - lower;
  if (!edges || edges !== faceEdges(bottom) || thickness <= 0 ||
    Math.abs(thickness - layers[0].typeLayerWidthM!) > 1e-6) return { status: 'ambiguous' as const };
  return { status: 'candidate' as const, upper, lower, thickness };
}
export async function saveMeasurementReview(ds: Files, snapshot: Snapshot, key: string, draft: MeasurementReview) {
  const write = async () => {
    const [raw, files] = await Promise.all([readEngineeringEvidenceText(ds),
      Promise.all([...snapshot.files].map(async ([path, reviewed]) => [await ds.fetchText(path), reviewed]))]);
    if (raw !== snapshot.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (files.some(([current, reviewed]) => current !== reviewed)) throw new Error('构件、轮廓、楼层或单位已变化，请重新读取后复核。');
    getMeasurementReview(snapshot, key);
    if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim()) throw new Error('请选择适用性并填写依据。');
    const target = snapshot.inventory.objects.get(key)!;
    const stamp = snapshot.bindings.digests.get(key);
    if (!stamp) throw new Error('量测对象缺少有效的模型绑定。');
    const value = raw === null ? { version: 1, modelRevision: snapshot.modelRevision, measurements: [], applicability: [] } : JSON.parse(raw);
    const rule = snapshot.rule;
    value.applicability = [...(value.applicability as Applicability[]).filter(entry => JSON.stringify([
      objectId(entry.object), entry.ruleId, entry.ruleVersion, entry.applicability,
    ]) !== applicationKey(target.object, rule)), { object: target.object, ruleId: rule.id, ruleVersion: rule.version,
      applicability: rule.applicability, decision: draft.decision, source: draft.applicabilitySource.trim(), toolReviewFingerprint: stamp }];
    if (draft.decision === 'applies') {
      const facts = snapshot.recipe.inputs.map(input => {
        const entry = draft.measurements[input];
        if (!entry?.value.trim() || !Number.isFinite(Number(entry.value)) || !['m', 'mm'].includes(entry.unit) || !entry.source.trim())
          throw new Error('请完整填写所需量测的有限数值、单位及复核来源。');
        return [input, { object: target.object, concept: input, value: Number(entry.value), unit: entry.unit, source: entry.source.trim(), confirmed: true,
          ...(draft.group.trim() && { measurementGroup: draft.group.trim() }), toolReviewFingerprint: stamp,
          ...(input === 'space.finished-minimum-clear-height' && draft.boundaryRef.trim() && { boundaryRef: draft.boundaryRef.trim() }) }] as const;
      });
      const checked = executeToolRecipe(snapshot.recipe, new Map(facts));
      if (checked.value === undefined) throw new Error(checked.reason);
      value.measurements = [...(value.measurements as Fact[]).filter(fact => objectId(fact.object) !== key || !snapshot.recipe.inputs.includes(fact.concept)),
        ...facts.map(([, fact]) => fact)];
    }
    const text = JSON.stringify(value, null, 2) + '\n'; const parsed = parseEvidence(text, snapshot.modelRevision);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    return { ...snapshot, raw: text, parsed };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
