import type { EngineeringRule } from './index.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';

export const GROUPED_COUNT_TOOL = 'grouped-count-minimum@1';
export const groupedCountProfiles = {
  'stretcher-elevators': { title: '担架电梯配置', group: '住宅单元', member: '电梯',
    checks: ['cabin', 'shaft', 'clearDoorWidth'] },
  'ev-ready-fixed-parking': { title: '固定车位充电条件', group: '整项目', member: '固定车位',
    checks: ['installed', 'reserved', 'powerCapacity', 'cableTraySpare'] },
} as const;
export type GroupedCountProfile = keyof typeof groupedCountProfiles;
type StretcherElevatorSemanticsV1 = {
  schemaVersion: 1;
  sourceEdition: string;
  executor: typeof GROUPED_COUNT_TOOL;
  scope: 'each-residential-unit-with-elevators';
  quote: string;
  reviewer?: string;
};
export type GroupedCountRule = Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> & {
  kind: 'grouped-count-minimum';
  profile: GroupedCountProfile;
  minimum: number;
  semantics?: StretcherElevatorSemanticsV1;
};

const versionPrefix = 'stretcher-elevator-rule-v1-';
const scope = 'each-residential-unit-with-elevators';

export function parseStretcherMinimum(text: string, sourceBound = false) {
  const normalized = text.normalize('NFKC').replace(/\s+/g, '').replace(/[。.]$/, '');
  const match = /^(每单元|每个设电梯的住宅单元)(?:至少|不少于)(\d+)台可容纳担架的电梯$/.exec(normalized);
  if (!match || sourceBound && match[1] === '每单元') return undefined;
  const minimum = Number(match[2]);
  if (!Number.isSafeInteger(minimum) || minimum <= 0) return undefined;
  return { minimum, quote: match[2] };
}

export async function compileStretcherElevatorRuleV1(input: RuleSourceInputV1, reviewer?: string) {
  const { source, sourceEdition, reviewed } = readRuleSource(input, reviewer);
  const original = parseStretcherMinimum(source.text, true);
  if (!original) throw new Error('担架电梯原文须明确每个设电梯的住宅单元及最低台数。附加条件或例外须另行澄清。');
  const body = { id: input.id, source, applicability: input.applicability, reviewed, minimum: original.minimum,
    kind: 'grouped-count-minimum', profile: 'stretcher-elevators', semantics: { schemaVersion: 1,
      sourceEdition, executor: GROUPED_COUNT_TOOL, scope, quote: original.quote, ...(reviewer !== undefined && { reviewer }) },
  } satisfies Omit<GroupedCountRule, 'version'>;
  const rule = { ...body, version: await freezeRuleVersion(versionPrefix, body) };
  validateGroupedCountRule(rule);
  return rule;
}

export function validateGroupedCountRule(rule: GroupedCountRule) {
  if (rule?.kind !== 'grouped-count-minimum' || !Object.hasOwn(groupedCountProfiles, rule.profile) ||
      !Number.isSafeInteger(rule.minimum) || rule.minimum <= 0 ||
      (rule.profile === 'ev-ready-fixed-parking' && rule.minimum !== 100) || typeof rule.reviewed !== 'boolean' ||
      ![rule.id, rule.version, rule.applicability, rule.source?.document, rule.source?.locator, rule.source?.text].every(named))
    throw new Error('分组计数规则缺少有效的审核范围、依据或限值。');
  const { semantics } = rule;
  if (semantics === undefined && !rule.version.startsWith(versionPrefix)) return;
  if (!semantics || !/^stretcher-elevator-rule-v1-[a-f0-9]{64}$/.test(rule.version) || semantics.schemaVersion !== 1 ||
      rule.profile !== 'stretcher-elevators' || semantics.scope !== scope || semantics.executor !== GROUPED_COUNT_TOOL ||
      !named(semantics.sourceEdition) || (rule.reviewed ? !named(semantics.reviewer) : semantics.reviewer !== undefined) ||
      !onlyFields(rule, ['id', 'kind', 'profile', 'version', 'reviewed', 'source', 'applicability', 'minimum', 'semantics']) ||
      !onlyFields(rule.source, ['document', 'locator', 'text']) ||
      !onlyFields(semantics, ['schemaVersion', 'sourceEdition', 'executor', 'scope', 'quote', 'reviewer']))
    throw new Error('担架电梯规则 v1 的分组范围、工具版本或审核信息无效。');
  const original = parseStretcherMinimum(rule.source.text, true);
  if (!original || original.minimum !== rule.minimum || original.quote !== semantics.quote)
    throw new Error('担架电梯每组最低台数或适用范围与原文不一致。');
}

export async function validateGroupedCountRuleVersion(rule: GroupedCountRule) {
  validateGroupedCountRule(rule);
  if (!rule.semantics) return;
  const { version, ...body } = rule;
  if (version !== await freezeRuleVersion(versionPrefix, body)) throw new Error('担架电梯规则内容与冻结版本不一致。');
}
