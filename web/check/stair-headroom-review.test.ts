import { describe, expect, it } from 'vitest';
import { importJsonRules } from './check-import.js';
import { compileStairHeadroomRuleV1 } from './component-minimum.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { replayModelCheck, runModelCheckWithReplay } from './check-replay.js';
import { readStairHeadroomInventory } from './stair-headroom.js';
import { blankStairHeadroomReview, getStairHeadroomReview, readStairHeadroomReviewEvidence, saveStairHeadroomReview,
  type StairHeadroomReview } from './stair-headroom-review.js';
import { objectId, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { compareModelCheckReports } from './report-comparison.js';

const item = importJsonRules(JSON.stringify({ rules: [{ id: 'GG-07', version: 'synthetic-1', reviewed: true,
  kind: 'component-minimum', profile: 'stair-headroom', thresholds: { flight: 2.2, landing: 2 },
  applicability: '合成楼梯步行区域', source: { document: '合成规则', locator: '第1条', text: '梯段2.2m，平台2m' } }] }))[0];
const rule = item.componentMinimumRule!;
const ref = (table = 'stair_run', scope = 'lv-1', id = 'c-1') => ({ scope, table, id });
const flightKey = objectId(ref());
const landingKey = objectId(ref('stair_landing'));
const draft: StairHeadroomReview = { ...blankStairHeadroomReview, decision: 'applies', applicabilitySource: '合成楼梯部位确认',
  height: '2200', unit: 'mm', location: '合成剖面A最低点', measurementSource: '合成量测记录',
  coversStructure: true, coversServices: true, coverageSource: '合成结构及管线覆盖确认' };

async function fixture() {
  const files = new Map([
    ['project_metadata.json', JSON.stringify({ units: 'm', engineering_revision: 'synthetic-stair-1' })],
    ['global/level.csv', 'id,name,elevation\nlv-1,F1,0\nlv-2,F2,3'],
    ['lv-1/stair.csv', 'id,name,width\ns-1,一层宿主,1.3'],
    ['lv-2/stair.csv', 'id,name,width\ns-1,二层宿主,1.3'],
    ['lv-1/stair_run.csv', 'id,name,host_id\nc-1,一层梯段,s-1'],
    ['lv-2/stair_run.csv', 'id,name,host_id\nc-1,二层梯段,s-1'],
    ['lv-1/stair_landing.csv', 'id,name,host_id\nc-1,一层平台,s-1'],
  ]);
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, text: string) => { files.set(path, text); } };
  const load = async () => {
    const levelData = await readCheckLevels(ds);
    const inventory = await readStairHeadroomInventory(ds, levelData.levels);
    return { levelData, inventory, modelFiles: new Map([
      ['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
      ...inventory.sources.flatMap(source => [
        [`${source.level.id}/${source.table}.csv`, source.text] as [string, string | null],
        [`${source.level.id}/${source.table}.geojson`, source.geometryText] as [string, string | null],
      ]),
    ]) };
  };
  const snapshot = await load();
  const read = () => readStairHeadroomReviewEvidence(ds, files.get('project_metadata.json')!);
  const save = async (key = flightKey, next = draft, evidence?: Awaited<ReturnType<typeof read>>, current = snapshot) =>
    saveStairHeadroomReview(ds, current.inventory, key, rule, evidence ?? await read(), current.modelFiles, next);
  const run = async () => runModelCheck(ds, [item], new Map(), (await readCheckLevels(ds)).raw);
  const finding = async (key = flightKey) => (await run()).results.find(row => row.object && objectId(row.object) === key)!;
  return { files, ds, read, save, run, finding, load, ...snapshot };
}

describe('project stair headroom review', () => {
  it('runs a source-bound rule by component and replays quotes, evidence and current scope', async () => {
    const f = await fixture();
    const source = { id: rule.id, applicability: rule.applicability, source: { ...rule.source, edition: '合成-1',
      text: '楼梯梯段净高不应低于 2200 mm；楼梯平台净高不得低于 2.00 m。' } };
    const candidate = await compileStairHeadroomRuleV1(source);
    const approved = await compileStairHeadroomRuleV1(source, '合成审核');
    const itemsFor = (value: typeof approved) => importJsonRules(JSON.stringify({ rules: [value] }));
    expect(itemsFor(candidate)[0].componentMinimumRule).toBeUndefined();
    const items = itemsFor(approved);
    const run = () => runModelCheck(f.ds, items, new Map(), f.levelData.raw);
    const row = (report: Awaited<ReturnType<typeof run>>, key: string) => report.results.find(result => result.object && objectId(result.object) === key);
    const save = async (key: string, value: StairHeadroomReview) =>
      saveStairHeadroomReview(f.ds, f.inventory, key, approved, await f.read(), f.modelFiles, value);
    await f.save();
    expect((await run()).feasibility.results.find(entry => entry.object && objectId(entry.object) === flightKey))
      .toMatchObject({ state: 'stale-version', blockers: [{ action: 'refresh-binding' }] });
    await save(flightKey, draft);
    await save(landingKey, { ...draft, height: '2', unit: 'm' });
    const captured = await runModelCheckWithReplay(f.ds, items, new Map(), f.levelData.raw);
    expect(row(captured.report, flightKey)).toMatchObject({ status: 'pass', componentMinimum: { threshold: 2.2, thresholdQuote: '2200mm' } });
    expect(row(captured.report, landingKey)).toMatchObject({ status: 'pass', componentMinimum: { threshold: 2, thresholdQuote: '2.00m' } });
    expect(row(captured.report, objectId(ref('stair_run', 'lv-2')))).toMatchObject({ status: 'indeterminate' });
    expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
    await save(flightKey, { ...draft, height: '2199' });
    await save(landingKey, { ...draft, height: '1999' });
    const below = await run();
    expect(row(below, flightKey)).toMatchObject({ status: 'fail' });
    expect(row(below, landingKey)).toMatchObject({ status: 'fail' });
    await save(flightKey, { ...draft, coversServices: false });
    expect(row(await run(), flightKey)).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-stair-obstructions'] } });
    const tampered = { ...items[0], componentMinimumRule: { ...approved, source: { ...approved.source, locator: '改动位置' } } };
    await expect(runModelCheck(f.ds, [tampered], new Map(), f.levelData.raw)).rejects.toThrow('冻结版本');
  });
  it('saves and restores branch-specific evidence, preserves other data and scopes IDs by table and level', async () => {
    const f = await fixture();
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify({ version: 1, modelRevision: 'synthetic-stair-1', measurements: [], applicability: [],
      observations: [{ retained: true }], customEvidence: { retained: true } }));
    const before = await f.run();
    const evidence = await f.save();
    expect(getStairHeadroomReview(evidence, f.inventory.objects.get(flightKey)!, rule))
      .toEqual({ draft, saved: true, stale: false });
    expect(JSON.parse(evidence.raw)).toMatchObject({ observations: [{ retained: true }], customEvidence: { retained: true } });
    const report = await f.run();
    expect(await f.finding()).toMatchObject({ status: 'pass', componentMinimum: { branch: 'flight', threshold: 2.2 },
      evidence: { inputValue: 2200, inputUnit: 'mm', normalizedValue: 2.2 }, headroomCoverage: { location: draft.location } });
    expect(await f.finding(landingKey)).toMatchObject({ status: 'indeterminate' });
    expect(await f.finding(objectId(ref('stair_run', 'lv-2')))).toMatchObject({ status: 'indeterminate' });
    expect(compareModelCheckReports(before, report).runs[0].changes?.evidence).toBe(true);
    await f.save(landingKey, { ...draft, height: '2', unit: 'm' });
    expect(await f.finding(landingKey)).toMatchObject({ status: 'pass', componentMinimum: { branch: 'landing', threshold: 2 } });
    await f.save(landingKey, { ...draft, height: '1999' });
    expect(await f.finding(landingKey)).toMatchObject({ status: 'fail' });
  });

  it('keeps partial obstacle coverage indeterminate and permits explicit exclusion of a container', async () => {
    const f = await fixture();
    await f.save(flightKey, { ...draft, coversServices: false });
    expect(await f.finding()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-stair-obstructions'] } });
    await f.save(flightKey, { ...draft, coversStructure: false });
    expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
    const key = objectId(ref('stair', 'lv-1', 's-1'));
    await f.save(key, { ...blankStairHeadroomReview, decision: 'does-not-apply', applicabilitySource: '宿主容器不作梯段量测' });
    expect(await f.finding(key)).toMatchObject({ status: 'not-applicable' });
    await f.save();
    expect(await f.finding()).toMatchObject({ status: 'pass' });
  });

  it('rejects incomplete measurements, setup and sources before writing', async () => {
    const f = await fixture();
    for (const patch of [{ height: '' }, { height: '0' }, { height: '-1' }, { height: 'Infinity' }, { location: ' ' },
      { measurementSource: '' }, { coverageSource: '' }, { applicabilitySource: '' }]) {
      await expect(f.save(flightKey, { ...draft, ...patch })).rejects.toThrow();
      expect(f.files.has(TOOL_EVIDENCE_PATH)).toBe(false);
    }
    await expect(f.save('not-an-object')).rejects.toThrow('唯一');
  });

  it('rejects competing evidence and changed model files without replacing them', async () => {
    const f = await fixture();
    await f.save();
    const reviewed = await f.read();
    f.files.set(TOOL_EVIDENCE_PATH, reviewed.raw + '\n');
    await expect(f.save(flightKey, draft, reviewed)).rejects.toThrow('工程证据已更新');
    const current = f.files.get(TOOL_EVIDENCE_PATH);
    f.files.set('lv-1/stair.csv', f.files.get('lv-1/stair.csv')!.replace('1.3', '1.4'));
    await expect(f.save()).rejects.toThrow('宿主或楼层记录已变化');
    expect(f.files.get(TOOL_EVIDENCE_PATH)).toBe(current);
    expect(await f.finding()).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
  });

  it('requires re-review after child, host or level changes, including excluded records', async () => {
    for (const path of ['lv-1/stair_run.csv', 'lv-1/stair.csv', 'global/level.csv', 'project_metadata.json']) {
      const f = await fixture();
      await f.save(flightKey, { ...blankStairHeadroomReview, decision: 'does-not-apply', applicabilitySource: '合成排除' });
      f.files.set(path, path === 'project_metadata.json'
        ? JSON.stringify({ units: 'mm', engineering_revision: 'synthetic-stair-1' })
        : f.files.get(path)!.replace(path.includes('global') ? 'F1' : '一层', '修改后'));
      expect(await f.finding()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-applicability'] } });
      const updated = await f.load();
      expect(getStairHeadroomReview(await f.read(), updated.inventory.objects.get(flightKey)!, rule)).toMatchObject({ stale: true, saved: false });
      await f.save(flightKey, draft, undefined, updated);
      expect(await f.finding()).toMatchObject({ status: 'pass' });
    }
  });

  it('invalidates reviewed child and host geometry while keeping other tables separate', async () => {
    for (const [table, id] of [['stair_run', 'c-1'], ['stair', 's-1']]) {
      const f = await fixture();
      const path = `lv-1/${table}.geojson`;
      const geometry = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { id },
        geometry: { type: 'LineString', coordinates: [[0, 0], [0, 3]] } }] };
      f.files.set(path, JSON.stringify(geometry));
      const snapshot = await f.load();
      await f.save(flightKey, draft, undefined, snapshot);
      expect(await f.finding()).toMatchObject({ status: 'pass' });
      geometry.features[0].geometry.coordinates[1][1] = 4;
      f.files.set(path, JSON.stringify(geometry));
      await expect(f.save(flightKey, draft, undefined, snapshot)).rejects.toThrow('已变化');
      expect(await f.finding()).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    }
  });

  it('blocks stale measurements, stale coverage, mismatched points and duplicates', async () => {
    const f = await fixture();
    await f.save();
    const stored = f.files.get(TOOL_EVIDENCE_PATH)!;
    for (const mode of ['height', 'coverage', 'location', 'duplicate-height', 'duplicate-coverage', 'duplicate-decision']) {
      const data = JSON.parse(stored);
      if (mode === 'height') data.measurements[0].stairReviewFingerprint = 'old';
      if (mode === 'coverage') data.stairHeadroomCoverage[0].stairReviewFingerprint = 'old';
      if (mode === 'location') data.stairHeadroomCoverage[0].location = 'other';
      if (mode === 'duplicate-height') data.measurements.push(data.measurements[0]);
      if (mode === 'duplicate-coverage') data.stairHeadroomCoverage.push(data.stairHeadroomCoverage[0]);
      if (mode === 'duplicate-decision') data.applicability.push(data.applicability[0]);
      f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(data));
      expect(await f.finding()).toMatchObject({ status: 'indeterminate' });
      if (mode.startsWith('duplicate')) await expect(f.save()).rejects.toThrow('重复');
    }
  });

  it('preserves conflicting evidence for other objects and refuses ambiguous model targets', async () => {
    const f = await fixture();
    const other = { object: ref('stair_landing'), location: '其他测点', confirmed: true, coversStructure: true,
      coversServices: true, source: '其他对象复核' };
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify({ version: 1, modelRevision: 'synthetic-stair-1',
      measurements: [], applicability: [], stairHeadroomCoverage: [other, other] }));
    await f.save();
    expect(JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!).stairHeadroomCoverage.slice(0, 2)).toEqual([other, other]);
    f.files.set('lv-1/stair_run.csv', f.files.get('lv-1/stair_run.csv')! + '\nc-1,重复梯段,s-1');
    const snapshot = await f.load();
    const stored = f.files.get(TOOL_EVIDENCE_PATH);
    await expect(f.save(flightKey, draft, undefined, snapshot)).rejects.toThrow('唯一');
    expect(f.files.get(TOOL_EVIDENCE_PATH)).toBe(stored);
  });

  it('does not release missing or duplicate hosts or multistorey instances after review', async () => {
    const f = await fixture();
    await f.save();
    const base = f.files.get('lv-1/stair.csv')!;
    for (const text of ['', base + '\ns-1,重复宿主,1.3', 'id,name,multistory_top_level_id\ns-1,多层楼梯,lv-2']) {
      f.files.set('lv-1/stair.csv', text);
      expect(await f.finding()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-stair-component'] } });
    }
  });
});
