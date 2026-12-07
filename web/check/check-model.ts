import { runSlabThicknessPlan, STRUCTURAL_THICKNESS } from './core/slab-thickness-plan.js';
import { hasSlabThicknessSource, slabThicknessToolId, validateSlabThicknessRuleVersion } from './core/slab-thickness-rule.js';
import type { DataSource } from 'bimdown-editor';
import { runScalarRuleSet, type ScalarEvidenceSet } from './core/rule-set.js';
import { STRUCTURAL_DESIGN_LIFE } from './core/index.js';
import { checkClearHeight, validateClearHeightRuleVersion } from './core/clear-height.js';
import { HEIGHT, ROOM_NET_AREA, type CheckItem } from './check-import.js';
import { isStoreyPair, manualHeightMetres, storeyHeightMetres, type StoreyChoice } from './storey-height.js';
import { buildExportFeedback } from './export-feedback.js';
import { objectId, parseEvidence, readScopedObjectRows, readToolEvidence, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { indexStoreyHeightReviews, resolveStoreyHeightReview } from './storey-height-review.js';
import { toolObjectFingerprint } from './tool-review-binding.js';
import { DOOR_WIDTH, DOOR_WIDTH_TOOL, validateDoorWidthRuleVersion } from './door-width.js';
import { checkSpaceOverlap } from './space-overlap.js';
import { TOOL_PROFILES, executeToolRecipe, textPresent } from './core/tool-recipes.js';
import { buildPalFeasibility, diagnosePalResults } from './pal-readiness.js';
import { CLEAR_HEIGHT_EXECUTOR, checkRule, fingerprint, runFingerprint } from './check-run-fingerprint.js';
import { indexCheckEvidence } from './check-evidence-fingerprint.js';
import { checkStairHeadroom, readStairHeadroomInventory } from './stair-headroom.js';
import { validateStairHeadroomRuleVersion } from './component-minimum.js';
import { checkDwellingMinimum, inspectDwellingInventory } from './dwelling-minimum.js';
import { checkGroupedCount, inspectGroupedInventory } from './grouped-count.js';
import { validateGroupedCountRuleVersion } from './grouped-count-rule.js';
import { checkWindowSillProtection, readWindowReviewEvidence } from './window-sill-protection.js';
import { checkRoomPlacement, indexRoomPlacement } from './room-placement.js';
import { clearHeightReviewKey, clearHeightRoomFingerprint, indexClearHeightReviews, resolveClearHeightReview } from './clear-height-review.js';
import { checkStructuralDesignLife } from './structural-design-life.js';
import { checkNumber, readCheckLevels, readCheckRooms } from './check-room-model.js';
export { readCheckLevels, readCheckRooms } from './check-room-model.js';

type Reader = Pick<DataSource, 'fetchText'>;
type Target = ScalarEvidenceSet['targets'][number];
export interface RoomClearHeightEntry {
  applicability: 'pending' | 'applies' | 'excluded' | 'sloped';
  minimumHeight: string;
  usableArea: string;
  lowAreas: Record<string, string>;
  source: string;
}
export const roomCheckKey = (scope: string, id: string) => JSON.stringify([scope, id]);

export async function runModelCheck(
  ds: Reader, items: CheckItem[], choices: ReadonlyMap<string, StoreyChoice>, reviewedLevels: Awaited<ReturnType<typeof readCheckLevels>>['raw'],
  clearHeightInput?: { snapshot: string; entries: ReadonlyMap<string, RoomClearHeightEntry> },
) {
  await Promise.all(items.map(async ({ rule, doorWidthRule, libraryTool }) => {
    if (doorWidthRule) {
      await validateDoorWidthRuleVersion(doorWidthRule);
      if (doorWidthRule.semantics && (!doorWidthRule.reviewed || libraryTool?.id !== DOOR_WIDTH_TOOL || libraryTool.version !== 1))
        throw new Error('门净宽规则 v1 须使用审核规则和已启用的通行净宽工具。');
    }
    if (!rule || !hasSlabThicknessSource(rule)) return;
    await validateSlabThicknessRuleVersion(rule);
    if (!rule.reviewed || libraryTool?.id !== slabThicknessToolId || libraryTool.version !== 1)
      throw new Error('楼板规则 v1 须使用审核规则和已启用的顶底高程差工具。');
  }));
  const scalarRules = items.flatMap(item => item.rule && !item.libraryTool ? [{ ...item.rule, reviewed: true }] : []);
  const structuralLifeRules = scalarRules.filter(rule => rule.concept === STRUCTURAL_DESIGN_LIFE);
  const rules = scalarRules.filter(rule => rule.concept !== STRUCTURAL_DESIGN_LIFE);
  const toolItems = items.filter(item => (item.rule || item.doorWidthRule) && item.libraryTool);
  const heightRules = rules.filter(rule => rule.concept === HEIGHT);
  const roomRules = rules.filter(rule => rule.concept === ROOM_NET_AREA);
  const clearHeightRules = items.flatMap(({ clearHeightRule }) => clearHeightRule
    ? [clearHeightRule.semantics ? clearHeightRule : { ...clearHeightRule, reviewed: true }] : []);
  await Promise.all(clearHeightRules.map(async rule => {
    await validateClearHeightRuleVersion(rule);
    if (!rule.reviewed) throw new Error('净高规则须先审核。');
  }));
  const overlapRules = items.flatMap(item => item.overlapRule ? [{ ...item.overlapRule, reviewed: true }] : []);
  const componentRules = items.flatMap(({ componentMinimumRule }) => componentMinimumRule
    ? [componentMinimumRule.semantics ? componentMinimumRule : { ...componentMinimumRule, reviewed: true }] : []);
  await Promise.all(componentRules.map(async rule => {
    await validateStairHeadroomRuleVersion(rule);
    if (!rule.reviewed) throw new Error('楼梯净空规则须先审核。');
  }));
  const dwellingRules = items.flatMap(item => item.dwellingMinimumRule ? [{ ...item.dwellingMinimumRule, reviewed: true }] : []);
  const groupedRules = items.flatMap(({ groupedCountRule }) => groupedCountRule
    ? [groupedCountRule.semantics ? groupedCountRule : { ...groupedCountRule, reviewed: true }] : []);
  await Promise.all(groupedRules.map(async rule => {
    await validateGroupedCountRuleVersion(rule);
    if (!rule.reviewed) throw new Error('分组计数规则须先审核。');
  }));
  const conditionalRules = items.flatMap(item => item.conditionalRequirementRule ? [{ ...item.conditionalRequirementRule, reviewed: true }] : []);
  const placementRules = items.flatMap(item => item.roomPlacementRule ? [{ ...item.roomPlacementRule, reviewed: true }] : []);
  const { levels, unit, scale, raw } = await readCheckLevels(ds);
  if ((heightRules.length || clearHeightRules.length) && raw.some((text, i) => text !== reviewedLevels[i]))
    throw new Error('模型标高或单位已变化，请重新确认层高。');
  const levelIndex = new Map(levels.map(level => [level.id, level]));
  const inventory = roomRules.length || clearHeightRules.length || overlapRules.length ? await readCheckRooms(ds, levels) : undefined;
  const evidenceText = await ds.fetchText(TOOL_EVIDENCE_PATH);
  const toolEvidence = toolItems.length ? await readToolEvidence(ds, levels, toolItems, raw[0], evidenceText) : undefined;
  const stairs = componentRules.length ? await readStairHeadroomInventory(ds, levels) : undefined;
  const windows = conditionalRules.length ? await readScopedObjectRows(ds, levels, ['window']) : undefined;
  const placementRooms = placementRules.length ? await readScopedObjectRows(ds, levels, ['space']) : undefined;
  if (clearHeightRules.some(rule => !rule.semantics) && clearHeightInput && clearHeightInput.snapshot !== inventory?.snapshot)
    throw new Error('模型的房间清单或轮廓已变化，请重新核对净高证据。');
  if (heightRules.length * levels.length + (roomRules.length + clearHeightRules.length + overlapRules.length) *
      (inventory?.rooms.length ?? 0) + componentRules.length * (stairs?.objects.size ?? 0) +
      conditionalRules.length * (windows?.objects.size ?? 0) +
      placementRules.length * (placementRooms?.objects.size ?? 0) > 20000)
    throw new Error('条款与对象的组合超过 20,000 项，请拆分规则文件。');
  const resolvedNames = new Map<string, string>();
  const key = (object: Target['object']) => JSON.stringify([object.scope, object.table, object.id]);
  const targets: Target[] = [];
  for (const level of heightRules.length ? levels : []) {
    const object = { scope: 'global', table: 'level', id: level.id };
    resolvedNames.set(key(object), level.name);
    const choice = choices.get(level.id);
    const upper = choice?.mode === 'upper' ? levelIndex.get(choice.id) : undefined;
    const measurements: Target['measurements'] = [];
    const modelHeight = upper && isStoreyPair(level, upper) ? storeyHeightMetres(level.elevation, upper.elevation, scale) : undefined;
    if (upper && modelHeight !== undefined) {
      measurements.push({ concept: HEIGHT, unit: 'm', value: modelHeight, confirmed: true,
        source: `global/level.csv · ${level.id} (${level.elevation} ${unit}) → ${upper.id} (${upper.elevation} ${unit}) · 用户确认建筑标高对` +
          [level.elevationSource, upper.elevationSource].filter(Boolean).map(source => ` · ${source}`).join('') });
    }
    if (choice?.mode === 'manual') {
      const value = manualHeightMetres(choice.height);
      if (value !== undefined && choice.source.trim()) {
        measurements.push({ concept: HEIGHT, unit: 'm', value, confirmed: true,
          source: `用户录入建筑层高 · ${choice.source.trim()}` });
      }
    }
    const applicability: Target['applicability'] = choice && choice.mode !== 'pending' ? heightRules.map(rule => ({
      ruleId: rule.id, ruleVersion: rule.version, decision: choice.mode === 'excluded' ? 'does-not-apply' : 'applies',
      source: choice.mode === 'excluded' ? '用户确认该楼层不适用' : '用户确认该楼层适用',
    })) : [];
    targets.push({ object, applicability, measurements });
  }
  for (const { level, byId, path } of roomRules.length ? inventory!.data : []) {
    for (const [id, room] of byId) {
      const object = { scope: level.id, table: 'space', id };
      resolvedNames.set(key(object), `${level.name} · ${room.name}`);
      const feature = room.features.length === 1 ? room.features[0] : undefined;
      const value = feature?.properties?.net_area;
      const measurements: Target['measurements'] = scale !== undefined && feature?.geometry?.type === 'Polygon' &&
        feature.properties?.redundant !== true && typeof value === 'number' && Number.isFinite(value) && value > 0
        ? [{ concept: ROOM_NET_AREA, unit: 'm2', value: value * scale ** 2, confirmed: true,
          source: `${path}.geojson · ${id} · net_area = ${value} ${unit}²` }] : [];
      targets.push({ object, measurements, applicability: roomRules.map(rule => ({
        ruleId: rule.id, ruleVersion: rule.version, decision: 'applies', source: '用户确认该条款适用于模型全部房间',
      })) });
    }
  }

  const bytes = new TextEncoder().encode(JSON.stringify([raw, inventory?.snapshot, toolEvidence?.snapshot, evidenceText,
    ...(stairs ? [stairs.snapshot] : []), ...(windows ? [{ windows: windows.sources }] : [])]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const modelVersion = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const result = rules.length ? runScalarRuleSet({ rules }, { modelVersion, targets })
    : { version: 1, modelVersion, results: [] };
  const metadata = raw[0] ? JSON.parse(raw[0]) : undefined;
  const projectRevision = metadata?.engineering_revision;
  let sidecar: ReturnType<typeof parseEvidence> | undefined;
  let sidecarError: string | undefined;
  if (evidenceText) {
    try { sidecar = parseEvidence(evidenceText, projectRevision); }
    catch (error) {
      sidecarError = error instanceof Error ? error.message : '工程证据文件无法读取。';
    }
  }
  const projectHeightReviews = indexClearHeightReviews(sidecar?.roomClearHeightReviews);
  const previousClearHeightReviews = new Map<string, Set<string>>();
  const anchoredVersions = new Map(clearHeightRules.filter(rule => rule.semantics).map(rule => [rule.id, rule.version]));
  for (const review of projectHeightReviews.entries.values()) {
    const version = anchoredVersions.get(review.ruleId);
    if (!version || version === review.ruleVersion) continue;
    const scopes = previousClearHeightReviews.get(review.ruleId) ?? new Set<string>();
    scopes.add(objectId(review.object));
    previousClearHeightReviews.set(review.ruleId, scopes);
  }
  const roomSources = new Map(inventory?.data.map(floor => [floor.level.id, floor]));
  const roomFingerprints = new Map<string, Promise<string>>();
  const clearHeightResults = (await Promise.all(clearHeightRules.map(async rule => {
    const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: CLEAR_HEIGHT_EXECUTOR,
      clearHeight: { nominalHeight: rule.nominalHeight, minimumHeight: rule.minimumHeight, maxLowAreaFraction: rule.maxLowAreaFraction } };
    const rooms = inventory?.rooms ?? [];
    if (!rooms.length) return [{ ...base, object: null, name: undefined, status: 'indeterminate' as const, reason: '模型没有房间记录。' }];
    return Promise.all(rooms.map(async ({ scope, id, name }) => {
      const row = { ...base, object: { scope, table: 'space' as const, id }, name };
      const reviewKey = clearHeightReviewKey(row.object, rule);
      const resolution = await resolveClearHeightReview(projectHeightReviews, reviewKey, async () => {
        const roomKey = roomCheckKey(scope, id);
        if (!roomFingerprints.has(roomKey)) {
          const floor = roomSources.get(scope)!;
          roomFingerprints.set(roomKey, clearHeightRoomFingerprint(floor.level, unit, floor.byId.get(id)!));
        }
        return roomFingerprints.get(roomKey);
      });
      if (resolution.reason) return { ...row, status: 'indeterminate' as const, reason: resolution.reason, blocker: resolution.blocker };
      if (resolution.status === 'verified') {
        const saved = resolution.review;
        const reviewed = { ...row, applicabilitySource: saved.applicabilitySource };
        if (saved.decision !== 'applies') return { ...reviewed, status: 'not-applicable' as const,
          reason: saved.decision === 'sloped' ? '已复核为坡屋顶卧室或起居室，需按坡屋顶条款另行核查。' : '已复核该房间不在本条范围内。' };
        const data = saved.measurement;
        const checked = checkClearHeight(rule, { minimumHeight: data.minimumHeightM, usableArea: data.usableAreaM2,
          lowArea: data.lowAreaM2, belowHeight: saved.belowHeightMetres, source: data.source });
        return { ...reviewed, status: checked.status, reason: checked.reason,
          clearHeightEvidence: 'evidence' in checked ? { ...checked.evidence, binding: { boundaryRef: data.boundaryRef,
            areaSource: data.source, minimum: { value: data.minimumHeightM, unit: 'm' as const, source: data.source } } } : undefined };
      }
      if (rule.semantics) {
        const priorVersion = previousClearHeightReviews.get(rule.id)?.has(objectId(row.object));
        return { ...row, status: 'indeterminate' as const,
          reason: sidecarError ?? (priorVersion
          ? '已有净高复核属于旧规则版本，请按本版重新确认适用性及使用面积边界。'
          : '请保存按本规则版本复核的适用性及共同使用面积边界。'),
          blocker: sidecarError ? 'invalid-evidence' as const : priorVersion ? 'stale-clear-height-rule' as const : 'confirm-height-boundary' as const };
      }
      const entry = clearHeightInput?.entries.get(roomCheckKey(scope, id));
      if (!entry && sidecar) {
        const key = objectId(row.object);
        const scopeKey = JSON.stringify([key, rule.id, rule.version, rule.applicability]);
        const decision = sidecar.applicability.get(scopeKey);
        if (!sidecar.duplicate.has(scopeKey) && decision?.decision === 'does-not-apply')
          return { ...row, status: 'not-applicable' as const, reason: decision.source };
        const concept = 'space.finished-minimum-clear-height';
        const areaKey = JSON.stringify([key, rule.nominalHeight]);
        const areas = sidecar.clearHeightAreas.get(areaKey);
        if (decision?.decision === 'applies' && areas?.confirmed &&
            ![scopeKey, areaKey, JSON.stringify([key, concept])].some(item => sidecar!.duplicate.has(item))) {
          const facts = sidecar.facts.get(key);
          const minimum = facts?.get(concept);
          const measured = executeToolRecipe({ concept, operation: 'read', inputs: [TOOL_PROFILES[concept].inputs.measured] },
            facts ?? new Map());
          const reviewed = { ...row, applicabilitySource: decision.source };
          if (!minimum || measured.value === undefined) return { ...reviewed, status: 'indeterminate' as const,
            reason: measured.reason, blocker: 'confirm-measurement' as const };
          if (minimum.toolReviewFingerprint !== undefined) {
            const floor = roomSources.get(scope)!; const room = floor.byId.get(id)!;
            if (minimum.toolReviewFingerprint !== await toolObjectFingerprint(floor.level, unit, 'space', room.csvRow, room.features))
              return { ...reviewed, status: 'indeterminate' as const, reason: '房间、轮廓、楼层或单位已变化，请重新复核最低净高。', blocker: 'confirm-measurement' as const };
          }
          if (!textPresent(minimum.boundaryRef)) return { ...reviewed, status: 'indeterminate' as const,
            reason: '最低完成面净高缺少使用面积边界引用。', blocker: 'confirm-height-boundary' as const };
          if (minimum.boundaryRef !== areas.boundaryRef) return { ...reviewed, status: 'indeterminate' as const,
            reason: `最低净高边界「${minimum.boundaryRef}」与面积边界「${areas.boundaryRef}」不一致。`,
            blocker: 'input-conflict' as const };
          const checked = checkClearHeight(rule, { minimumHeight: measured.value,
            usableArea: areas.usableAreaM2, lowArea: areas.lowAreaM2, belowHeight: areas.belowHeightMetres,
            source: `${areas.source} · ${minimum.source}` });
          return { ...reviewed, status: checked.status, reason: checked.reason,
            clearHeightEvidence: 'evidence' in checked ? { ...checked.evidence, binding: {
              boundaryRef: areas.boundaryRef, areaSource: areas.source,
              minimum: { value: minimum.value, unit: minimum.unit, source: minimum.source },
            } } : undefined };
        }
        return { ...row, status: 'indeterminate' as const,
          reason: '缺少本条款适用性、同一使用面积边界或对应限值的确认记录，或存在重复记录。' };
      }
      if (entry?.applicability === 'excluded' || entry?.applicability === 'sloped') return {
        ...row, status: 'not-applicable' as const, reason: entry.applicability === 'sloped'
          ? '用户确认是坡屋顶卧室或起居室，需按坡屋顶条款另行核查。' : '用户确认不在本条核查范围内。',
      };
      if (!entry || entry.applicability !== 'applies')
        return { ...row, status: 'indeterminate' as const, reason: sidecarError ?? '请确认房间用途和本条适用性。' };
      const checked = checkClearHeight(rule, { minimumHeight: checkNumber(entry.minimumHeight), usableArea: checkNumber(entry.usableArea),
        lowArea: checkNumber(entry.lowAreas[rule.nominalHeight]), belowHeight: rule.nominalHeight, source: entry.source.trim() });
      const { status, reason } = checked;
      return { ...row, status, reason,
        clearHeightEvidence: 'evidence' in checked ? { ...checked.evidence, binding: undefined } : undefined };
    }));
  }))).flat();
  const heightReviewIndex = indexStoreyHeightReviews(sidecar?.storeyHeightReviews);
  const scalarResults = await Promise.all(result.results.map(async row => {
    const name = row.object ? resolvedNames.get(key(row.object)) : undefined;
    const rule = heightRules.find(rule => rule.id === row.ruleId);
    if (!rule || row.object?.table !== 'level') return { ...row, name };
    const resolved = await resolveStoreyHeightReview(heightReviewIndex, { levels, unit, scale, raw }, row.object.id, rule);
    if (resolved.status === 'missing') return { ...row, name };
    if (resolved.status !== 'verified') return { ...row, name, status: 'indeterminate' as const, evidence: undefined,
      reason: resolved.reason, blocker: resolved.status === 'invalid' ? 'input-conflict' as const : 'confirm-level' as const };
    const review = resolved.review;
    const lower = levels.find(level => level.id === row.object!.id);
    const upper = review.mode === 'upper' ? levels.find(level => level.id === review.upperLevelId) : undefined;
    const value = review.mode === 'manual' ? review.heightM : lower && upper && isStoreyPair(lower, upper)
      ? storeyHeightMetres(lower.elevation, upper.elevation, scale) : undefined;
    if (review.mode !== 'excluded' && value === undefined) return { ...row, name, status: 'indeterminate' as const, evidence: undefined,
      reason: '保存的建筑层高配对缺少有效标高、单位或相容口径。', blocker: 'confirm-level' as const };
    const [checked] = runScalarRuleSet({ rules: [rule] }, { modelVersion, targets: [{ object: row.object,
      applicability: [{ ruleId: rule.id, ruleVersion: rule.version, decision: review.mode === 'excluded' ? 'does-not-apply' : 'applies', source: review.source }],
      measurements: value === undefined ? [] : [{ concept: HEIGHT, value, unit: 'm', source: review.source, confirmed: true }],
    }] }).results;
    return { ...checked, name };
  }));
  const slabExecutions: { ruleId: string; ruleVersion: string; object: Target['object'];
    execution: NonNullable<Awaited<ReturnType<typeof runSlabThicknessPlan>>['execution']> }[] = [];
  const toolResults = (await Promise.all((toolEvidence?.cases ?? []).map(async ({ item, tool, targets, getDetail, evidenceError, missingIds }) => {
    const activeRule = item.rule ?? item.doorWidthRule!;
    const missingResults = missingIds.length ? [{ ruleId: activeRule.id, ruleVersion: activeRule.version, source: activeRule.source,
      object: null, name: undefined, status: 'indeterminate' as const, libraryToolId: tool.id,
      reason: `构件表存在缺少编号的记录：${missingIds.join('、')}。`, blocker: 'input-conflict' as const }] : [];
    if (!targets.length && missingResults.length) return missingResults;
    if (item.doorWidthRule) {
      const rule = item.doorWidthRule;
      const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, libraryToolId: tool.id };
      if (!targets.length) return [{ ...base, object: null, name: undefined, status: 'indeterminate' as const,
        reason: evidenceError ?? '没有相符的门构件记录。' }];
      return [...targets.map(target => {
        const detail = getDetail(target.object);
        const decision = target.applicability[0];
        const row = { ...base, object: target.object, name: detail?.name };
        if (decision?.decision === 'does-not-apply')
          return { ...row, status: 'not-applicable' as const, applicabilitySource: decision.source };
        const doorUse = detail?.doorUse;
        if (!doorUse) return { ...row, status: 'indeterminate' as const, reason: detail?.detail ?? '缺少门用途证据。',
          ...(rule.semantics && { blocker: detail?.blocker }) };
        const branch = { ...rule, reviewed: true, targetTable: 'door', concept: DOOR_WIDTH, operator: '>=' as const,
          unit: 'm' as const, threshold: rule.thresholds[doorUse.use] };
        const [result] = runScalarRuleSet({ rules: [branch] }, { modelVersion, targets: [target] }).results;
        return { ...result, ...row, doorUse, libraryInputs: detail.inputs,
          ...(rule.semantics && { doorThresholdQuote: rule.semantics.quotes[doorUse.use] }),
          ...(result.status === 'indeterminate' && { reason: detail.detail }) };
      }), ...missingResults];
    }
    const rule = { ...item.rule!, reviewed: true };
    const isSlabDifference = rule.concept === STRUCTURAL_THICKNESS && tool.recipe.operation === 'difference';
    const checked = await Promise.all(targets.map(async target => {
      const review = target.applicability[0];
      const inputs = getDetail(target.object)?.inputs;
      if (!isSlabDifference || review?.decision !== 'applies' || !inputs || inputs.length !== 2) return undefined;
      return runSlabThicknessPlan({ rule, modelVersion, object: target.object, upper: inputs[0], lower: inputs[1],
        applicability: { ...review, applicability: rule.applicability, confirmed: true } });
    }));
    const failures = new Map<string, string>();
    const verifiedTargets = targets.map((target, index) => {
      const run = checked[index];
      if (!run) return target;
      if (run.execution) slabExecutions.push({ ruleId: rule.id, ruleVersion: rule.version, object: target.object, execution: run.execution });
      if (run.status === 'indeterminate') {
        failures.set(objectId(target.object), run.reason);
        return { ...target, measurements: [] };
      }
      return { ...target, measurements: [{ concept: STRUCTURAL_THICKNESS, value: run.value, unit: run.unit, confirmed: true,
        source: getDetail(target.object)!.inputs!.map(input => input.source).join('；') }] };
    });
    return [...runScalarRuleSet({ rules: [rule] }, { modelVersion, targets: verifiedTargets }).results.map(row => {
      const detail = row.object ? getDetail(row.object) : undefined;
      return { ...row, name: detail?.name, libraryToolId: tool.id, libraryInputs: row.object && failures.has(objectId(row.object)) ? undefined : detail?.inputs, doorUse: undefined,
        ...(row.status === 'indeterminate' && { reason: (row.object && failures.get(objectId(row.object))) || detail?.detail || evidenceError || '没有相符的构件记录。', blocker: detail?.blocker }) };
    }), ...missingResults];
  }))).flat();
  const overlapResults = (await Promise.all(overlapRules.map(rule =>
    checkSpaceOverlap(rule, inventory!, evidenceText, projectRevision, modelVersion, unit)))).flat();
  const componentResults = stairs ? componentRules.flatMap(rule => checkStairHeadroom(rule, stairs, modelVersion, sidecar, sidecarError)) : [];
  const projectId = typeof metadata?.project_number === 'string' ? metadata.project_number.trim() || undefined : undefined;
  const structuralLifeResults = structuralLifeRules.map(rule => checkStructuralDesignLife(rule, projectId, modelVersion, sidecar, sidecarError));
  const dwellingInventory = dwellingRules.length ? inspectDwellingInventory(sidecar?.dwellingInventory, projectId) : undefined;
  const dwellingResults = dwellingInventory ? dwellingRules.map(rule =>
    checkDwellingMinimum(rule, projectId, dwellingInventory, modelVersion, sidecar, sidecarError)) : [];
  const groupedInspections = new Map([...new Set(groupedRules.map(({ profile }) => profile))].map(profile =>
    [profile, inspectGroupedInventory(sidecar?.countInventories?.[profile], projectId, profile)] as const));
  if (groupedRules.reduce((total, { profile }) => {
    const inspection = groupedInspections.get(profile)!;
    return 'inventory' in inspection ? total + inspection.memberCount + inspection.inventory.groups.length : total;
  }, 0) > 20_000) throw new Error('分组清单与条款的组合超过 20,000 项，请拆分规则文件。');
  const groupedResults = groupedRules.map(rule =>
    checkGroupedCount(rule, projectId, groupedInspections.get(rule.profile)!, modelVersion, sidecar, sidecarError));
  const windowEvidence = windows && readWindowReviewEvidence(evidenceText, projectRevision);
  const windowChecks = windows && windowEvidence ? await Promise.all(conditionalRules.map(rule =>
    checkWindowSillProtection(rule, windows, windowEvidence.guards, modelVersion, levelIndex, windowEvidence.evidence,
      windowEvidence.issue))) : [];
  const conditionalResults = windowChecks.flatMap(check => check.results);
  const placement = placementRooms && indexRoomPlacement(sidecar?.roomPlacement);
  const placementResults = placementRooms && placement ? (await Promise.all(placementRules.map(rule =>
    checkRoomPlacement(rule, placementRooms, levelIndex, modelVersion, sidecar, sidecarError, placement)))).flat() : [];
  const roomOutlines = new Set(inventory?.data.flatMap(({ level, byId }) =>
    [...byId].filter(([, room]) => room.features.length === 1 && room.features[0].geometry?.type === 'Polygon' &&
      room.features[0].properties?.redundant !== true)
      .map(([id]) => objectId({ scope: level.id, table: 'space', id }))));
  const results = diagnosePalResults(items, [...scalarResults, ...structuralLifeResults, ...clearHeightResults, ...toolResults, ...overlapResults,
    ...componentResults, ...dwellingResults, ...groupedResults, ...conditionalResults, ...placementResults], {
    levels, scale, evidence: sidecar, evidenceError: sidecarError, roomOutlines, manualRoomEntries: clearHeightInput?.entries,
  });
  const feasibility = buildPalFeasibility(items, results, windowChecks.flatMap(check => check.feasibility), modelVersion);
  const observedByTable: Record<string, number> = Object.create(null);
  for (const { object } of sidecar?.observations.values() ?? [])
    observedByTable[object.table] = (observedByTable[object.table] ?? 0) + 1;
  const executed = new Set(results.map(row => row.ruleId));
  const sidecarParts = indexCheckEvidence(sidecar, sidecarError, typeof projectRevision === 'string' ? projectRevision : undefined);
  const tableHashes = new Map<string, Promise<string>>();
  function tableEvidence(table: string) {
    if (!tableHashes.has(table)) {
      const tableInput = table === 'level' ? null : table === 'space/geometry' ? inventory?.snapshot : table === 'stair/components' ? stairs?.snapshot
        : table === 'window/sill' ? windows?.sources : table === 'space/placement' ? placementRooms?.sources
        : toolEvidence?.sources.filter(source => source.table === table)
          .map(source => [source.level.id, source.text]);
      const boundGeometry = toolEvidence?.bindingSources.filter(source => source.path.endsWith(`/${table}.geojson`));
      tableHashes.set(table, table === 'project' ? fingerprint(projectId ?? null)
        : fingerprint([raw[1], tableInput, ['level', 'space/geometry'].includes(table) ? unit : null,
          ...(boundGeometry?.length ? [{ toolReviewGeometry: [unit, boundGeometry.map(({ path, text }) =>
            [path, text === null ? null : JSON.parse(text)])] }] : [])]));
    }
    return tableHashes.get(table)!;
  }
  const roomReviewHashes = new Map<number, Promise<string>>();
  function roomReviewFor(height: number) {
    if (!roomReviewHashes.has(height)) roomReviewHashes.set(height, fingerprint(
      [...clearHeightInput?.entries ?? []].sort().map(([key, { lowAreas, ...entry }]) => [key, entry, lowAreas[height]])));
    return roomReviewHashes.get(height)!;
  }
  const levelReview = heightRules.length ? fingerprint(levels.map(level => [level.id, choices.get(level.id)])) : undefined;
  const noReview = fingerprint(null);
  const clauseTrace = await Promise.all(items.map(async item => {
    const ran = executed.has(item.id);
    const table = item.roomPlacementRule ? 'space/placement'
      : item.conditionalRequirementRule ? 'window/sill' : item.componentMinimumRule ? 'stair/components'
      : item.libraryTool ? item.rule?.targetTable ?? 'door'
      : item.clearHeightRule || item.overlapRule || item.rule?.concept === ROOM_NET_AREA ? 'space/geometry'
      : item.dwellingMinimumRule || item.groupedCountRule || item.rule?.concept === STRUCTURAL_DESIGN_LIFE ? 'project' : 'level';
    const localReview = item.clearHeightRule && !item.clearHeightRule.semantics ? roomReviewFor(item.clearHeightRule.nominalHeight)
      : item.rule?.concept === HEIGHT && levelReview ? levelReview : noReview;
    return {
      id: item.id, title: item.title, source: item.source, clause: item.clause, plan: item.plan,
      rule: checkRule(item), toolId: item.libraryTool?.id, toolVersion: item.libraryTool?.version,
      status: ran ? 'executed' as const : 'pending' as const, reason: item.reason,
      execution: ran ? await runFingerprint(item,
        await fingerprint(await Promise.all([tableEvidence(table), sidecarParts(item)])), await localReview) : undefined,
    };
  }));
  const executionPlans = windowChecks.flatMap(check => check.executionPlan ? [check.executionPlan] : []);
  return { ...result, unit, results, clauseTrace, feasibility,
    ...(executionPlans.length ? { executionPlans } : {}),
    ...(slabExecutions.length && { slabExecutions: slabExecutions.sort((a, b) => {
      const left = JSON.stringify([a.ruleId, objectId(a.object)]);
      const right = JSON.stringify([b.ruleId, objectId(b.object)]);
      return left < right ? -1 : left > right ? 1 : 0;
    }) }),
    ...(windowChecks.length && { executionValidations: windowChecks.map(check => check.executionValidation) }),
    ...(windowChecks.length ? { evidenceGraphs: windowChecks.map(check => check.evidenceGraph) } : {}), evidenceInventory: {
    revision: typeof projectRevision === 'string' ? projectRevision : undefined,
    status: sidecarError ? 'invalid' as const : sidecar ? 'loaded' as const : 'missing' as const,
    error: sidecarError, observedByTable,
    confirmedMeasurements: [...(sidecar?.facts.values() ?? [])].reduce((sum, facts) => sum + [...facts.values()]
      .filter(fact => fact.confirmed && !sidecar?.duplicate.has(JSON.stringify([objectId(fact.object), fact.concept]))).length, 0),
    applicabilityRecords: sidecar?.applicability.size ?? 0,
    savedClearHeightReviews: projectHeightReviews.invalid ? 0 : projectHeightReviews.entries.size - projectHeightReviews.duplicates.size,
    roomExport: sidecar?.roomExport,
    dwellingInventory: dwellingInventory?.inventory,
  }, exportFeedback: buildExportFeedback(items, feasibility),
    pending: items.filter(item => !checkRule(item))
      .map(item => ({ ...item, status: 'indeterminate' as const })) };
}
