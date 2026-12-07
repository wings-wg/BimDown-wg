import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkClearHeight, compileClearHeightRuleV1, validateClearHeightRuleVersion, type ClearHeightRule } from './clear-height.js';
import type { RuleSourceInputV1 } from './rule-source.js';

const rule: ClearHeightRule = {
  id: 'synthetic-local-clearance', version: '1', reviewed: true,
  kind: 'clear-height-with-local-exception',
  source: { document: 'synthetic', locator: 'example', text: 'Test local clearance with a limited low area' },
  applicability: 'ordinary rooms in the synthetic project',
  nominalHeight: 2.6, minimumHeight: 2.2, maxLowAreaFraction: { numerator: 1, denominator: 3 },
};
const datum = { minimumHeight: 2.2, usableArea: 12, lowArea: 4, belowHeight: 2.6, source: 'Synthetic section and plan' };
const source = (): RuleSourceInputV1 => JSON.parse(readFileSync(
  new URL('../../../research/benchmarks/jt02-clear-height-rule-source.json', import.meta.url), 'utf8'));

describe('clear height with a local exception', () => {
  it('freezes full source content and normalizes mixed units and equivalent ratios', async () => {
    const input = source();
    const adopted = await compileClearHeightRuleV1(input, '合成审核');
    expect(adopted).toMatchObject({ nominalHeight: 2.6, minimumHeight: 2.2, maxLowAreaFraction: { numerator: 1, denominator: 3 },
      semantics: { exclusion: 'sloped-roof', lowAreaBasis: 'strictly-below-nominal-within-usable-floor-area' } });
    expect(checkClearHeight(adopted, datum).status).toBe('pass');
    expect(checkClearHeight(adopted, { ...datum, lowArea: 4.001 }).status).toBe('fail');
    const variant = (ratio: string) => compileClearHeightRuleV1({ ...input, source: { ...input.source,
      text: input.source.text.replace('1/3', ratio).replace('2200 毫米', '2.200 m') } }, '合成审核');
    const [decimal, fractional] = await Promise.all([variant('25.00%'), variant('1/4')]);
    expect(decimal.maxLowAreaFraction).toEqual(fractional.maxLowAreaFraction);
    expect(decimal.version).not.toBe(fractional.version);
    await expect(validateClearHeightRuleVersion({ ...adopted, source: { ...adopted.source, locator: 'changed location' } })).rejects.toThrow('冻结版本');
    await expect(validateClearHeightRuleVersion({ ...adopted, minimumHeight: 2.1 })).rejects.toThrow('与原文不一致');
    expect(checkClearHeight(await compileClearHeightRuleV1(input), datum).status).toBe('indeterminate');
  });

  it('requires the same nominal and low-area thresholds, the correct denominator and the roof exclusion', async () => {
    const input = source();
    for (const text of [input.source.text.replace('2600 mm', '2500 mm'), input.source.text.replace('使用面积', '建筑面积'),
      input.source.text.replace('坡屋顶房间另行核查。', ''), input.source.text.replace('净高低于', '净高不高于'),
      `${input.source.text} 特殊楼层另按其他限值。`])
      await expect(compileClearHeightRuleV1({ ...input, source: { ...input.source, text } })).rejects.toThrow('原文');
  });
  it('accepts exact lower height and area limits without rounding to a percent', () => {
    expect(checkClearHeight(rule, datum).status).toBe('pass');
    expect(checkClearHeight(rule, { ...datum, usableArea: 0.3, lowArea: 0.1 }).status).toBe('pass');
    expect(checkClearHeight(rule, { ...datum, minimumHeight: 2.6, lowArea: 0 }).status).toBe('pass');
  });

  it('reports minimum-height and area violations independently', () => {
    expect(checkClearHeight(rule, { ...datum, minimumHeight: 2.19 })).toMatchObject({
      status: 'fail', reason: '最低净高低于局部下限',
    });
    expect(checkClearHeight(rule, { ...datum, lowArea: 4.001 })).toMatchObject({
      status: 'fail', reason: '低净高面积占比超过限值',
    });
  });

  it('blocks mismatched thresholds, missing evidence and inconsistent area or height', () => {
    for (const evidence of [{ ...datum, belowHeight: 2.7 }, { ...datum, source: '' }, { ...datum, lowArea: undefined },
      { ...datum, lowArea: 13 }, { ...datum, usableArea: 0 }, { ...datum, minimumHeight: 2.65 }])
      expect(checkClearHeight(rule, evidence).status).toBe('indeterminate');
    expect(checkClearHeight({ ...rule, reviewed: false }, datum).status).toBe('indeterminate');
  });
});
