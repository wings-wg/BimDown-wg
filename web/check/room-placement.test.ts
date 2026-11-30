import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importJsonRules, importSheetRules } from './check-import.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { placementConditions, roomReviewFingerprint } from './room-placement.js';
import { blankPlacementReview, getPlacementReview, parsePlacementReviewEvidence, savePlacementReview } from './room-placement-review.js';
import { objectId, readScopedObjectRows, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { validatePalResponse } from './pal-plan.js';

const ruleFile = new URL('../../../../sample_data/model-check/zt-02-room-placement.json', import.meta.url);
const loadItems = async () => importJsonRules(await readFile(ruleFile, 'utf8'));
type Position = 'basement' | 'semi-basement' | 'above-grade';
const object = (scope: string, id: string) => ({ scope, table: 'space', id });
const provision = (provided: boolean) => ({ provided, source: '合成专业图纸', confirmed: true });
const all = Object.fromEntries(Object.keys(placementConditions).map(key => [key, provision(true)]));
const record = (scope: string, id: string, position: Position, use = 'living', provisions: unknown = undefined) =>
  ({ object: object(scope, id), position, use, source: '合成剖面与平面', confirmed: true, provisions });

async function fixture() {
  const items = await loadItems();
  const rule = items[0].roomPlacementRule!;
  const decision = (scope: string, id: string) => ({ object: object(scope, id),
    ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability, decision: 'applies', source: '合成审核' });
  const files = new Map([
    ['project_metadata.json', JSON.stringify({ units: 'm', engineering_revision: 'synth' })],
    ['global/level.csv', 'id,name,elevation\nlv-1,B1,-3\nlv-2,架空层,-1'],
    ['lv-1/space.csv', 'id,name\ns-1,厨房\ns-2,起居室\ns-3,储藏间\ns-4,卧室'],
    ['lv-2/space.csv', 'id,name\ns-1,卧室\ns-2,厨房\ns-3,起居室\ns-4,卧室'],
  ]);
  const facts = {
    version: 1, modelRevision: 'synth', measurements: [],
    applicability: ['lv-1', 'lv-2'].flatMap(scope => [1, 2, 3, 4].map(id => decision(scope, `s-${id}`))),
    roomPlacement: [record('lv-1', 's-1', 'basement', 'kitchen'), record('lv-1', 's-2', 'semi-basement', 'living', all),
      record('lv-1', 's-3', 'basement', 'other'), record('lv-2', 's-1', 'above-grade', 'bedroom'),
      record('lv-2', 's-2', 'semi-basement', 'kitchen', { ...all, drainage: provision(false) }),
      record('lv-2', 's-3', 'semi-basement', 'living', { ...all, ventilation: { ...provision(true), confirmed: false } }),
      record('lv-2', 's-4', 'above-grade', 'bedroom'), record('lv-2', 's-4', 'basement', 'bedroom')],
  };
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, content: string) => { files.set(path, content); } };
  const replay = async () => {
    files.set('engineering_evidence.json', JSON.stringify(facts));
    return runModelCheck(ds, items, new Map(), (await readCheckLevels(ds)).raw);
  };
  return { facts, files, ds, items, rule, replay };
}

describe('ZT-02 residential room placement', () => {
  it('keeps the old workbook row blocked during import and candidate validation', () => {
    const sheet = importSheetRules('原表', '强条规则表', [
      { number: 1, cells: new Map([[1, '编号'], [2, '判定条件'], [3, '阈值或限值']]), formulaColumns: new Set() },
      { number: 3, cells: new Map([[1, 'ZT-02'], [2, '楼层为 Basement 且 功能等于卧室 判FAIL'],
        [3, '卧室、起居室(厅)不得设于地下或半地下']]), formulaColumns: new Set() },
    ]);
    expect(sheet[0].plan).toMatchObject({ kind: 'blocked', gap: 'clarification' });
    const response = validatePalResponse(JSON.stringify({ rules: [{ id: 'ZT-02', kind: 'scalar',
      scope: 'project-storeys', concept: 'storey.architectural-height', operator: '>=', threshold: '2.2 m' }] }), [sheet[0].clause!]);
    expect(response[0].plan).toMatchObject({ kind: 'blocked', reason: expect.stringContaining('未覆盖厨房') });
  });

  it('executes all branches independently of model names and negative elevations', async () => {
    const { replay } = await fixture();
    const report = await replay();
    const result = new Map(report.results.map(row => [`${row.object?.scope}/${row.object?.id}`, row]));
    expect([...result.values()].map(row => row.status)).toEqual(
      ['fail', 'pass', 'not-applicable', 'indeterminate', 'pass', 'fail', 'indeterminate', 'indeterminate']);
    expect(result.get('lv-2/s-2')).toMatchObject({ reason: expect.stringContaining('排水'), roomPlacement: {
      conditions: expect.arrayContaining([{ key: 'drainage', label: '排水', provided: false, source: '合成专业图纸' }]),
    } });
    expect(result.get('lv-2/s-3')).toMatchObject({ diagnosis: { blockers: ['confirm-room-provisions'] } });
    expect(result.get('lv-2/s-4')).toMatchObject({ diagnosis: { blockers: ['input-conflict'] } });
    expect(report.exportFeedback[0].fields).toContain('roomPlacement.provisions');
    expect(report.clauseTrace[0].execution?.executor).toBe('residential-room-placement@1');
  });

  it('rejects stale evidence and duplicate room IDs and fingerprints only effective records', async () => {
    const { facts, files, replay } = await fixture();
    const first = await replay();
    facts.roomPlacement.reverse();
    expect((await replay()).clauseTrace[0].execution?.evidence).toBe(first.clauseTrace[0].execution?.evidence);
    const reviewed = facts.roomPlacement.find(room => room.object.scope === 'lv-1' && room.object.id === 's-2')!;
    reviewed.provisions = { ...all, safetyProtection: provision(false) };
    expect((await replay()).clauseTrace[0].execution?.evidence).not.toBe(first.clauseTrace[0].execution?.evidence);
    files.set('lv-1/space.csv', 'id,name\ns-1,厨房\ns-1,重复房间');
    expect((await replay()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['input-conflict'] } });
    facts.modelRevision = 'stale';
    expect((await replay()).results.every(row => row.status === 'indeterminate' &&
      row.diagnosis?.blockers.includes('invalid-evidence'))).toBe(true);
  });

  it('saves room review evidence without changing other facts and rereads it for execution', async () => {
    const { facts, files, ds, items, rule } = await fixture();
    const original = { ...facts, sourceRevision: 'original', observations: [], roomExport: { status: 'no-host-rooms' } };
    files.set(TOOL_EVIDENCE_PATH, JSON.stringify(original));
    const { levels, raw } = await readCheckLevels(ds);
    const inventory = await readScopedObjectRows(ds, levels, ['space']);
    const room = inventory.objects.get(objectId(object('lv-1', 's-4')))!;
    const level = levels[0];
    const evidence = parsePlacementReviewEvidence(files.get(TOOL_EVIDENCE_PATH)!, raw[0]);
    const draft = { ...blankPlacementReview, decision: 'applies', applicabilitySource: '合成项目审核',
      use: 'bedroom', position: 'semi-basement', source: '合成平剖面图',
      conditions: { drainage: { outcome: 'missing', source: '合成给排水图' } } } as const;
    const updated = await savePlacementReview(ds, level, room, rule, evidence, raw, draft);
    expect(JSON.parse(updated.raw!)).toMatchObject({ sourceRevision: original.sourceRevision, roomExport: original.roomExport,
      observations: original.observations, measurements: original.measurements,
      roomPlacement: expect.arrayContaining(facts.roomPlacement.filter(entry => entry.provisions !== undefined)),
    });
    const digest = await roomReviewFingerprint(level, room.row);
    expect(getPlacementReview(updated, room, rule, digest)).toEqual({ draft, saved: true, stale: false });
    const result = async () => (await runModelCheck(ds, items, new Map(), raw)).results.find(row =>
      row.object?.scope === 'lv-1' && row.object.id === 's-4');
    expect(await result()).toMatchObject({ status: 'fail', reason: expect.stringContaining('排水') });
    const excluded = await savePlacementReview(ds, level, room, rule, updated, raw,
      { ...blankPlacementReview, decision: 'does-not-apply', applicabilitySource: '合成范围确认' });
    expect(JSON.parse(excluded.raw!).roomPlacement).toEqual(JSON.parse(updated.raw!).roomPlacement);
    expect(await result()).toMatchObject({ status: 'not-applicable' });
    files.set('lv-1/space.csv', files.get('lv-1/space.csv')!.replace('s-4,卧室', 's-4,重建房间'));
    expect(await result()).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化') });
    const changedRoom = (await readScopedObjectRows(ds, levels, ['space'])).objects.get(objectId(room.object))!;
    expect(getPlacementReview(excluded, changedRoom, rule, await roomReviewFingerprint(level, changedRoom.row)))
      .toMatchObject({ saved: false, stale: true });
  });

  it('does not save a review over competing edits, ambiguous targets, or unsigned measures', async () => {
    const { facts, files, ds, rule } = await fixture();
    const { levels, raw } = await readCheckLevels(ds);
    const rooms = await readScopedObjectRows(ds, levels, ['space']);
    const room = rooms.objects.get(objectId(object('lv-1', 's-4')))!;
    const evidence = parsePlacementReviewEvidence(null, raw[0]);
    const draft = { ...blankPlacementReview, decision: 'applies', applicabilitySource: '审核', use: 'bedroom',
      position: 'semi-basement', source: '剖面', conditions: { safetyProtection: { outcome: 'provided', source: '' } } } as const;
    const save = () => savePlacementReview(ds, levels[0], room, rule, evidence, raw, draft);
    await expect(save()).rejects.toThrow('安全防护须填写复核依据');
    const original = files.get('lv-1/space.csv')!;
    files.set('lv-1/space.csv', original + '\ns-4,另一房间');
    await expect(save()).rejects.toThrow('房间或楼层记录已变化');
    files.set('lv-1/space.csv', original);
    const edited = JSON.stringify(facts);
    files.set(TOOL_EVIDENCE_PATH, edited);
    await expect(save()).rejects.toThrow('工程证据已更新');
    expect(files.get(TOOL_EVIDENCE_PATH)).toBe(edited);
    const conflict = rooms.objects.get(objectId(object('lv-2', 's-4')))!;
    await expect(savePlacementReview(ds, levels[1], conflict, rule, parsePlacementReviewEvidence(edited, raw[0]), raw,
      draft)).rejects.toThrow('重复的适用性或布置证据');
    expect(files.get(TOOL_EVIDENCE_PATH)).toBe(edited);
  });
});

const modelDir = process.env.BIMDOWN_ZT02_REPLAY_DIR;
it.skipIf(!modelDir)('replays the actual model read-only and reports the unresolved facts', async () => {
  const root = resolve(modelDir!);
  const within = (file: string) => {
    const path = relative(root, file);
    return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
  };
  const ds = { async fetchText(path: string) {
    const file = resolve(root, path);
    if (!within(file)) throw new Error('Unexpected project path');
    try { return await readFile(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  } };
  const report = await runModelCheck(ds, await loadItems(), new Map(), (await readCheckLevels(ds)).raw);
  expect(report.results.length).toBeGreaterThan(0);
  expect(report.results.every(row => row.status === 'indeterminate')).toBe(true);
  const output = process.env.BIMDOWN_ZT02_REPLAY_REPORT;
  if (output) {
    const file = resolve(output);
    if (within(file)) throw new Error('Report must be outside the model directory');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(report, null, 2));
  }
});
