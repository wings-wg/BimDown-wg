import { validateRule, type EngineeringRule } from './index.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';
import { TOOL_PROFILES, toolId, type ToolRecipe } from './tool-recipes.js';

export const STRUCTURAL_THICKNESS = 'slab.cast-in-place-solid-structural-thickness';
const profile = TOOL_PROFILES[STRUCTURAL_THICKNESS];
export const slabThicknessRecipe: ToolRecipe = {
  concept: STRUCTURAL_THICKNESS, operation: 'difference', inputs: [profile.inputs.upper, profile.inputs.lower],
};
export const slabThicknessToolId = toolId(slabThicknessRecipe);
const versionPrefix = 'slab-thickness-rule-v1-';

export type SlabThicknessRuleV1 = EngineeringRule & {
  targetTable: typeof profile.table;
  registeredToolId: string;
  semantics: {
    schemaVersion: 1;
    scope: 'non-cantilever-cast-in-place-solid-slab';
    measurement: 'structural-thickness-excluding-finishes';
    sourceEdition: string;
    quote: string;
    reviewer?: string;
  };
};

export function hasSlabThicknessSource(rule: EngineeringRule | null | undefined) {
  return !!rule && (typeof rule.version === 'string' && rule.version.startsWith(versionPrefix) ||
    rule.concept === STRUCTURAL_THICKNESS && Object.hasOwn(rule, 'semantics'));
}

function sourceMinimum(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/[。.]$/, '');
  const match = /^非悬挑现浇实心楼板的有效结构层厚度(?:不应小于|不得小于|不小于|不应低于)(\d+(?:\.\d+)?)(毫米|mm|米|m)$/.exec(normalized);
  if (!match) throw new Error('楼板原文须明确非悬挑现浇实心楼板及有效结构层厚度下限。其他分档或例外须另行澄清。');
  const threshold = Number(match[1]) / (['mm', '毫米'].includes(match[2]) ? 1000 : 1);
  if (!Number.isFinite(threshold) || threshold <= 0) throw new Error('楼板原文的厚度下限须为正的有限值。');
  return { threshold, quote: match[1] + match[2] };
}

export async function compileSlabThicknessRuleV1(input: RuleSourceInputV1, reviewer?: string) {
  const { source, sourceEdition, reviewed } = readRuleSource(input, reviewer);
  const { threshold, quote } = sourceMinimum(source.text);
  const body = { id: input.id, source, applicability: input.applicability, reviewed, threshold, operator: '>=',
    unit: 'm', concept: STRUCTURAL_THICKNESS, targetTable: profile.table, registeredToolId: slabThicknessToolId,
    semantics: { schemaVersion: 1, scope: 'non-cantilever-cast-in-place-solid-slab',
      measurement: 'structural-thickness-excluding-finishes', sourceEdition, quote, ...(reviewer !== undefined && { reviewer }) },
  } satisfies Omit<SlabThicknessRuleV1, 'version'>;
  const rule = { ...body, version: await freezeRuleVersion(versionPrefix, body) };
  validateSlabThicknessSource(rule);
  return rule;
}

export function validateSlabThicknessSource(rule: EngineeringRule) {
  validateRule(rule);
  if (!hasSlabThicknessSource(rule)) return;
  const { semantics, targetTable, registeredToolId } = rule as SlabThicknessRuleV1;
  if (!semantics || !/^slab-thickness-rule-v1-[a-f0-9]{64}$/.test(rule.version) || semantics.schemaVersion !== 1 ||
      rule.concept !== STRUCTURAL_THICKNESS || rule.operator !== '>=' || rule.unit !== 'm' || targetTable !== profile.table ||
      registeredToolId !== slabThicknessToolId || semantics.scope !== 'non-cantilever-cast-in-place-solid-slab' ||
      semantics.measurement !== 'structural-thickness-excluding-finishes' || !named(semantics.sourceEdition) ||
      (rule.reviewed ? !named(semantics.reviewer) : semantics.reviewer !== undefined) ||
      !onlyFields(rule, ['id', 'version', 'reviewed', 'source', 'applicability', 'concept', 'operator', 'threshold', 'unit', 'targetTable', 'registeredToolId', 'semantics']) ||
      !onlyFields(rule.source, ['document', 'locator', 'text']) ||
      !onlyFields(semantics, ['schemaVersion', 'scope', 'measurement', 'sourceEdition', 'quote', 'reviewer']))
    throw new Error('楼板规则 v1 的适用范围、量测口径、工具版本或审核信息无效。');
  const original = sourceMinimum(rule.source.text);
  if (original.threshold !== rule.threshold || original.quote !== semantics.quote)
    throw new Error('楼板结构层厚度限值与原文不一致。');
}

export async function validateSlabThicknessRuleVersion(rule: EngineeringRule) {
  validateSlabThicknessSource(rule);
  if (!hasSlabThicknessSource(rule)) return;
  const { version, ...body } = rule;
  if (version !== await freezeRuleVersion(versionPrefix, body)) throw new Error('楼板规则内容与冻结版本不一致。');
}
