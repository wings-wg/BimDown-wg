import { STRUCTURAL_DESIGN_LIFE, validateRule, type EngineeringRule } from './core/index.js';
import { hasSlabThicknessSource, validateSlabThicknessSource, validateSlabThicknessRuleVersion } from './core/slab-thickness-rule.js';
import { validateClearHeightRule, validateClearHeightRuleVersion, type ClearHeightRule } from './core/clear-height.js';
import { RULE_PACKAGE_KIND, verifyRulePackageV1 } from './core/rule-package.js';
import type { ScalarRuleSet } from './core/rule-set.js';
import { HEIGHT, ROOM_NET_AREA, localStoreyHeightPlan, parsePalClause, scalarBindings, type PalClause, type PalPlan } from './pal-plan.js';
import { INDOOR_OUTDOOR_ELEVATION_DIFFERENCE, parseToolRecipe, TOOL_PROFILES, toolId, type ToolEntry } from './core/tool-recipes.js';
import { DOOR_WIDTH, validateDoorWidthRule, validateDoorWidthRuleVersion, type DoorWidthRule } from './door-width.js';
import { validateSpaceOverlapRule, type SpaceOverlapRule } from './space-overlap.js';
import { validateComponentMinimum, validateStairHeadroomRuleVersion, type ComponentMinimumRule } from './component-minimum.js';
import { validateDwellingMinimumRule, type DwellingMinimumRule } from './dwelling-minimum-rule.js';
import { validateConditionalRequirement, validateWindowRuleVersion, type ConditionalRequirementRule } from './conditional-requirement.js';
import { groupedCountProfiles, validateGroupedCountRule, validateGroupedCountRuleVersion, type GroupedCountRule } from './grouped-count-rule.js';
import { hasRoomPlacementConflict, roomPlacementConflict, validateRoomPlacementRule, type RoomPlacementRule } from './room-placement-rule.js';

export { HEIGHT, ROOM_NET_AREA } from './pal-plan.js';
type Rule = ScalarRuleSet['rules'][number];
export interface CheckItem {
  id: string;
  title: string;
  source: EngineeringRule['source'];
  rule?: Rule;
  clearHeightRule?: ClearHeightRule;
  doorWidthRule?: DoorWidthRule;
  overlapRule?: SpaceOverlapRule;
  componentMinimumRule?: ComponentMinimumRule;
  dwellingMinimumRule?: DwellingMinimumRule;
  conditionalRequirementRule?: ConditionalRequirementRule;
  groupedCountRule?: GroupedCountRule;
  roomPlacementRule?: RoomPlacementRule;
  reason?: string;
  pendingRuleVersion?: string;
  clause?: PalClause;
  plan?: PalPlan;
  libraryTool?: ToolEntry;
  compiledLocally?: boolean;
}
export type SheetRow = { number: number; cells: ReadonlyMap<number, string>; formulaColumns: ReadonlySet<number> };
export const MAX_CLAUSE_TEXT_LENGTH = 800;

export async function importTextRule(text: string): Promise<CheckItem> {
  const condition = text.trim();
  if (!condition || condition.length > MAX_CLAUSE_TEXT_LENGTH)
    throw new Error('请输入一条不超过 800 字的完整核查要求。');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(condition));
  const id = `TEXT-${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  const clause = { id, condition, target: '', attribute: '', limit: '', reference: '', applicability: '', note: '' };
  return { id, title: '文本条款', clause, reason: '等待 PAL 编译。',
    source: { document: '用户输入', locator: '模型核查 · 自然语言条款', text: condition } };
}

function ensureItems(items: CheckItem[]) {
  if (!items.length || items.length > 500) throw new Error('条款数量须在 1 至 500 条之间。');
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('条款编号重复，请核对文件。');
  return items;
}

function missingRuleTool(base: Pick<CheckItem, 'id' | 'source' | 'title'>, pendingRuleVersion: string, reason: string): CheckItem {
  return { ...base, pendingRuleVersion, reason, plan: { kind: 'blocked', gap: 'missing-tool', reason } };
}

function isFrozenRulePackageDocument(value: { kind?: unknown; digest?: unknown; version?: unknown } | null) {
  return value?.kind === RULE_PACKAGE_KIND || value?.digest !== undefined && value?.version !== undefined;
}

export function importJsonRules(text: string, tools: readonly ToolEntry[] = []): CheckItem[] {
  const parsed = JSON.parse(text);
  if (isFrozenRulePackageDocument(parsed)) throw new Error('冻结规则包须先通过摘要和规则版本核验。');
  return bindJsonRules(parsed, tools);
}

export async function importVerifiedJsonRules(text: string, tools: readonly ToolEntry[] = []): Promise<CheckItem[]> {
  const parsed = JSON.parse(text);
  if (isFrozenRulePackageDocument(parsed)) {
    await verifyRulePackageV1(parsed);
    return bindJsonRules(parsed, tools);
  }
  const items = bindJsonRules(parsed, tools);
  await Promise.all(items.flatMap(({ conditionalRequirementRule, clearHeightRule, doorWidthRule, componentMinimumRule, groupedCountRule, rule }) => [
    ...(conditionalRequirementRule?.semantics ? [validateWindowRuleVersion(conditionalRequirementRule)] : []),
    ...(clearHeightRule?.semantics ? [validateClearHeightRuleVersion(clearHeightRule)] : []),
    ...(doorWidthRule?.semantics ? [validateDoorWidthRuleVersion(doorWidthRule)] : []),
    ...(componentMinimumRule?.semantics ? [validateStairHeadroomRuleVersion(componentMinimumRule)] : []),
    ...(groupedCountRule?.semantics ? [validateGroupedCountRuleVersion(groupedCountRule)] : []),
    ...(rule && hasSlabThicknessSource(rule) ? [validateSlabThicknessRuleVersion(rule)] : []),
  ]));
  return items;
}

function bindJsonRules(parsed: { rules?: unknown[] } | null, tools: readonly ToolEntry[]): CheckItem[] {
  if (!Array.isArray(parsed?.rules)) throw new Error('JSON 文件须包含 rules 数组。');
  return ensureItems(parsed.rules.map((value): CheckItem => {
    const rule = value as (Rule & { registeredToolId?: string }) | ClearHeightRule | DoorWidthRule |
      SpaceOverlapRule | ComponentMinimumRule | DwellingMinimumRule | ConditionalRequirementRule | GroupedCountRule | RoomPlacementRule;
    if (rule && 'kind' in rule && rule.kind === 'residential-room-placement') {
      validateRoomPlacementRule(rule);
      const base = { id: rule.id, source: rule.source, title: '地下室与半地下室房间布置' };
      return rule.reviewed ? { ...base, roomPlacementRule: rule } : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    if (rule && 'kind' in rule && rule.kind === 'grouped-count-minimum') {
      validateGroupedCountRule(rule);
      const base = { id: rule.id, source: rule.source, title: groupedCountProfiles[rule.profile].title };
      return rule.reviewed ? { ...base, groupedCountRule: rule } : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    if (rule && 'kind' in rule && rule.kind === 'conditional-requirement') {
      validateConditionalRequirement(rule);
      const base = { id: rule.id, source: rule.source, title: '外窗窗台与防护' };
      return rule.reviewed ? { ...base, conditionalRequirementRule: rule } : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    if (rule && 'kind' in rule && rule.kind === 'dwelling-count-minimum') {
      validateDwellingMinimumRule(rule);
      const base = { id: rule.id, source: rule.source, title: '无障碍住房配建数量' };
      return rule.reviewed ? { ...base, dwellingMinimumRule: rule } : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    if (rule && 'kind' in rule && rule.kind === 'component-minimum') {
      validateComponentMinimum(rule);
      const base = { id: rule.id, source: rule.source, title: '楼梯梯段与平台净空' };
      return rule.reviewed ? { ...base, componentMinimumRule: rule } : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    if (rule && 'kind' in rule && rule.kind === 'space-projection-exclusion') {
      validateSpaceOverlapRule(rule);
      const base = { id: rule.id, source: rule.source, title: '跨层空间投影叠合' };
      return rule.reviewed ? { ...base, overlapRule: rule } : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    if (rule && 'kind' in rule && rule.kind === 'door-clear-width-by-use') {
      validateDoorWidthRule(rule);
      const base = { id: rule.id, source: rule.source, title: '按用途核查门有效通行净宽' };
      const libraryTool = tools.find(tool => tool.id === rule.registeredToolId && tool.status === 'active' &&
        (!rule.semantics || tool.version === 1 && !!parseToolRecipe(tool.recipe) && toolId(tool.recipe) === tool.id));
      if (!rule.reviewed) return { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
      return libraryTool ? { ...base, doorWidthRule: rule, libraryTool }
        : missingRuleTool(base, rule.version, `规则指定的门净宽工具尚未审核启用（${rule.registeredToolId}）。`);
    }
    if (rule && 'kind' in rule && rule.kind === 'clear-height-with-local-exception') {
      validateClearHeightRule(rule);
      const base = { id: rule.id, source: rule.source, title: '房间完成面净高及局部例外' };
      return rule.reviewed ? { ...base, clearHeightRule: rule }
        : { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    }
    validateRule(rule);
    const sourceBoundSlab = hasSlabThicknessSource(rule);
    if (sourceBoundSlab) validateSlabThicknessSource(rule);
    const { id, source, targetTable, concept, unit } = rule;
    const base = { id, source, title: concept === HEIGHT ? '建筑层高' : concept === ROOM_NET_AREA ? '模型记载房间净面积'
      : concept === STRUCTURAL_DESIGN_LIFE ? '结构设计工作年限' : concept };
    if (!rule.reviewed) return { ...base, pendingRuleVersion: rule.version, reason: '规则包中的条款尚未审核。' };
    if (rule.registeredToolId) {
      const libraryTool = tools.find(tool => tool.status === 'active' && tool.id === rule.registeredToolId &&
        (!sourceBoundSlab || tool.version === 1 && !!parseToolRecipe(tool.recipe) && toolId(tool.recipe) === tool.id));
      if (libraryTool && libraryTool.recipe.concept === concept && TOOL_PROFILES[libraryTool.recipe.concept].table === targetTable && unit === 'm')
        return { ...base, rule, libraryTool };
      return missingRuleTool(base, rule.version, `规则指定的工具版本未启用或口径不匹配（${rule.registeredToolId}）。`);
    }
    if ((targetTable === 'level' && concept === HEIGHT && unit === 'm') ||
        (targetTable === 'space' && concept === ROOM_NET_AREA && unit === 'm2') ||
        (targetTable === 'project' && concept === STRUCTURAL_DESIGN_LIFE && unit === 'year'))
      return { ...base, rule };
    return missingRuleTool(base, rule.version, '网页尚未支持该对象、工程概念和单位的组合。');
  }));
}

export function bindPalPlan(item: CheckItem, plan: PalPlan, tools: readonly ToolEntry[] = []): CheckItem {
  if (!item.clause) return item;
  const base = { ...item, plan, rule: undefined, clearHeightRule: undefined, doorWidthRule: undefined,
    overlapRule: undefined, componentMinimumRule: undefined, dwellingMinimumRule: undefined, conditionalRequirementRule: undefined,
    groupedCountRule: undefined, roomPlacementRule: undefined, libraryTool: undefined, reason: undefined };
  if (hasRoomPlacementConflict(item.id, item.clause.limit))
    return { ...base, plan: { kind: 'blocked', gap: 'clarification', reason: roomPlacementConflict }, reason: roomPlacementConflict };
  if (plan.kind === 'blocked') return { ...base, reason: plan.reason };
  const common = { id: item.id, source: item.source, version: 'pal-1', reviewed: false,
    applicability: item.clause.applicability || item.clause.target || '适用范围须由审核人确认' };
  try {
    if (plan.kind === 'grouped-count-minimum') {
      const { kind, profile, minimum } = plan;
      const groupedCountRule = { ...common, kind, profile, minimum };
      validateGroupedCountRule(groupedCountRule);
      return { ...base, groupedCountRule };
    }
    if (plan.kind === 'conditional-requirement') {
      const { kind, profile, sillThreshold } = plan;
      const conditionalRequirementRule = { ...common, applicability: item.clause.applicability || '外窗',
        kind, profile, sillThreshold };
      validateConditionalRequirement(conditionalRequirementRule);
      return { ...base, conditionalRequirementRule };
    }
    if (plan.kind === 'dwelling-count-minimum') {
      const { kind, profile, minimumCount, minimumFraction } = plan;
      const dwellingMinimumRule = { ...common, applicability: item.clause.applicability || '新建住宅项目',
        kind, profile, minimumCount, minimumFraction };
      validateDwellingMinimumRule(dwellingMinimumRule);
      return { ...base, dwellingMinimumRule };
    }
    if (plan.kind === 'component-minimum') {
      const componentMinimumRule = { ...common, kind: plan.kind, profile: plan.profile, thresholds: plan.thresholds };
      validateComponentMinimum(componentMinimumRule);
      return { ...base, componentMinimumRule };
    }
    if (plan.kind === 'space-projection-exclusion') {
      const overlapRule = { ...common, kind: plan.kind };
      validateSpaceOverlapRule(overlapRule);
      return { ...base, overlapRule };
    }
    if (plan.kind === 'registered-tool' || plan.kind === 'tool-draft' || plan.kind === 'door-clear-width-by-use') {
      const recipe = parseToolRecipe(plan.recipe);
      const libraryTool = tools.find(tool => tool.id === plan.toolId && tool.status === 'active');
      if (!recipe || !libraryTool || toolId(recipe) !== libraryTool.id)
        return { ...base, reason: '候选工具待审核启用。' };
      if (plan.kind === 'door-clear-width-by-use') {
        if (recipe.concept !== DOOR_WIDTH) throw new Error('unsupported binding');
        const doorWidthRule = { ...common, kind: plan.kind, thresholds: plan.thresholds, registeredToolId: libraryTool.id };
        validateDoorWidthRule(doorWidthRule);
        return { ...base, doorWidthRule, libraryTool };
      }
      const binding = TOOL_PROFILES[recipe.concept];
      const note = item.clause.note;
      const applicability = recipe.concept === 'slab.cast-in-place-solid-structural-thickness' && /悬挑|空心|叠合/.test(note)
        ? `${common.applicability}；仅已确认适用此基本限值的现浇实心楼板。另判依据：${note}`
        : recipe.concept === INDOOR_OUTDOOR_ELEVATION_DIFFERENCE && note
          ? `${common.applicability}；${note}` : common.applicability;
      const rule = { ...common, applicability, targetTable: binding.table, unit: binding.unit, concept: recipe.concept,
        operator: plan.operator, threshold: plan.threshold };
      validateRule(rule);
      return { ...base, plan: { ...plan, kind: 'registered-tool' }, rule, libraryTool };
    }
    if (plan.kind === 'scalar') {
      const binding = scalarBindings[plan.concept];
      if (!binding || binding.scope !== plan.scope || !(plan.threshold > 0)) throw new Error('unsupported binding');
      const rule = { ...common, targetTable: binding.table, unit: binding.unit, concept: plan.concept,
        operator: plan.operator, threshold: plan.threshold };
      validateRule(rule);
      return { ...base, rule };
    }
    if (plan.kind === 'clear-height-with-local-exception' && plan.scope === 'ordinary-residential-rooms') {
      const clearHeightRule = { ...common, kind: plan.kind, nominalHeight: plan.nominalHeight, minimumHeight: plan.minimumHeight,
        maxLowAreaFraction: plan.maxLowAreaFraction };
      validateClearHeightRule(clearHeightRule);
      return { ...base, clearHeightRule };
    }
  } catch { /* An invalid server response remains pending. */ }
  return { ...base, reason: '规则无法绑定到本地核查工具。' };
}

export function bindLocalStoreyHeight(item: CheckItem): CheckItem {
  const clause = item.clause;
  if (!clause) return item;
  const plan = localStoreyHeightPlan(clause);
  if (!plan) return item;
  const bound = bindPalPlan({ ...item, clause: {
    ...clause, applicability: [clause.applicability, clause.limit].filter(Boolean).join(' · '),
  } }, plan);
  return bound.rule ? { ...bound, clause: item.clause, compiledLocally: true } : item;
}

const sheetColumns = [
  ['编号', '条款编号', '规则编号'], ['核查对象', '适用对象'], ['核查属性', '核查指标'],
  ['判定条件', '条款内容', '条款正文', '核查要求'], ['阈值或限值', '限值'],
  ['依据规范', '规范依据'], ['适用条件', '适用范围'], ['备注'],
];

export function importSheetRules(document: string, sheet: string, rows: SheetRow[]): CheckItem[] {
  const matches = (row: SheetRow, index: number) =>
    [...row.cells].filter(([, value]) => sheetColumns[index].some(label => value.startsWith(label))).map(([column]) => column);
  const header = rows.find(row => matches(row, 0).length && matches(row, 3).length);
  if (!header) throw new Error('工作表须包含「编号」和「判定条件」或「条款内容」。');
  const columns = sheetColumns.map((_, index) => matches(header, index));
  if (columns.some(matches => matches.length > 1)) throw new Error('规则表的列名有重复。');

  return ensureItems(rows.filter(row => row.number > header.number && [...row.cells.values()].some(Boolean)).map(row => {
    const [id, target, attribute, condition, limit, reference, applicability, note] =
      columns.map(([column]) => row.cells.get(column) ?? '');
    if (!id || row.formulaColumns.has(columns[0][0])) throw new Error(`第 ${row.number} 行缺少静态条款编号。`);
    const source = { document, locator: `${sheet} · 第 ${row.number} 行`,
      text: [target, attribute, condition, limit, reference, applicability, note].filter(Boolean).join('；') || '该行缺少判定内容。' };
    const base = { id, title: target || id, source };
    if (columns.some(([column]) => row.formulaColumns.has(column))) return { ...base, reason: '条款字段含公式，请提供静态条款。' };
    if (!condition && !limit) return { ...base, reason: '条款缺少判定条件或限值。' };
    const clause = parsePalClause({ id, target, attribute, condition, limit, reference, applicability, note });
    if (!clause) return { ...base, reason: '条款过长，请拆成可独立核查的条款。' };
    if (hasRoomPlacementConflict(id, limit)) return { ...base, clause, reason: roomPlacementConflict,
      plan: { kind: 'blocked' as const, gap: 'clarification' as const, reason: roomPlacementConflict } };
    return { ...base, clause, reason: '等待 PAL 编译。' };
  }));
}
