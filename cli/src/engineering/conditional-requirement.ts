import { validateRule, type EngineeringRule } from './index.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';

export const WINDOW_SILL_HEIGHT = 'window.sill-clear-height';
export const WINDOW_PROTECTION_TOOL = 'conditional-requirement@2';
export type WindowRuleSourceV1 = RuleSourceInputV1['source'];
type WindowSemanticsV1 = {
  schemaVersion: 1;
  sourceEdition: string;
  trigger: { concept: typeof WINDOW_SILL_HEIGHT; operator: '<'; unit: 'm'; quote: string };
  requirement: 'guard-at-same-location';
  exceptions: [];
  reviewer?: string;
};
export type ConditionalRequirementRule = Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> & {
  kind: 'conditional-requirement';
  profile: 'window-sill-protection';
  sillThreshold: number;
  semantics?: WindowSemanticsV1;
};

export function parseWindowProtectionText(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/[。.]$/, '');
  const prefix = '^(?:住宅)?(外窗)?窗台(净高)?(?:严格)?(?:低于|小于)';
  const amount = '(\\d+(?:\\.\\d+)?(?:毫米|mm|米|m))';
  const failure = new RegExp(`${prefix}${amount}且(?:无防护(?:措施)?|未设置?防护(?:措施)?)判fail$`);
  const requirement = new RegExp(`${prefix}${amount}(?:的部位|时)?[，,]?(?:同一部位)?(?:应|须|必须)(?:设置?|有)防护(?:措施)?$`);
  const positive = requirement.exec(normalized);
  const match = positive ?? failure.exec(normalized);
  return match && { exterior: !!match[1], clearHeight: !!match[2], quote: match[3], required: !!positive };
}

function sourceTrigger(text: string) {
  const parsed = parseWindowProtectionText(text);
  if (!parsed?.exterior || !parsed.clearHeight || !parsed.required)
    throw new Error('规则原文须完整表达外窗窗台净高严格低于限值时应设防护。其他条件或例外须另行澄清。');
  const millimetres = /(?:mm|毫米)$/.test(parsed.quote);
  const value = Number.parseFloat(parsed.quote) / (millimetres ? 1000 : 1);
  return { quote: parsed.quote, value };
}

const versionPrefix = 'window-rule-v1-';

/** Builds the first source-bound rule profile from a complete supported excerpt. */
export async function compileWindowRuleV1(input: RuleSourceInputV1, reviewer?: string) {
  const { source, sourceEdition, reviewed } = readRuleSource(input, reviewer);
  const trigger = sourceTrigger(source.text);
  const rule = { id: input.id, kind: 'conditional-requirement', profile: 'window-sill-protection',
    applicability: input.applicability, source, sillThreshold: trigger.value,
    reviewed, semantics: { schemaVersion: 1,
      sourceEdition, trigger: { concept: WINDOW_SILL_HEIGHT, operator: '<', unit: 'm', quote: trigger.quote },
      requirement: 'guard-at-same-location', exceptions: [], ...(reviewer !== undefined && { reviewer }) },
  } satisfies Omit<ConditionalRequirementRule, 'version'>;
  const compiled = { ...rule, version: await freezeRuleVersion(versionPrefix, rule) };
  validateConditionalRequirement(compiled);
  return compiled;
}

export function validateConditionalRequirement(rule: ConditionalRequirementRule) {
  if (rule?.kind !== 'conditional-requirement' || rule.profile !== 'window-sill-protection' ||
      !Number.isFinite(rule.sillThreshold) || rule.sillThreshold <= 0)
    throw new Error('外窗防护规则缺少有效的净高触发限值。');
  validateRule({ ...rule, concept: WINDOW_SILL_HEIGHT, unit: 'm', operator: '>=', threshold: rule.sillThreshold });
  const { semantics } = rule;
  if (semantics === undefined && !rule.version.startsWith(versionPrefix)) return;
  if (!semantics || !/^window-rule-v1-[a-f0-9]{64}$/.test(rule.version) || semantics.schemaVersion !== 1 ||
      !named(semantics.sourceEdition) || semantics.requirement !== 'guard-at-same-location' ||
      !Array.isArray(semantics.exceptions) || semantics.exceptions.length !== 0 ||
      semantics.trigger?.concept !== WINDOW_SILL_HEIGHT || semantics.trigger.operator !== '<' || semantics.trigger.unit !== 'm' ||
      (rule.reviewed ? !named(semantics.reviewer) : semantics.reviewer !== undefined) ||
      !onlyFields(rule, ['id', 'version', 'reviewed', 'source', 'applicability', 'kind', 'profile', 'sillThreshold', 'semantics']) ||
      !onlyFields(rule.source, ['document', 'locator', 'text']) ||
      !onlyFields(semantics, ['schemaVersion', 'sourceEdition', 'trigger', 'requirement', 'exceptions', 'reviewer']) ||
      !onlyFields(semantics.trigger, ['concept', 'operator', 'unit', 'quote']))
    throw new Error('外窗规则 v1 的条件、分支或审核信息无效。');
  const trigger = sourceTrigger(rule.source.text);
  if (trigger.value !== rule.sillThreshold || trigger.quote !== semantics.trigger.quote)
    throw new Error('外窗规则的触发限值与原文不一致。');
}

export async function validateWindowRuleVersion(rule: ConditionalRequirementRule) {
  validateConditionalRequirement(rule);
  if (!rule.semantics) return;
  const { version, ...body } = rule;
  if (version !== await freezeRuleVersion(versionPrefix, body)) throw new Error('外窗规则内容与冻结版本不一致。');
}
