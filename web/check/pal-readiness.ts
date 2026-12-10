import type { EngineeringDatum } from './core/index.js';
import { STRUCTURAL_DESIGN_LIFE } from './core/index.js';
import { feasibilityBlocker, type FeasibilityReport, type FeasibilityFinding, type FeasibilityState } from './core/feasibility.js';
import type { CheckItem } from './check-import.js';
import { checkRule } from './check-run-fingerprint.js';
import { HEIGHT, ROOM_NET_AREA } from './pal-plan.js';
import { architecturalStoreyNumber, isStoreyPair, storeyHeightMetres, suggestStoreyChoices, type ModelLevel } from './storey-height.js';
import { objectId, type parseEvidence } from './tool-evidence.js';

type ObjectRef = EngineeringDatum['object'];
type Evidence = ReturnType<typeof parseEvidence>;
type Finding = { ruleId: string; object: ObjectRef | null; status: string; blocker?: Blocker };
type DiagnosedFinding = Finding & { ruleVersion: string; reason?: string; diagnosis?: PalDiagnosis };

export const blockerLabels = {
  'missing-object': '未导出核查对象',
  'invalid-evidence': '工程证据版本或格式无效',
  'confirm-level': '建筑标高配对或适用范围待确认',
  'confirm-structural-design-life': '整项目适用住宅结构及其最低设计工作年限待确认',
  'confirm-applicability': '逐对象规则适用性待确认',
  'confirm-measurement': '缺少指定口径的已确认量测',
  'confirm-door-use': '门用途、开启角或测线待确认',
  'confirm-height-areas': '同一使用面积边界和限值下面积待确认',
  'confirm-height-boundary': '最低净高与面积的共同使用面积边界待确认',
  'stale-clear-height-rule': '净高复核对应旧规则版本',
  'stale-slab-rule': '楼板适用性复核对应旧规则版本',
  'stale-door-rule': '门适用性复核对应旧规则版本',
  'stale-stair-rule': '楼梯部位适用性复核对应旧规则版本',
  'stale-grouped-rule': '分组清单或适用性对应旧规则版本',
  'confirm-space-relations': '房间用途、跨层配对或下层清单待确认',
  'confirm-stair-component': '楼梯实体部位或宿主待确认',
  'confirm-stair-obstructions': '净空测点及结构和管线障碍覆盖待确认',
  'confirm-dwelling-inventory': '项目编号、整项目住房清单或总户数待确认',
  'confirm-dwelling-classification': '逐户无障碍住房分类待确认',
  'confirm-dwelling-rule-basis': '项目适用性与配建依据待确认',
  'confirm-group-inventory': '分组范围、独立总数或完整成员清单待确认',
  'confirm-group-classification': '分组成员的工程条件或复核来源待确认',
  'confirm-window-sill': '外窗类型、窗台净高或起算面待确认',
  'confirm-window-guard': '低窗台防护措施待确认',
  'confirm-room-placement': '房间用途或地上地下分类待确认',
  'confirm-room-provisions': '半地下室布置及措施待确认',
  'missing-outline': '缺少房间轮廓证据',
  'input-conflict': '证据重复或存在取数冲突',
  'execution-input': '执行所需的其他前提未满足',
} as const;
export type Blocker = keyof typeof blockerLabels;
export type ModelCandidate = { label: string; value: number; unit: 'm' | 'm²'; source: string;
  relatedObject?: ObjectRef };

export interface PalDiagnosis {
  blockers: Blocker[];
  candidate?: ModelCandidate;
}

function blockerState(blocker: Blocker): FeasibilityState {
  if (blocker === 'confirm-applicability') return 'applicability-unconfirmed';
  if (blocker === 'stale-clear-height-rule' || blocker === 'stale-slab-rule' || blocker === 'stale-door-rule' ||
      blocker === 'stale-stair-rule' || blocker === 'stale-grouped-rule') return 'stale-version';
  if (blocker === 'invalid-evidence' || blocker === 'input-conflict' || blocker === 'execution-input')
    return 'semantic-mismatch';
  return 'missing-data';
}

/** Legacy tools disclose that their blockers were obtained through their existing result path. */
export function buildPalFeasibility(
  items: readonly CheckItem[], rows: readonly DiagnosedFinding[], preflight: readonly FeasibilityFinding[], modelVersion: string,
): FeasibilityReport {
  const itemsById = new Map(items.map(item => [item.id, item]));
  const evaluatedRules = new Set(preflight.map(finding => finding.ruleId));
  const results = [...preflight];
  for (const row of rows) {
    if (evaluatedRules.has(row.ruleId)) continue;
    const tool = itemsById.get(row.ruleId)?.libraryTool;
    const codes = row.diagnosis?.blockers ?? (row.status === 'indeterminate' ? ['execution-input'] : []);
    const state = row.status === 'indeterminate' ? blockerState(codes[0] ?? 'execution-input')
      : row.status === 'not-applicable' ? 'not-applicable'
      : tool?.recipe.operation === 'difference' ? 'derivable' : 'ready';
    const reason = state === 'ready' || state === 'derivable' ? '核查所需证据已绑定。'
      : row.reason ?? (codes.length ? blockerLabels[codes[0]] : '不适用。');
    results.push({ ruleId: row.ruleId, ruleVersion: row.ruleVersion, object: row.object, phase: 'result-adapter',
      state, reason, blockers: codes.map(code => feasibilityBlocker(blockerState(code), code)) });
  }
  for (const item of items) {
    if (checkRule(item)) continue;
    const gap = item.plan?.kind === 'blocked' ? item.plan.gap : undefined;
    const toolPlan = item.plan?.kind === 'tool-draft' || item.plan?.kind === 'registered-tool' || item.plan?.kind === 'door-clear-width-by-use';
    const state = gap === 'missing-tool' || toolPlan ? 'unsupported-tool'
      : gap === 'external-evidence' ? 'missing-data' : 'clarification-required';
    results.push({ ruleId: item.id, ruleVersion: item.pendingRuleVersion ?? null, object: null, phase: 'rule-binding', state,
      reason: item.reason ?? '待编译或审核规则。', blockers: [feasibilityBlocker(state, gap ?? state)] });
  }
  return { version: 1, modelVersion, results };
}

interface Inputs {
  levels: ModelLevel[];
  scale?: number;
  evidence?: Evidence;
  evidenceError?: string;
  roomOutlines: ReadonlySet<string>;
  manualRoomEntries?: ReadonlyMap<string, unknown>;
}

const minimum = 'space.finished-minimum-clear-height';
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

export function diagnosePalResults<T extends Finding>(items: CheckItem[], rows: T[], input: Inputs) {
  const itemsById = new Map(items.map(item => [item.id, item]));
  const levels = new Map(input.levels.map(level => [level.id, level]));
  const suggestions = suggestStoreyChoices(input.levels);
  const evidencePath = 'engineering_evidence.json';

  function candidateFor(object: ObjectRef): ModelCandidate | undefined {
    const observation = input.evidence?.observations.get(objectId(object));
    const facts = observation?.modelFacts;
    const source = `${evidencePath} · ${object.scope}/${object.table}/${object.id}`;
    if (object.table === 'level') {
      const lower = levels.get(object.id);
      const suggestion = suggestions.get(object.id);
      const upper = suggestion?.mode === 'upper' ? levels.get(suggestion.id) : undefined;
      // Export candidates agree with the unique pair in the CSV, which owns the
      // elevations and units used for the displayed delta.
      if (!facts || !lower || !upper || facts.exportedElevationM !== lower.elevation ||
          input.scale !== 1 || !isStoreyPair(lower, upper)) return;
      const lowerNumber = architecturalStoreyNumber(lower.name);
      const upperObservation = input.evidence?.observations.get(objectId({ scope: 'global', table: 'level', id: upper.id }));
      const namedPair = !lower.upperLevelId && lowerNumber !== undefined && architecturalStoreyNumber(upper.name) === lowerNumber + 1 &&
        upperObservation?.modelFacts?.exportedElevationM === upper.elevation;
      if (!namedPair && facts.candidateUpperLevelId !== upper.id) return;
      const value = storeyHeightMetres(lower.elevation, upper.elevation, input.scale);
      if (value !== undefined) return { label: '候选标高差', value, unit: 'm',
        source: `global/level.csv${namedPair ? ' · A-F 连续编号' : ''} · ${source}`,
        relatedObject: { scope: 'global', table: 'level', id: upper.id } };
    }
    if (object.table === 'structure_slab' && positive(facts?.nominalThicknessM))
      return { label: '名义板厚', value: facts.nominalThicknessM, unit: 'm', source };
    if (object.table === 'door' && positive(facts?.nominalWidthM))
      return { label: '名义门宽', value: facts.nominalWidthM, unit: 'm', source };
    if (object.table === 'space' && positive(facts?.revitRoomAreaM2))
      return { label: 'Revit 房间面积', value: facts.revitRoomAreaM2, unit: 'm²', source };
    const placement = facts?.windowPlacement;
    if (object.table === 'window' && placement && typeof placement === 'object' &&
        'status' in placement && placement.status === 'unreviewed' && 'sillParameterM' in placement &&
        typeof placement.sillParameterM === 'number' && Number.isFinite(placement.sillParameterM))
      return { label: 'Revit 窗台参数', value: placement.sillParameterM, unit: 'm',
        source: `${source} · INSTANCE_SILL_HEIGHT_PARAM` };
  }

  function diagnose(row: T, item: CheckItem): PalDiagnosis {
    const object = row.object;
    if (row.blocker === 'stale-slab-rule' || row.blocker === 'stale-door-rule') return { blockers: [row.blocker] };
    if (object?.table === 'window' && item.conditionalRequirementRule &&
        (row.blocker === 'confirm-applicability' || row.blocker === 'confirm-window-sill')) {
      const candidate = candidateFor(object);
      if (candidate) return { blockers: [row.blocker], candidate };
    }
    if ((item.rule?.concept === HEIGHT || item.rule?.concept === STRUCTURAL_DESIGN_LIFE || item.componentMinimumRule || item.dwellingMinimumRule || item.conditionalRequirementRule || item.groupedCountRule ||
      item.roomPlacementRule || item.clearHeightRule) && row.blocker)
      return { blockers: [row.blocker] };
    if (!object) return { blockers: [row.blocker ?? 'missing-object'] };
    const candidate = candidateFor(object);
    if (item.rule?.concept === HEIGHT) return { blockers: ['confirm-level'], candidate };
    if (item.rule?.concept === ROOM_NET_AREA)
      return { blockers: [input.roomOutlines.has(objectId(object)) ? 'confirm-measurement' : 'missing-outline'], candidate };
    if (input.manualRoomEntries?.has(JSON.stringify([object.scope, object.id])) && item.clearHeightRule)
      return { blockers: ['execution-input'], candidate };
    if (input.evidenceError) return { blockers: ['invalid-evidence'] };

    const blockers = new Set<Blocker>();
    const rule = item.rule ?? item.clearHeightRule ?? item.overlapRule ?? item.doorWidthRule;
    const key = objectId(object);
    const evidence = input.evidence;
    if (rule) {
      const scopeKey = JSON.stringify([key, rule.id, rule.version, rule.applicability]);
      if (evidence?.duplicate.has(scopeKey)) blockers.add('input-conflict');
      else if (!evidence?.applicability.has(scopeKey)) blockers.add('confirm-applicability');
    }
    const concepts = item.libraryTool?.recipe.inputs ?? (item.clearHeightRule ? [minimum] : []);
    for (const concept of concepts) {
      if (evidence?.duplicate.has(JSON.stringify([key, concept]))) blockers.add('input-conflict');
      else if (evidence?.facts.get(key)?.get(concept)?.confirmed !== true) blockers.add('confirm-measurement');
    }
    if (item.clearHeightRule) {
      const areaKey = JSON.stringify([key, item.clearHeightRule.nominalHeight]);
      if (evidence?.duplicate.has(areaKey)) blockers.add('input-conflict');
      else if (evidence?.clearHeightAreas.get(areaKey)?.confirmed !== true) blockers.add('confirm-height-areas');
    }
    if (item.doorWidthRule) {
      if (evidence?.duplicate.has(key)) blockers.add('input-conflict');
      else if (evidence?.classifications.get(key)?.confirmed !== true) blockers.add('confirm-door-use');
    }
    if (item.overlapRule) {
      if (!input.roomOutlines.has(key)) blockers.add('missing-outline');
      if (!evidence?.spaceRelations) blockers.add('confirm-space-relations');
    }
    if (row.blocker) blockers.add(row.blocker);
    if (!blockers.size) blockers.add('execution-input');
    return { blockers: [...blockers], candidate };
  }

  return rows.map(row => {
    const item = itemsById.get(row.ruleId);
    return { ...row, diagnosis: row.status === 'indeterminate' && item ? diagnose(row, item) : undefined };
  });
}
