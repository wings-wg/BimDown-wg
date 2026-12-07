import { validateRule, type EngineeringRule } from './index.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';
import { toolId } from './tool-recipes.js';

export const DOOR_WIDTH = 'door.effective-clear-width';
export const DOOR_WIDTH_TOOL = toolId({ concept: DOOR_WIDTH, operation: 'read', inputs: [DOOR_WIDTH] });
export const doorUses = { entrance: '户门', habitable: '居室门', kitchen: '厨房门', bathroom: '卫生间门' } as const;
export type DoorUse = keyof typeof doorUses;
export type DoorThresholds = Record<DoorUse, number>;
type DoorWidthSemanticsV1 = {
  schemaVersion: 1;
  sourceEdition: string;
  measurement: 'effective-clear-width-at-reviewed-opening-angle-and-line';
  quotes: Record<DoorUse, string>;
  reviewer?: string;
};
export type DoorWidthRule = Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> & {
  kind: 'door-clear-width-by-use';
  thresholds: DoorThresholds;
  registeredToolId: string;
  semantics?: DoorWidthSemanticsV1;
};

const keys = Object.keys(doorUses) as DoorUse[];
const labels = new Map<string, DoorUse>(keys.map(use => [doorUses[use], use]));
for (const use of keys) if (use !== 'entrance') labels.set(doorUses[use].slice(0, -1), use);
const usePattern = [...labels.keys()].join('|');
const amount = '([0-9]+(?:\\.[0-9]+)?(?:毫米|mm|米|m))';
const branch = new RegExp(`^(${usePattern})(通行净宽|有效通行净宽|净宽)?(不(?:少|小)于|不应小于|不得小于|至少|低于)${amount}(判fail)?$`);
const versionPrefix = 'door-width-rule-v1-';

/** Each number must belong to its own recognized branch. The v1 source requires the effective width wording in every branch. */
export function parseDoorWidthBranches(text: string, sourceBound = false) {
  const fragments = text.normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/[。.]$/, '').split(/[、,;]/);
  const failureColumn = !sourceBound && fragments.at(-1)?.endsWith('判fail') === true;
  const decoded = new Map<DoorUse, { threshold: number; quote: string }>();
  for (const fragment of fragments) {
    const match = branch.exec(fragment);
    const use = match && labels.get(match[1]);
    if (!match || !use || decoded.has(use) || (match[3] === '低于') !== failureColumn ||
        sourceBound && (match[2] !== '有效通行净宽' || match[5] || match[1] !== doorUses[use])) return undefined;
    const quote = match[4];
    const threshold = Number.parseFloat(quote) / (/(?:毫米|mm)$/.test(quote) ? 1000 : 1);
    if (!Number.isFinite(threshold) || threshold <= 0) return undefined;
    decoded.set(use, { threshold, quote });
  }
  if (decoded.size !== keys.length) return undefined;
  return Object.fromEntries(decoded) as Record<DoorUse, { threshold: number; quote: string }>;
}

function parsedSource(text: string) {
  const result = parseDoorWidthBranches(text, true);
  if (!result) throw new Error('门净宽原文须完整列出四类门的有效通行净宽下限，附加分档或例外须另行澄清。');
  return result;
}

export async function compileDoorWidthRuleV1(input: RuleSourceInputV1, reviewer?: string) {
  const { source, sourceEdition, reviewed } = readRuleSource(input, reviewer);
  const decoded = parsedSource(source.text);
  const body = { id: input.id, kind: 'door-clear-width-by-use', source, applicability: input.applicability,
    reviewed, registeredToolId: DOOR_WIDTH_TOOL,
    thresholds: Object.fromEntries(keys.map(use => [use, decoded[use].threshold])) as DoorThresholds,
    semantics: { schemaVersion: 1, sourceEdition, measurement: 'effective-clear-width-at-reviewed-opening-angle-and-line',
      quotes: Object.fromEntries(keys.map(use => [use, decoded[use].quote])) as Record<DoorUse, string>,
      ...(reviewer !== undefined && { reviewer }) },
  } satisfies Omit<DoorWidthRule, 'version'>;
  const rule = { ...body, version: await freezeRuleVersion(versionPrefix, body) };
  validateDoorWidthRule(rule);
  return rule;
}

export function validateDoorWidthRule(rule: DoorWidthRule) {
  if (rule?.kind !== 'door-clear-width-by-use' || !rule.thresholds ||
      Object.keys(rule.thresholds).length !== keys.length || rule.registeredToolId !== DOOR_WIDTH_TOOL)
    throw new Error('门净宽规则需要四类门的限值和已注册的有效通行净宽工具。');
  for (const key of keys) {
    if (!(rule.thresholds[key] > 0)) throw new Error('门净宽限值须为正数。');
    validateRule({ ...rule, concept: DOOR_WIDTH, unit: 'm', operator: '>=', threshold: rule.thresholds[key] });
  }
  const { semantics } = rule;
  if (semantics === undefined && !rule.version.startsWith(versionPrefix)) return;
  if (!semantics || !/^door-width-rule-v1-[a-f0-9]{64}$/.test(rule.version) || semantics.schemaVersion !== 1 ||
      semantics.measurement !== 'effective-clear-width-at-reviewed-opening-angle-and-line' || !named(semantics.sourceEdition) ||
      (rule.reviewed ? !named(semantics.reviewer) : semantics.reviewer !== undefined) || !semantics.quotes ||
      !onlyFields(semantics.quotes, keys) || !onlyFields(semantics, ['schemaVersion', 'sourceEdition', 'measurement', 'quotes', 'reviewer']) ||
      !onlyFields(rule.source, ['document', 'locator', 'text']) ||
      !onlyFields(rule, ['id', 'kind', 'version', 'reviewed', 'source', 'applicability', 'registeredToolId', 'thresholds', 'semantics']))
    throw new Error('门净宽规则 v1 的量测口径、工具版本或审核信息无效。');
  const original = parsedSource(rule.source.text);
  if (keys.some(use => original[use].threshold !== rule.thresholds[use] || original[use].quote !== semantics.quotes[use]))
    throw new Error('门用途分档的净宽限值与原文不一致。');
}

export async function validateDoorWidthRuleVersion(rule: DoorWidthRule) {
  validateDoorWidthRule(rule);
  if (!rule.semantics) return;
  const { version, ...body } = rule;
  if (version !== await freezeRuleVersion(versionPrefix, body)) throw new Error('门净宽规则内容与冻结版本不一致。');
}
