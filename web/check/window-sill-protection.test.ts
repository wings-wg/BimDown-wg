import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bindPalPlan, importJsonRules, importTextRule } from './check-import.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { validatePalResponse, type PalClause } from './pal-plan.js';
import { verifyCandidatePackage } from './pal-candidate-package.js';
import { compareModelCheckReports } from './report-comparison.js';
import { WINDOW_SILL_HEIGHT } from './conditional-requirement.js';
import { objectId, readScopedObjectRows, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { windowReviewFingerprint } from './window-sill-protection.js';
import { blankWindowSillReview, getWindowSillReview, readWindowSillReviewEvidence, saveWindowSillReview,
  type WindowSillReview } from './window-sill-review.js';

const clause: PalClause = {
  id: 'JT-11', target: '外窗', attribute: '窗台净高 + 防护措施属性',
  condition: '窗台净高 低于 0.900m 且 无防护 判FAIL', limit: '窗台低于 0.900m 的部位应设防护措施',
  reference: '合成验收资料', applicability: '外窗、落地窗、飘窗', note: '飘窗以可踏面起算高度',
};
const source = { document: '合成规则表', locator: '规则 · 第 2 行', text: Object.values(clause).slice(1).join('；') };
const proposal = { id: clause.id, kind: 'conditional-requirement', profile: 'window-sill-protection', sillThreshold: '0.900m' };
const compile = (input = clause, candidate: object = proposal) =>
  validatePalResponse(JSON.stringify({ rules: [candidate] }), [input])[0].plan;
const item = bindPalPlan({ id: clause.id, title: clause.target, clause, source }, compile());
const window = (id: string, scope = 'lv-1') => ({ scope, table: 'window', id });
const equal = window('w-1');
const absent = window('w-1', 'lv-2');
const uncertain = window('w-2');
const protectedWindow = window('w-3');
const wrongBasis = window('w-4');
const excluded = window('w-5');
const missingHeight = window('w-6');

function fixture() {
  const evidence = {
    version: 1, modelRevision: 'window-v1',
    measurements: [[equal, 900, 'finished-floor'], [absent, 0, 'finished-floor'],
      [uncertain, 899, 'finished-floor'], [protectedWindow, 850, 'walkable-surface'], [wrongBasis, 950, 'finished-floor']]
      .map(([object, value, windowSillBasis]) => ({ object, concept: WINDOW_SILL_HEIGHT, value, windowSillBasis, unit: 'mm',
        confirmed: true, source: '已复核剖面', measurementGroup: '室内窗台 A' })),
    applicability: [equal, absent, uncertain, protectedWindow, wrongBasis, excluded, missingHeight].map(object => ({
      object, ruleId: clause.id, ruleVersion: 'pal-1', applicability: clause.applicability,
      windowKind: object === absent ? 'full-height' : object === wrongBasis || object === protectedWindow ? 'bay' : 'ordinary',
      decision: object === excluded ? 'does-not-apply' : 'applies', source: '外窗适用性复核',
    })),
    windowGuards: [absent, protectedWindow].map(object => ({
      object, provided: object === protectedWindow, confirmed: true, location: '室内窗台 A', source: '防护节点复核',
    })),
  };
  const files = new Map([
    ['project_metadata.json', JSON.stringify({ units: 'm', engineering_revision: 'window-v1' })],
    ['global/level.csv', 'id,name,elevation\nlv-1,F1,0\nlv-2,F2,3'],
    ['lv-1/window.csv', 'id,number,base_offset\nw-1,窗1,1.20\nw-2,窗2,1.20\nw-3,窗3,1.20\nw-4,窗4,1.20\nw-5,窗5,1.20\nw-6,窗6,1.20'],
    ['lv-2/window.csv', 'id,number\nw-1,二层窗1'],
  ]);
  const run = async (includeEvidence = true) => {
    const ds = { fetchText: async (path: string) => path === 'engineering_evidence.json'
      ? includeEvidence ? JSON.stringify(evidence) : null : files.get(path) ?? null };
    const { raw } = await readCheckLevels(ds);
    return runModelCheck(ds, [item], new Map(), raw);
  };
  return { evidence, files, run };
}

async function reviewFixture() {
  const { files, evidence } = fixture();
  const original = { ...evidence, sourceRevision: { marker: 'original' }, observations: [] };
  files.set(TOOL_EVIDENCE_PATH, JSON.stringify(original));
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, content: string) => { files.set(path, content); } };
  const levelData = await readCheckLevels(ds);
  const level = levelData.levels[0];
  const inventory = await readScopedObjectRows(ds, [level], ['window']);
  const target = inventory.objects.get(objectId(equal))!;
  const rule = item.conditionalRequirementRule!;
  const modelFiles = new Map([['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
    ['lv-1/window.csv', inventory.sources[0].text]]);
  const read = () => readWindowSillReviewEvidence(ds, levelData.raw[0]);
  const run = () => runModelCheck(ds, [item], new Map(), levelData.raw);
  const draft = { ...blankWindowSillReview, decision: 'applies', applicabilitySource: '合成外窗范围图', kind: 'bay', height: '850', unit: 'mm',
    location: '幕墙节点 B-10', sillSource: '合成窗台剖面', guard: 'missing', guardSource: '合成防护节点' } as const;
  return { ds, files, original, level, target, rule, modelFiles, read, run, draft };
}

describe('conditional sill protection', () => {
  it('compares the same window inventory with base, unreviewed and reviewed evidence', async () => {
    const { evidence, run } = fixture();
    const reviewed = structuredClone(evidence);
    const base = await run(false);
    Object.assign(evidence, { measurements: [], applicability: [], windowGuards: [], observations: [{
      object: equal, revitUniqueId: 'synthetic-window-1',
      modelFacts: { windowPlacement: { status: 'unreviewed', sillParameterM: 1.2 } },
    }] });
    const observed = await run();
    Object.assign(evidence, reviewed);
    const adopted = await run();
    const states = (report: typeof base) => report.feasibility.results.map(({ state }) => state);
    expect(states(base)).toEqual(Array(7).fill('applicability-unconfirmed'));
    expect(states(observed)).toEqual(states(base));
    expect(observed.results[0].diagnosis?.candidate?.value).toBe(1.2);
    expect(states(adopted)).toEqual([
      'ready', 'missing-data', 'ready', 'semantic-mismatch', 'not-applicable', 'missing-data', 'ready',
    ]);
    expect(adopted.results.map(row => row.status)).toEqual([
      'pass', 'indeterminate', 'pass', 'indeterminate', 'not-applicable', 'indeterminate', 'fail',
    ]);
  });

  it('shows raw placement as a scoped candidate without fulfilling the sill measurement', async () => {
    const { evidence, run } = fixture();
    Object.assign(evidence, { observations: [
      { object: missingHeight, revitUniqueId: 'synthetic-window-6',
        modelFacts: { windowPlacement: { status: 'unreviewed', sillParameterM: 0 } } },
      { object: equal, revitUniqueId: 'synthetic-window-1',
        modelFacts: { windowPlacement: { status: 'unreviewed', sillParameterM: 1.2 } } },
    ] });
    evidence.applicability = evidence.applicability.filter(entry => entry.object !== equal && entry.object !== absent);
    const { results, feasibility } = await run();
    const result = (object: ReturnType<typeof window>) => results.find(row =>
      row.object && objectId(row.object) === objectId(object));

    expect(result(missingHeight)).toMatchObject({ status: 'indeterminate', diagnosis: {
      blockers: ['confirm-window-sill'], candidate: { value: 0, unit: 'm', label: 'Revit 窗台参数' },
    } });
    expect(result(equal)).toMatchObject({ status: 'indeterminate', diagnosis: {
      blockers: ['confirm-applicability'], candidate: { value: 1.2, source: expect.stringContaining('lv-1/window/w-1') },
    } });
    expect(result(absent)?.diagnosis).toEqual({ blockers: ['confirm-applicability'] });
    expect(feasibility.results.find(row => row.object && objectId(row.object) === objectId(equal))).toMatchObject({
      phase: 'preflight', state: 'applicability-unconfirmed',
      blockers: [{ reasonCode: 'missing-applicability', action: 'review-applicability' }],
    });
  });

  it('requires both the threshold and the original conditional requirement, including strict comparison', () => {
    const { plans } = verifyCandidatePackage({ version: 1, origin: '合成测试',
      entries: [{ clause, proposal, source, verification: [] }] }, []);
    expect(plans[0].plan).toMatchObject({ kind: proposal.kind, sillThreshold: 0.9 });
    for (const changed of [
      { ...clause, limit: '窗台低于 0.800m 的部位应设防护措施' },
      { ...clause, condition: '窗台净高不高于 0.900m 且无防护判FAIL' },
      { ...clause, condition: '窗台净高低于 0.900m 判FAIL' },
      { ...clause, note: '固定窗除外' },
    ]) expect(compile(changed)).toMatchObject({ kind: 'blocked', gap: 'clarification' });
    expect(compile(clause, { ...proposal, sillThreshold: '900mm' })).toMatchObject({ kind: 'blocked' });
    expect(compile(clause, { id: clause.id, kind: 'scalar', concept: 'storey.architectural-height', scope: 'project-storeys',
      operator: '>=', threshold: '0.900m' })).toMatchObject({ kind: 'blocked', reason: expect.stringContaining('防护') });
  });

  it('supports unseen thresholds through the same rule profile and requires review for a JSON round trip', async () => {
    const text = await importTextRule('住宅外窗窗台净高低于 875 毫米时必须设置防护措施。');
    const candidate = compile(text.clause!, { ...proposal, id: text.id, sillThreshold: '875 毫米' });
    const rule = bindPalPlan(text, candidate).conditionalRequirementRule;
    expect(rule).toMatchObject({ sillThreshold: 0.875, applicability: '外窗' });
    expect(importJsonRules(JSON.stringify({ rules: [rule] }))[0].conditionalRequirementRule).toBeUndefined();
    expect(importJsonRules(JSON.stringify({ rules: [{ ...rule, reviewed: true }] }))[0].conditionalRequirementRule?.reviewed).toBe(true);
  });

  it('evaluates equality, zero height, explicit presence and absence, and pending evidence across scopes', async () => {
    const { run } = fixture();
    const report = await run();
    expect(report.clauseTrace[0].execution?.executor).toBe('conditional-requirement@2');
    expect(report.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ object: equal, status: 'pass', windowProtection: { threshold: 0.9, triggered: false,
        sill: expect.objectContaining({ valueM: 0.9, inputValue: 900 }), applicabilitySource: expect.any(String) } }),
      expect.objectContaining({ object: absent, status: 'fail', windowProtection: expect.objectContaining({
        guard: expect.objectContaining({ provided: false }), sill: expect.objectContaining({ valueM: 0 }) }) }),
      expect.objectContaining({ object: protectedWindow, status: 'pass', windowProtection: expect.objectContaining({
        triggered: true, guard: expect.objectContaining({ provided: true }) }) }),
      expect.objectContaining({ object: uncertain, status: 'indeterminate', diagnosis: { blockers: ['confirm-window-guard'] } }),
      expect.objectContaining({ object: wrongBasis, status: 'indeterminate', diagnosis: { blockers: ['confirm-window-sill'] } }),
      expect.objectContaining({ object: missingHeight, status: 'indeterminate', diagnosis: { blockers: ['confirm-window-sill'] } }),
      expect.objectContaining({ object: excluded, status: 'not-applicable' }),
    ]));
    expect(report.exportFeedback[0].fields).toContain(WINDOW_SILL_HEIGHT);
    const admission = (object: ReturnType<typeof window>) => report.feasibility.results
      .find(row => row.object && objectId(row.object) === objectId(object));
    for (const object of [equal, absent, protectedWindow]) {
      expect(admission(object)).toMatchObject({ ruleId: 'JT-11', ruleVersion: 'pal-1', phase: 'preflight', state: 'ready', blockers: [] });
      expect(admission(object)).not.toHaveProperty('status');
    }
    expect(admission(uncertain)).toMatchObject({ state: 'missing-data', blockers: [
      { code: 'confirm-window-guard', reasonCode: 'missing-guard', action: 'supplement-evidence',
        file: 'engineering_evidence.json', fields: ['windowGuards', 'windowGuards.location'] },
    ] });
    expect(admission(wrongBasis)).toMatchObject({ state: 'semantic-mismatch', blockers: [
      { reasonCode: 'wrong-sill-basis', fields: ['measurements.windowSillBasis'] },
    ] });
    expect(admission(excluded)).toMatchObject({ state: 'not-applicable', blockers: [] });
    const withoutEvidence = await run(false);
    expect(withoutEvidence.results.every(row => row.status === 'indeterminate')).toBe(true);
    expect(withoutEvidence.feasibility.results.every(row => row.state === 'applicability-unconfirmed')).toBe(true);
    const comparison = compareModelCheckReports(withoutEvidence, report);
    expect(comparison.runs[0].changes).toEqual({ plan: false, evidence: true, review: false });
    expect(comparison.changes).toContainEqual(expect.objectContaining({ object: absent, before: 'indeterminate', after: 'fail' }));
  });

  it('rejects mismatched guard locations, duplicate and stale data', async () => {
    const { run, evidence, files } = fixture();
    evidence.windowGuards[0].location = '不同窗台';
    evidence.windowGuards.push(evidence.windowGuards[1]);
    const conflicts = await run();
    for (const object of [absent, protectedWindow]) expect(conflicts.results).toContainEqual(expect.objectContaining({
      object, status: 'indeterminate', diagnosis: { blockers: ['input-conflict'] },
    }));
    expect(conflicts.results.find(row => row.object?.id === equal.id && row.object.scope === equal.scope)?.status).toBe('pass');
    evidence.modelRevision = 'stale-export';
    const stale = await run();
    expect(stale.results.every(row => row.diagnosis?.blockers.includes('invalid-evidence'))).toBe(true);
    expect(stale.feasibility.results).toMatchObject(stale.results.map(({ object }) => ({
      object, state: 'stale-version', blockers: [{ reasonCode: 'model-revision-mismatch', action: 'refresh-binding' }],
    })));
    files.delete('lv-1/window.csv');
    files.delete('lv-2/window.csv');
    expect((await run()).results).toMatchObject([{ object: null, status: 'indeterminate', diagnosis: { blockers: ['missing-object'] } }]);
  });

  it('saves the reviewed window and scope, rereads sources and measures equality without requiring a guard', async () => {
    const { ds, original, level, target, rule, modelFiles, read, run, draft } = await reviewFixture();
    const digest = await windowReviewFingerprint(level, target.row);
    const store = async (next: WindowSillReview = draft) => saveWindowSillReview(ds, target, level, rule, await read(), modelFiles, next);
    const updated = await store();
    expect(getWindowSillReview(updated, target, rule, digest)).toEqual({ draft, saved: true, stale: false });
    expect(JSON.parse(updated.raw)).toMatchObject({ sourceRevision: original.sourceRevision, observations: original.observations,
      applicability: expect.arrayContaining(original.applicability.filter(entry => entry.object !== equal)),
      measurements: expect.arrayContaining(original.measurements.filter(entry => entry.object !== equal)),
    });
    const output = await run();
    expect(output.results.find(row => row.object?.scope === equal.scope && row.object.id === equal.id)).toMatchObject({
      status: 'fail', windowProtection: { sill: { valueM: 0.85, inputValue: 850, inputUnit: 'mm', basis: 'walkable-surface',
        location: draft.location }, guard: { provided: false, location: draft.location, source: draft.guardSource } },
    });
    expect(output.results.find(row => row.object?.scope === absent.scope && row.object.id === absent.id))
      .toMatchObject({ status: 'fail', windowProtection: { sill: { valueM: 0 } } });
    await store({ ...draft, height: '900' });
    expect((await run()).results[0]).toMatchObject({ status: 'pass', windowProtection: { triggered: false } });
    const decision = await read();
    await saveWindowSillReview(ds, target, level, rule, decision, modelFiles,
      { ...blankWindowSillReview, decision: 'does-not-apply', applicabilitySource: '合成范围确认' });
    expect((await run()).results[0]).toMatchObject({ status: 'not-applicable', reason: '合成范围确认' });
  });

  it('retains pending guard evidence and prevents stale or competing writes and conclusions', async () => {
    const { ds, files, level, target, rule, modelFiles, read, run, draft } = await reviewFixture();
    const save = async (evidence?: Awaited<ReturnType<typeof read>>) => saveWindowSillReview(ds, target, level, rule, evidence ?? await read(), modelFiles,
      { ...draft, guard: '' });
    await saveWindowSillReview(ds, target, level, rule, await read(), modelFiles, draft);
    const pending = await save();
    expect(pending.guards.records.get(objectId(equal))).toMatchObject({ confirmed: false, source: draft.guardSource });
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-window-guard'] } });
    const stale = await read();
    files.set(TOOL_EVIDENCE_PATH, stale.raw + '\n');
    await expect(save(stale)).rejects.toThrow('工程证据已更新');
    files.set('lv-1/window.csv', files.get('lv-1/window.csv')!.replace('窗1,1.20', '新窗1,1.20'));
    await expect(save()).rejects.toThrow('外窗或楼层记录已变化');
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('已变化'),
      diagnosis: { blockers: ['confirm-applicability'] } });
  });
});

const replayDir = process.env.BIMDOWN_WINDOW_REPLAY_DIR;
it.skipIf(!replayDir)('replays the actual window inventory without writing the project', async () => {
  const root = resolve(replayDir!);
  const isInProject = (file: string) => {
    const path = relative(root, file);
    return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
  };
  const ds = { async fetchText(path: string) {
    const file = resolve(root, path);
    if (!isInProject(file)) throw new Error('Unexpected path outside the model');
    try { return await readFile(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  } };
  const { levels, raw } = await readCheckLevels(ds);
  const inventory = await readScopedObjectRows(ds, levels, ['window']);
  const report = await runModelCheck(ds, [item], new Map(), raw);
  expect(inventory.objects.size).toBeGreaterThan(0);
  expect(report.results.filter(row => row.object?.table === 'window')).toHaveLength(inventory.objects.size);
  const output = process.env.BIMDOWN_WINDOW_REPLAY_REPORT;
  if (output) {
    const path = resolve(output);
    if (isInProject(path)) throw new Error('Report must be outside the model directory');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ purpose: 'Read-only replay with a synthetic rule', report }, null, 2));
  }
});
