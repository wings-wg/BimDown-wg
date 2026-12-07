import { validateRule, type EngineeringRule } from './index.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';

export const STAIR_HEADROOM_EXECUTOR = 'component-minimum@2';
export const stairHeadroomBranches = {
  flight: { label: '梯段', concept: 'stair.flight-minimum-headroom' },
  landing: { label: '平台', concept: 'stair.landing-minimum-headroom' },
} as const;
export type StairHeadroomBranch = keyof typeof stairHeadroomBranches;
export const stairHeadroomTables = { stair: 'flight', stair_run: 'flight', stair_landing: 'landing' } as const;

type StairHeadroomSemanticsV1 = {
  schemaVersion: 1;
  sourceEdition: string;
  executor: typeof STAIR_HEADROOM_EXECUTOR;
  measurement: 'minimum-vertical-headroom-with-structure-and-services-coverage';
  quotes: Record<StairHeadroomBranch, string>;
  reviewer?: string;
};

export type ComponentMinimumRule = Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> & {
  kind: 'component-minimum';
  profile: 'stair-headroom';
  thresholds: Record<StairHeadroomBranch, number>;
  semantics?: StairHeadroomSemanticsV1;
};

const versionPrefix = 'stair-headroom-rule-v1-';
const measurement = 'minimum-vertical-headroom-with-structure-and-services-coverage';
const numeric = /^((?:楼梯)?梯段|(?:楼梯)?平台)(?:处)?(净高|净空)?(低于|小于|不低于|不应低于|不得低于|不少于|不小于|不应小于|不得小于|至少|≥)(\d+(?:\.\d+)?(?:毫米|mm|米|m))(判fail)?$/;

export function parseStairHeadroomFragment(fragment: string) {
  const match = numeric.exec(fragment);
  if (!match) return undefined;
  const branch: StairHeadroomBranch = match[1].endsWith('梯段') ? 'flight' : 'landing';
  return { branch, explicitMetric: !!match[2], below: match[3] === '低于' || match[3] === '小于', quote: match[4], failed: !!match[5] };
}

function sourceBranches(text: string) {
  const decoded = new Map<StairHeadroomBranch, { threshold: number; quote: string }>();
  const fragments = text.normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/[。.]$/, '').split(/[;,。]/);
  const invalid = () => new Error('楼梯净空原文须分别明确梯段和平台净高下限，附加部位或例外须另行澄清。');
  for (const fragment of fragments) {
    const match = parseStairHeadroomFragment(fragment);
    if (!match?.explicitMetric || match.below || match.failed || decoded.has(match.branch)) throw invalid();
    const threshold = Number.parseFloat(match.quote) / (/(?:毫米|mm)$/.test(match.quote) ? 1000 : 1);
    if (!Number.isFinite(threshold) || threshold <= 0) throw invalid();
    decoded.set(match.branch, { quote: match.quote, threshold });
  }
  const flight = decoded.get('flight');
  const landing = decoded.get('landing');
  if (!flight || !landing) throw invalid();
  return { thresholds: { flight: flight.threshold, landing: landing.threshold }, quotes: { flight: flight.quote, landing: landing.quote } };
}

export async function compileStairHeadroomRuleV1(input: RuleSourceInputV1, reviewer?: string) {
  const { source, sourceEdition, reviewed } = readRuleSource(input, reviewer);
  const { thresholds, quotes } = sourceBranches(source.text);
  const body = { id: input.id, source, applicability: input.applicability, reviewed, thresholds,
    kind: 'component-minimum', profile: 'stair-headroom', semantics: { schemaVersion: 1, sourceEdition,
      executor: STAIR_HEADROOM_EXECUTOR, measurement, quotes, ...(reviewer !== undefined && { reviewer }) },
  } satisfies Omit<ComponentMinimumRule, 'version'>;
  const rule = { ...body, version: await freezeRuleVersion(versionPrefix, body) };
  validateComponentMinimum(rule);
  return rule;
}

export function validateComponentMinimum(rule: ComponentMinimumRule) {
  if (rule?.kind !== 'component-minimum' || rule.profile !== 'stair-headroom' || !rule.thresholds ||
      Object.keys(rule.thresholds).length !== Object.keys(stairHeadroomBranches).length)
    throw new Error('分档规则缺少已注册的楼梯净空量测口径。');
  for (const [branch, config] of Object.entries(stairHeadroomBranches)) {
    const threshold = rule.thresholds[branch as StairHeadroomBranch];
    if (!Object.hasOwn(rule.thresholds, branch) || !Number.isFinite(threshold) || threshold <= 0)
      throw new Error(`缺少有效的${config.label}净高下限。`);
    validateRule({ ...rule, concept: config.concept, unit: 'm', operator: '>=', threshold });
  }
  const { semantics } = rule;
  if (semantics === undefined && !rule.version.startsWith(versionPrefix)) return;
  if (!semantics || !/^stair-headroom-rule-v1-[a-f0-9]{64}$/.test(rule.version) || semantics.schemaVersion !== 1 ||
      !named(semantics.sourceEdition) || semantics.measurement !== measurement || semantics.executor !== STAIR_HEADROOM_EXECUTOR ||
      (rule.reviewed ? !named(semantics.reviewer) : semantics.reviewer !== undefined) ||
      !onlyFields(rule, ['id', 'kind', 'profile', 'version', 'reviewed', 'source', 'applicability', 'thresholds', 'semantics']) ||
      !onlyFields(rule.source, ['document', 'locator', 'text']) || !semantics.quotes || !onlyFields(semantics.quotes, ['flight', 'landing']) ||
      !onlyFields(semantics, ['schemaVersion', 'sourceEdition', 'executor', 'measurement', 'quotes', 'reviewer']))
    throw new Error('楼梯净空规则 v1 的部位、量测口径、工具版本或审核信息无效。');
  const original = sourceBranches(rule.source.text);
  for (const branch of ['flight', 'landing'] as const) {
    if (original.thresholds[branch] !== rule.thresholds[branch] || original.quotes[branch] !== semantics.quotes[branch])
      throw new Error('楼梯部位净高限值与原文不一致。');
  }
}

export async function validateStairHeadroomRuleVersion(rule: ComponentMinimumRule) {
  validateComponentMinimum(rule);
  if (!rule.semantics) return;
  const { version, ...body } = rule;
  if (version !== await freezeRuleVersion(versionPrefix, body)) throw new Error('楼梯净空规则内容与冻结版本不一致。');
}
