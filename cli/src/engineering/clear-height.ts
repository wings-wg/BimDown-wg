import { compareDecimalProducts } from './decimal.js';
import { validateRule, type EngineeringRule } from './index.js';
import { freezeRuleVersion, named, onlyFields, readRuleSource, type RuleSourceInputV1 } from './rule-source.js';

type ClearHeightSemanticsV1 = {
  schemaVersion: 1;
  sourceEdition: string;
  scope: 'ordinary-residential-rooms';
  exclusion: 'sloped-roof';
  lowAreaBasis: 'strictly-below-nominal-within-usable-floor-area';
  reviewer?: string;
};

export interface ClearHeightRule extends Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> {
  kind: 'clear-height-with-local-exception';
  nominalHeight: number;
  minimumHeight: number;
  maxLowAreaFraction: { numerator: number; denominator: number };
  semantics?: ClearHeightSemanticsV1;
}

const versionPrefix = 'clear-height-rule-v1-';
const lengthQuote = '(\\d+(?:\\.\\d+)?(?:毫米|mm|米|m))';
const clearHeightClause = new RegExp(`^普通卧室(?:和|及|、)起居室的完成面净高(?:不应低于|不得低于|不低于)${lengthQuote}[。;]` +
  `局部净高(?:不应低于|不得低于|不低于)${lengthQuote}[,]` +
  `净高(?:严格)?低于${lengthQuote}的面积(?:不应超过|不得超过|不超过)(?:该|本)房间使用面积的(\\d+/\\d+|\\d+(?:\\.\\d+)?%)[。;]坡屋顶房间另行核查$`);

function sourceLimits(text: string) {
  const parts = clearHeightClause.exec(text.normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/[。.]$/, ''));
  if (!parts) throw new Error('净高原文须完整表达常规限值、局部下限、低净高面积比例及坡屋顶另查。');
  const metres = (quote: string) => Number.parseFloat(quote) / (/(?:毫米|mm)$/.test(quote) ? 1000 : 1);
  const nominalHeight = metres(parts[1]);
  const minimumHeight = metres(parts[2]);
  if (metres(parts[3]) !== nominalHeight) throw new Error('低净高面积阈值须与原文常规限值一致。');
  const ratio = parts[4];
  const [whole, fraction = ''] = ratio.slice(0, -1).split('.');
  const [numerator, denominator] = ratio.endsWith('%')
    ? [Number(whole + fraction), 100 * 10 ** fraction.length] : ratio.split('/').map(Number);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator <= 0 || numerator >= denominator)
    throw new Error('净高原文缺少有效的低净高面积比例。');
  let factor = numerator;
  let remainder = denominator % factor;
  while (remainder) [factor, remainder] = [remainder, factor % remainder];
  return { nominalHeight, minimumHeight, maxLowAreaFraction: { numerator: numerator / factor, denominator: denominator / factor } };
}

export async function compileClearHeightRuleV1(input: RuleSourceInputV1, reviewer?: string) {
  const { source, sourceEdition, reviewed } = readRuleSource(input, reviewer);
  const rule = { id: input.id, kind: 'clear-height-with-local-exception', source, applicability: input.applicability, reviewed,
    ...sourceLimits(source.text), semantics: { schemaVersion: 1, sourceEdition, scope: 'ordinary-residential-rooms',
      exclusion: 'sloped-roof', lowAreaBasis: 'strictly-below-nominal-within-usable-floor-area',
      ...(reviewer !== undefined && { reviewer }) },
  } satisfies Omit<ClearHeightRule, 'version'>;
  const compiled = { ...rule, version: await freezeRuleVersion(versionPrefix, rule) };
  validateClearHeightRule(compiled);
  return compiled;
}

export interface ClearHeightEvidence {
  minimumHeight?: number;
  usableArea?: number;
  lowArea?: number;
  belowHeight: number;
  source: string;
}

export function validateClearHeightRule(rule: ClearHeightRule) {
  validateRule({ ...rule, concept: 'space.finished-clear-height', unit: 'm', operator: '>=', threshold: rule?.nominalHeight });
  const fraction = rule.maxLowAreaFraction;
  if (rule.kind !== 'clear-height-with-local-exception' || !Number.isFinite(rule.minimumHeight) ||
      !(rule.minimumHeight > 0 && rule.minimumHeight < rule.nominalHeight) || !fraction ||
      !Number.isSafeInteger(fraction.numerator) || !Number.isSafeInteger(fraction.denominator) ||
      !(fraction.numerator > 0 && fraction.numerator < fraction.denominator)) {
    throw new Error('净高规则需要有效的常规限值、局部下限和面积比例。');
  }
  const { semantics } = rule;
  if (semantics === undefined && !rule.version.startsWith(versionPrefix)) return;
  if (!semantics || !/^clear-height-rule-v1-[a-f0-9]{64}$/.test(rule.version) || semantics.schemaVersion !== 1 ||
      !named(semantics.sourceEdition) || semantics.scope !== 'ordinary-residential-rooms' || semantics.exclusion !== 'sloped-roof' ||
      semantics.lowAreaBasis !== 'strictly-below-nominal-within-usable-floor-area' ||
      (rule.reviewed ? !named(semantics.reviewer) : semantics.reviewer !== undefined) ||
      !onlyFields(semantics, ['schemaVersion', 'sourceEdition', 'scope', 'exclusion', 'lowAreaBasis', 'reviewer']) ||
      !onlyFields(rule.source, ['document', 'locator', 'text']) || !onlyFields(fraction, ['numerator', 'denominator']) ||
      !onlyFields(rule, ['id', 'kind', 'version', 'reviewed', 'source', 'applicability', 'nominalHeight', 'minimumHeight', 'maxLowAreaFraction', 'semantics']))
    throw new Error('净高规则 v1 的适用范围、例外或审核信息无效。');
  const limits = sourceLimits(rule.source.text);
  if (limits.nominalHeight !== rule.nominalHeight || limits.minimumHeight !== rule.minimumHeight ||
      limits.maxLowAreaFraction.numerator !== fraction.numerator || limits.maxLowAreaFraction.denominator !== fraction.denominator)
    throw new Error('净高限值或面积比例与原文不一致。');
}

export async function validateClearHeightRuleVersion(rule: ClearHeightRule) {
  validateClearHeightRule(rule);
  if (!rule.semantics) return;
  const { version, ...body } = rule;
  if (version !== await freezeRuleVersion(versionPrefix, body)) throw new Error('净高规则内容与冻结版本不一致。');
}

/** Areas use the same finished usable-floor boundary. The low area is strictly below the nominal height. */
export function checkClearHeight(rule: ClearHeightRule, data: ClearHeightEvidence) {
  validateClearHeightRule(rule);
  const indeterminate = (reason: string) => ({ status: 'indeterminate' as const, reason });
  if (!rule.reviewed) return indeterminate('净高规则待审核。');
  const { minimumHeight, usableArea, lowArea } = data;
  if (!data.source.trim() || data.belowHeight !== rule.nominalHeight ||
      minimumHeight === undefined || usableArea === undefined || lowArea === undefined)
    return indeterminate('请填写最低净高、房间使用面积、对应限值的低净高面积和证据来源。');
  if (![minimumHeight, usableArea, lowArea].every(Number.isFinite) ||
      minimumHeight <= 0 || usableArea <= 0 || lowArea < 0 || lowArea > usableArea)
    return indeterminate('净高和使用面积须大于 0，低净高面积须介于 0 和使用面积之间。');
  if (minimumHeight >= rule.nominalHeight && lowArea > 0)
    return indeterminate('最低净高达到常规限值，但录入了低净高面积，请核对证据。');

  const { numerator, denominator } = rule.maxLowAreaFraction;
  const belowMinimum = minimumHeight < rule.minimumHeight;
  const exceedsArea = compareDecimalProducts(lowArea, denominator, usableArea, numerator) > 0n;
  const failures = [belowMinimum ? '最低净高低于局部下限' : '', exceedsArea ? '低净高面积占比超过限值' : ''].filter(Boolean);
  return {
    status: failures.length ? 'fail' as const : 'pass' as const,
    reason: failures.join('；'),
    evidence: { minimumHeight, usableArea, lowArea, belowHeight: data.belowHeight, ratio: lowArea / usableArea, source: data.source },
  };
}
