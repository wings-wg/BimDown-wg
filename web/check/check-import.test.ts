import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bindLocalStoreyHeight, bindPalPlan, importJsonRules, importVerifiedJsonRules, importSheetRules, importTextRule, type SheetRow } from './check-import.js';
import { compileRulePackageV1, type RulePackageEntryV1 } from './core/rule-package.js';
import { toolId, type ToolEntry, type ToolRecipe } from './core/tool-recipes.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { replayModelCheck, runModelCheckWithReplay } from './check-replay.js';
import { buildModelCheckWorklist } from './export-feedback.js';
import { HEIGHT, validatePalResponse } from './pal-plan.js';

function row(number: number, values: string[], formulaColumns: number[] = []): SheetRow {
  return { number, cells: new Map(values.map((value, index) => [index + 1, value])), formulaColumns: new Set(formulaColumns) };
}
const header = row(1, ['条款编号', '条款正文', '适用范围']);
const wording = '从本层楼面至楼上对应楼面，距离至多 3.45 m。';
const scope = '已复核的住宅楼层';
const source = (condition = wording, formulas: number[] = []) =>
  importSheetRules('synthetic.xlsx', '条款', [header, row(9, ['NEW-19', condition, scope], formulas)])[0];
const proposal = {
  id: 'NEW-19', kind: 'scalar', concept: HEIGHT, scope: 'project-storeys', operator: '<=', threshold: '3.45 m',
};
const validate = (candidate: unknown, item = source()) =>
  validatePalResponse(JSON.stringify({ rules: [candidate] }), [item.clause!])[0].plan;

it('verifies a mixed frozen package before admitting reviewed rules and replaying the checks', async () => {
  const fixture = new URL('../../../../research/benchmarks/', import.meta.url);
  const read = (name: string) => JSON.parse(readFileSync(new URL(name, fixture), 'utf8'));
  const entries: RulePackageEntryV1[] = read('engineering-rule-package-source.json').entries
    .map(({ profile, sourceFile, reviewer }: { profile: RulePackageEntryV1['profile']; sourceFile: string; reviewer?: string }) =>
      ({ profile, source: read(sourceFile), reviewer }));
  const packet = await compileRulePackageV1(entries);
  const text = JSON.stringify(packet);
  expect(() => importJsonRules(text)).toThrow('核验');
  await expect(importVerifiedJsonRules(JSON.stringify({ ...packet, rules: packet.rules.slice(1) }))).rejects.toThrow('摘要不一致');
  await expect(importVerifiedJsonRules(JSON.stringify({ ...packet, kind: 'changed' }))).rejects.toThrow('版本或摘要格式');
  const door = 'door.effective-clear-width';
  const recipes: ToolRecipe[] = [
    { concept: door, operation: 'read', inputs: [door] },
    { concept: 'slab.cast-in-place-solid-structural-thickness', operation: 'difference', inputs: ['slab.structural-top-elevation', 'slab.structural-bottom-elevation'] },
  ];
  const tools: ToolEntry[] = recipes.map(recipe => ({ id: toolId(recipe), recipe, version: 1, status: 'active',
    createdAt: 'synthetic', origin: { model: 'synthetic', clauseId: 'fixture' } }));
  const items = await importVerifiedJsonRules(text, tools);
  expect(items).toMatchObject([
    { conditionalRequirementRule: { id: 'JT-11' } }, { clearHeightRule: { id: 'JT-02' } }, { rule: { id: 'JG-03' } },
    { doorWidthRule: { id: 'JT-12' } }, { componentMinimumRule: { id: 'GG-07' } }, { id: 'GG-02', reason: expect.stringContaining('尚未审核') },
  ]);
  expect(items[5].groupedCountRule).toBeUndefined();
  const windowStudy = read('jt11-window-study.json');
  const evidence = windowStudy.evidence.reviewed;
  for (const entry of evidence.applicability) entry.ruleVersion = packet.rules[0].version;
  const ds = { fetchText: async (path: string): Promise<string | null> =>
    path === 'engineering_evidence.json' ? JSON.stringify(evidence) : windowStudy.model[path] ?? null };
  const captured = await runModelCheckWithReplay(ds, items, new Map(), (await readCheckLevels(ds)).raw);
  expect(captured.report.results).toContainEqual(expect.objectContaining({ ruleId: 'JT-11', status: 'pass' }));
  expect(captured.report.results.some(row => row.ruleId === 'GG-02')).toBe(false);
  expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
  const unavailableTools = await runModelCheck(ds, await importVerifiedJsonRules(text), new Map(), (await readCheckLevels(ds)).raw);
  const worklist = buildModelCheckWorklist(unavailableTools.feasibility, unavailableTools.exportFeedback);
  expect(worklist.tasks).toEqual(expect.arrayContaining([
    expect.objectContaining({ ruleId: 'JG-03', ruleVersion: packet.rules[2].version, object: null, action: 'supply-tool',
      reason: expect.stringContaining('difference@1'), files: [] }),
    expect.objectContaining({ ruleId: 'JT-12', object: null, action: 'supply-tool', reason: expect.stringContaining('read@1'), files: [] }),
    expect.objectContaining({ ruleId: 'GG-02', ruleVersion: packet.rules[5].version, object: null, action: 'review-rule', files: [] }),
    expect.objectContaining({ ruleId: 'JT-11', object: { scope: 'lv-1', table: 'window', id: 'w-2' },
      action: 'supplement-evidence', files: ['engineering_evidence.json'], fields: expect.arrayContaining(['windowGuards']) }),
  ]));
  const pendingCapture = await runModelCheckWithReplay(ds, await importVerifiedJsonRules(text), new Map(), (await readCheckLevels(ds)).raw);
  expect(await replayModelCheck(pendingCapture.replay)).toMatchObject({ status: 'match' });
});

describe('Excel to PAL rule import', () => {
  it('prepares an explicit residential storey rule locally, independent of its spreadsheet ID', () => {
    const [item] = importSheetRules('synthetic.xlsx', '条款', [
      row(1, ['编号', '核查对象 / 构件类型', '核查属性(几何或参数字段)', '判定条件(表达式)',
        '阈值或限值', '适用条件与例外', '备注 / 误报提示']),
      row(2, ['NEW-H', '每层 Storey', '层高 Height', '层高 低于 3.000m 判FAIL',
        '新建住宅层高不应低于 3.000m', '全部住宅楼层', '区分结构层高与建筑层高；净高另按 JT-02、JT-03 核查']),
    ]);
    expect(bindLocalStoreyHeight(item)).toMatchObject({ compiledLocally: true, rule: {
      id: 'NEW-H', concept: HEIGHT, threshold: 3, reviewed: false,
      applicability: '全部住宅楼层 · 新建住宅层高不应低于 3.000m',
    } });
    for (const change of [{ attribute: '净高' }, { note: '顶层另判' }, { limit: '新建住宅层高不应低于 3.100m' },
      { applicability: '屋顶除外' }, { condition: '层高 低于 3.000m 或净高低于 2.6m 判FAIL' }]) {
      expect(bindLocalStoreyHeight({ ...item, clause: { ...item.clause!, ...change } }).rule).toBeUndefined();
    }
  });

  it('binds explicit one-column, equivalent-unit and upper storey limits without PAL', () => {
    const header = row(1, ['编号', '核查对象', '核查属性', '判定条件', '阈值或限值', '适用条件']);
    const load = (condition: string, limit = '') => bindLocalStoreyHeight(importSheetRules('synthetic.xlsx', '条款', [header,
      row(2, ['LOCAL-H', '楼层', '建筑层高', condition, limit, '住宅楼层']),
    ])[0]);
    for (const [condition, limit, threshold, operator] of [
      ['建筑层高低于 3.000m 判FAIL', '', 3, '>='],
      ['各住宅楼层的建筑层高不得小于 3.150m。', '', 3.15, '>='],
      ['从本层楼面到上一层对应楼面，建筑层高至多 3.450m。', '', 3.45, '<='],
      ['建筑层高低于 3100mm 判FAIL', '新建住宅建筑层高不应低于 3.1m', 3.1, '>='],
      ['', '住宅楼层建筑层高不得低于 3.100m。', 3.1, '>='],
    ] as const) {
      const result = load(condition, limit);
      expect(result).toMatchObject({ compiledLocally: true, rule: { reviewed: false, threshold, operator } });
    }
    for (const [condition, limit] of [
      ['建筑层高低于 3000mm 判FAIL', '新建住宅建筑层高不应低于 3100mm'],
      ['建筑层高不低于 3m', '住宅层高至多 3m'],
      ['建筑层高低于 3m', ''],
      ['建筑层高不低于 3m，顶层除外', ''],
      ['净高不低于 3m', ''],
    ] as const) expect(load(condition, limit).rule).toBeUndefined();
  });

  it('compiles typed and uploaded requirements via the same binder and preserves the typed wording', async () => {
    const item = await importTextRule(wording);
    expect(item.source.text).toBe(wording);
    expect((await importTextRule(` ${wording} `)).id).toBe(item.id);
    expect((await importTextRule('从本层楼面至楼上对应楼面，距离至多 3.46 m。')).id).not.toBe(item.id);
    expect(bindPalPlan(item, validate({ ...proposal, id: item.id }, item)).rule)
      .toMatchObject({ id: item.id, reviewed: false, threshold: 3.45 });
  });

  it('reads unfamiliar wording and binds a grounded prediction as an unreviewed rule', () => {
    const item = source();
    expect(item.clause?.condition).toBe(wording);
    expect(item.rule).toBeUndefined();
    const bound = bindPalPlan(item, validate(proposal));
    expect(bound.rule).toMatchObject({ source: { locator: '条款 · 第 9 行' }, applicability: scope, reviewed: false,
      id: 'NEW-19', threshold: 3.45, operator: '<=', targetTable: 'level' });
  });

  it('rejects formulas, unquoted or partial numbers, conflicts, unknown tools and extra fields', () => {
    expect(source(wording, [2]).clause).toBeUndefined();
    for (const [candidate, input] of [
      [{ ...proposal, threshold: '2 m' }, source()],
      [proposal, source('从本层楼面到上一层不超过 13.45 m。')],
      [proposal, source('楼层高度至少 3.00 m，也写作至少 3.45 m。')],
      [{ ...proposal, kind: 'script' }, source()],
      [{ ...proposal, reviewed: true, source: 'fake' }, source()],
      [{ ...proposal, scope: 'all-model-rooms' }, source()],
    ] as const) expect(validate(candidate, input).kind).toBe('blocked');
    expect(validatePalResponse(JSON.stringify({ rules: [proposal, proposal] }), [source().clause!])[0].plan.kind)
      .toBe('blocked');
  });

  it('normalizes original units and a local exception across independently written clauses', () => {
    const item = source('净高常规至少 2700 mm。局部不得小于 2.3 米；低于 2700 mm 的面积不得超过使用面积的 25%。');
    const result = bindPalPlan(item, validate({ id: item.id, kind: 'clear-height-with-local-exception',
      scope: 'ordinary-residential-rooms', nominalHeight: '2700 mm', minimumHeight: '2.3 米', maxLowAreaFraction: '25%' }, item));
    expect(result.clearHeightRule).toMatchObject({ reviewed: false, nominalHeight: 2.7, minimumHeight: 2.3,
      maxLowAreaFraction: { numerator: 25, denominator: 100 } });
  });
});
