import { describe, expect, it } from 'vitest';
import { loadProject, type EditorState } from 'bimdown-editor';
import { createMemoryDataSource } from 'bimdown-editor/data-sources';
import { collectModelEvidence, collectRoomClearHeightReviewEvidence, collectToolMeasurements, isRoomClearHeightReviewQuestion } from './model-qa-evidence.js';
import { clearHeightRoomFingerprint, saveClearHeightReview } from '../check/clear-height-review.js';
import { readCheckLevels, readCheckRoomFloor } from '../check/check-room-model.js';
import { runModelCheck } from '../check/check-model.js';
import { replayModelCheck, runModelCheckWithReplay } from '../check/check-replay.js';
import { inspectRoomAreas, readRoomAreaFiles, readRoomAreaClearHeightEvidence } from './room-area-evidence.js';
import { toolId, type ToolEntry, type ToolRecipe } from '../check/core/tool-recipes.js';
import { areaSample } from './sample.ts';

async function sample(extra: [string, string][] = []) {
  const { dataSource } = createMemoryDataSource(new Map([...areaSample, ...extra]));
  const project = await loadProject(dataSource);
  const state = { project, document: null, currentLevel: 'lv-1' } as EditorState;
  return { state, dataSource };
}

describe('model question evidence', () => {
  it('keeps explicit selection separate from objects named in the question', async () => {
    const { state, dataSource } = await sample();
    const evidence = await collectModelEvidence(state, new Set(['sp-102']), dataSource, 'sp-101 和所选房间',
      undefined, undefined, undefined, 'selection');
    expect(evidence.flatMap(item => item.target?.elementId ?? [])).toEqual(['sp-102', 'sp-102']);
  });

  it('only measures the scoped object with confirmed evidence from the current revision', async () => {
    const concept = 'space.finished-minimum-clear-height';
    const recipe: ToolRecipe = { concept, operation: 'read', inputs: [concept] };
    const tool: ToolEntry = { id: toolId(recipe), version: 1, recipe, status: 'active', createdAt: 'fixture',
      origin: { model: 'fixture', clauseId: 'fixture' } };
    const object = { scope: 'lv-1', table: 'space', id: 'sp-101' };
    const files = (revision: string): [string, string][] => [
      ['project_metadata.json', JSON.stringify({ format_version: '2', units: 'm', engineering_revision: 'current' })],
      ['engineering_evidence.json', JSON.stringify({ version: 1, modelRevision: revision, applicability: [],
        measurements: [{ object, concept, value: 2620, unit: 'mm', source: '合成完成面截面', confirmed: true }] })],
    ];
    const current = await sample(files('current'));
    const measure = (model: typeof current) => collectToolMeasurements(model.state, new Set(['sp-101']),
      model.dataSource, tool, 'selection', '所选房间最低净高');
    expect(await measure(current)).toMatchObject([{ target: { level: 'lv-1', elementId: 'sp-101' },
      facts: { 量测值m: 2.62, 确认来源: ['合成完成面截面'] } }]);
    const stale = await measure(await sample(files('previous')));
    expect(stale[0].facts).toMatchObject({ 诊断: expect.stringContaining('engineering_revision'),
      BIMDown导出文件: expect.arrayContaining(['engineering_evidence.json']), 必要字段: expect.arrayContaining([concept]) });
    expect(stale[0].facts).not.toHaveProperty('量测值m');
  });

  it('grounds room area and attribution in scoped evidence and reports the net height gap', async () => {
    const { state, dataSource } = await sample();
    const evidence = await collectModelEvidence(state, new Set(), dataSource, 'sp-101 的面积、归属和净高');
    expect(evidence).toContainEqual(expect.objectContaining({
      target: { level: 'lv-1', elementId: 'sp-101' },
      facts: expect.objectContaining({ 墙中心线面积m2: 80, 墙中心线来源: 'lv-1/space.geojson', 配置归属: '101', 配置计入系数: 'auto',
        平面墙线证据: expect.objectContaining({ closedPlan: true }) }),
    }));
    expect(evidence.some(item => item.label === '三维判断所需证据')).toBe(true);
    expect(evidence.every(item => item.target?.elementId !== 'sp-102')).toBe(true);
  });

  it('matches explicit floor numbers exactly and does not reuse a different floor’s short ID', async () => {
    const { state, dataSource } = await sample([
      ['global/level.csv', 'id,number,name,elevation\nlv-1,1,F1,0\nlv-10,10,F10,30\n'],
      ['lv-10/space.csv', 'id,name,x,y\nsp-101,另一层房间,1,1\n'],
    ]);
    const evidence = await collectModelEvidence(state, new Set(['sp-101']), dataSource, 'F10 的 sp-101 面积是多少？');
    expect(evidence.filter(item => item.target).every(item => item.target?.level === 'lv-10')).toBe(true);
    expect(evidence).toContainEqual(expect.objectContaining({
      target: { level: 'lv-10', elementId: 'sp-101' },
      facts: expect.objectContaining({ 测算轮廓: expect.stringContaining('缺少有效的墙中心线轮廓') }),
    }));
  });

  it('uses the area panel’s centre-line derivation while retaining an existing finished boundary and net-area record', async () => {
    const path = 'lv-1/space.geojson';
    const shape = JSON.parse(areaSample.get(path)!);
    const room = shape.features.find((feature: { properties: { id: string } }) => feature.properties.id === 'sp-101');
    room.properties = { ...room.properties, boundary_basis: 'revit-room-finish', net_area: 68 };
    room.geometry.coordinates = [[[0.3, 0.3], [9.7, 0.3], [9.7, 7.7], [0.3, 7.7], [0.3, 0.3]]];
    const { state, dataSource } = await sample([[path, JSON.stringify(shape)]]);
    const [panelRoom] = inspectRoomAreas(state, 'lv-1', await readRoomAreaFiles(dataSource, 'lv-1'), ['sp-101']);
    expect(panelRoom).toMatchObject({ status: 'derived', areaM2: 80, netM2: 68, originalOutline: { basis: 'revit-room-finish' } });
    const evidence = await collectModelEvidence(state, new Set(), dataSource, 'sp-101 面积');
    expect(evidence.find(item => item.roomEvidence)?.facts).toMatchObject({ 墙中心线面积m2: 80, 墙中心线来源: '当前墙线推导',
      模型记载净面积m2: 68, 模型既有轮廓面积m2: 69.56, 既有轮廓口径: 'revit-room-finish' });
  });

  it('shares a current scoped review between the area panel, questions, checks and replay', async () => {
    const { state, dataSource } = await sample([
      ['project_metadata.json', '{"format_version":"2","units":"m","engineering_revision":"qa-fixture"}'],
      ['global/level.csv', 'id,number,name,elevation\nlv-1,1,F1,0\nlv-2,2,F2,3\n'],
      ['lv-2/space.csv', 'id,name,x,y\nsp-101,二层同编号房间,1,1'],
    ]);
    const rule = { kind: 'clear-height-with-local-exception' as const, id: 'JT-02', version: 'test', reviewed: true,
      source: { document: '合成', locator: 'JT-02', text: '合成复核条件' }, applicability: '合成起居室', nominalHeight: 2.6,
      minimumHeight: 2.2, maxLowAreaFraction: { numerator: 1, denominator: 3 } };
    const { levels, unit, raw } = await readCheckLevels(dataSource);
    const floor = await readCheckRoomFloor(dataSource, levels[0]);
    const fingerprint = await clearHeightRoomFingerprint(floor.level, unit, floor.byId.get('sp-101')!);
    await saveClearHeightReview(dataSource, { scope: 'lv-1', table: 'space', id: 'sp-101' }, rule, fingerprint, {
      decision: 'applies', applicabilitySource: '合成房间用途', boundaryRef: 'NET-101', minimumHeight: '2.2', usableArea: '12', lowArea: '4',
      source: '合成分析图 Q-01',
    }, { modelRevision: 'qa-fixture', evidence: null, modelFiles: new Map([['project_metadata.json', raw[0]],
      ['global/level.csv', raw[1]], ['lv-1/space.csv', floor.raw[0]], ['lv-1/space.geojson', floor.raw[1]]]) });
    const items = [{ id: rule.id, title: '合成', source: rule.source, clearHeightRule: rule }];
    const run = () => runModelCheck(dataSource, items, new Map(), raw);
    const read = (question: string, selected = new Set<string>()) => collectRoomClearHeightReviewEvidence(state, selected, dataSource, question);
    const area = (level = 'lv-1') => readRoomAreaClearHeightEvidence(dataSource, level, 'sp-101');
    expect(isRoomClearHeightReviewQuestion('查看 F1 sp-101 的 JT-02 复核记录')).toBe(true);
    expect(isRoomClearHeightReviewQuestion('运行 JT-02')).toBe(false);
    expect(isRoomClearHeightReviewQuestion('查询 JT-02 条文')).toBe(false);
    const query = '查询 F1 sp-101 的净高复核';
    expect(await read(query)).toMatchObject([{ target: { level: 'lv-1', elementId: 'sp-101' }, roomEvidence: true,
      facts: { 工程版本: 'qa-fixture', 项目净高复核记录: [{ 条款: 'JT-02', 最低完成面净高m: 2.2,
        使用面积m2: 12, 低净高面积m2: 4, 使用面积边界: 'NET-101' }] } }]);
    const [centreLine] = inspectRoomAreas(state, 'lv-1', await readRoomAreaFiles(dataSource, 'lv-1'), ['sp-101']);
    expect(centreLine).toMatchObject({ areaM2: 80 });
    expect(await area()).toMatchObject({ records: [{ ruleVersion: 'test', resolution: { status: 'verified', review: {
      object: { scope: 'lv-1', table: 'space', id: 'sp-101' }, measurement: { usableAreaM2: 12, lowAreaM2: 4,
        minimumHeightM: 2.2, boundaryRef: 'NET-101', source: '合成分析图 Q-01' },
    } } }] });
    const captured = await runModelCheckWithReplay(dataSource, items, new Map(), raw);
    expect(captured.report.results[0]).toMatchObject({ status: 'pass', clearHeightEvidence: {
      usableArea: 12, lowArea: 4, minimumHeight: 2.2, binding: { boundaryRef: 'NET-101' },
    } });
    expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
    expect(await read('查看所选房间的 JT-02 净高复核', new Set(['lv-2:sp-101']))).toMatchObject([
      { target: { level: 'lv-2', elementId: 'sp-101' }, facts: { 诊断: expect.stringContaining('未保存') } },
    ]);
    expect(await area('lv-2')).toMatchObject({ diagnostic: expect.stringContaining('未保存') });
    const changed = JSON.parse(floor.raw[1]!);
    changed.features.find((feature: { properties: { id: string } }) => feature.properties.id === 'sp-101').properties.boundary_basis = 'new-boundary';
    await dataSource.saveFile('lv-1/space.geojson', JSON.stringify(changed));
    const [stale] = await read(query);
    expect(stale.facts).toMatchObject({ 项目净高复核记录: [{ 诊断: expect.stringContaining('重新复核') }] });
    expect(JSON.stringify(stale.facts)).not.toContain('最低完成面净高m');
    expect(await area()).toMatchObject({ records: [{ resolution: { status: 'stale' } }] });
    expect(JSON.stringify(await area())).not.toContain('NET-101');
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-height-boundary'] } });
  });

  it('distinguishes saved assignments from a measurement report', async () => {
    const { state, dataSource } = await sample();
    const draft = await collectModelEvidence(state, new Set(), dataSource, '101 户分摊多少？');
    expect(draft.find(item => item.label === '101 户的面积')?.facts).toMatchObject({
      诊断: '尚无本次经审核的测算结果',
    });
    const measured = await collectModelEvidence(state, new Set(), dataSource, '101 户分摊多少？', undefined, {
      ruleSource: '合成审核记录',
      units: [{ id: '101', building: 'B1', internalArea: 80, sharedArea: 20, totalArea: 100 }],
    });
    expect(measured.find(item => item.label === '101 户的面积')?.facts)
      .toMatchObject({ 套内m2: 80, 分摊m2: 20, 合计m2: 100 });
  });
});
