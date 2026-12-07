import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { assembleParcelSurveys, packagePropertySurvey } from './property-survey-bundle.js';
import { propertySurveyScope, renderPropertySurveyDraft } from './property-survey-draft.js';
import { appendSurveyVersion, compareSurveyVersions, inspectSurveyVersion, parseSurveyHistory, reviewSurveyVersion,
  type SurveyHistory } from './property-survey-history.js';
import { executeShanghaiPropertyArea, type ShanghaiPropertyPlan } from './shanghai-property.js';

const dir = new URL('../../../sample_data/shanghai-property-entrance-example/', import.meta.url);
const planText = readFileSync(new URL('property_area.json', dir), 'utf8');
const metadata = readFileSync(new URL('project_metadata.json', dir), 'utf8');
const empty: SurveyHistory = { version: 1, entries: [] };
const evidence = { at: '2026-12-07T01:00:00.000Z', author: '合成编制人', source: '合成归档记录' };
const conclusion = { ...evidence, at: '2026-12-07T02:00:00.000Z', author: '合成复核人', source: '合成复核单' };
const firstId = 'd2b08fd8-328a-4c70-8127-5a9e768291b1';
const secondId = 'd2b08fd8-328a-4c70-8127-5a9e768291b2';
const digest = async (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const attachments = { files: new Map<string, Uint8Array>(), rows: [] };

async function build(change = 0, confirmed = true, buildingId = 'B1') {
  const plan: ShanghaiPropertyPlan = JSON.parse(planText);
  const model = JSON.parse(metadata);
  plan.building.id = buildingId;
  plan.modelRevision += change ? '-next' : '';
  model.engineering_revision = plan.modelRevision;
  plan.gross = { ...plan.gross, areaM2: 260 + change } as ShanghaiPropertyPlan['gross'];
  plan.units[0].parts[0] = { ...plan.units[0].parts[0], areaM2: 60 + change } as ShanghaiPropertyPlan['units'][number]['parts'][number];
  plan.review.confirmed = confirmed;
  const raw = JSON.stringify(plan);
  const result = await executeShanghaiPropertyArea(path => path === 'project_metadata.json' ? JSON.stringify(model) : undefined, raw);
  const scope = propertySurveyScope(result, raw);
  return packagePropertySurvey(result, scope, renderPropertySurveyDraft(result, undefined, { attachments, scope }), attachments, true);
}

it('从冻结记录比较同幢两版面积，原档可直接用于宗地汇编', async () => {
  const archive1 = await build();
  const archive2 = await build(1);
  const first = await appendSurveyVersion(empty, archive1, { ...evidence, id: firstId }, digest);
  const second = await appendSurveyVersion(first.history, archive2, { ...evidence, id: secondId }, digest);
  const old = await inspectSurveyVersion(first.entry, archive1, digest);
  const next = await inspectSurveyVersion(second.entry, archive2, digest);
  expect(parseSurveyHistory(JSON.stringify(second.history)).entries).toHaveLength(2);
  expect(compareSurveyVersions(first.entry, second.entry, old, next)).toMatchObject({
    status: 'compared', after: { modelRevision: second.entry.modelRevision },
    gross: { before: 260, after: 261, delta: 1 }, shared: { before: 53, after: 53, delta: 0 },
    rows: expect.arrayContaining([expect.objectContaining({ id: 'A/201', status: 'changed' })]),
  });
  const assembled = assembleParcelSurveys({ version: 1, parcelId: 'P1', source: '合成清单', buildingIds: ['B1'] },
    [{ name: '归档.zip', archive: archive2 }]);
  expect(assembled.summary.buildings[0]).toMatchObject({ grossM2: 261 });
  expect(() => compareSurveyVersions(first.entry, { ...second.entry, buildingId: 'B2' }, old, next)).toThrow(/同一物理幢/);
});

it('待复算只能退回，通过及退回结论各自冻结在原版本', async () => {
  const pendingArchive = await build(0, false);
  const { history, entry } = await appendSurveyVersion(empty, pendingArchive, { ...evidence, id: firstId }, digest);
  const approved = { ...conclusion, decision: 'reviewed' as const };
  await expect(reviewSurveyVersion(history, firstId, approved, pendingArchive, digest)).rejects.toThrow(/完成面积复算/);
  const returned = await reviewSurveyVersion(history, firstId, { ...conclusion, decision: 'returned' }, pendingArchive, digest);
  expect(returned.entries[0].review).toMatchObject({ decision: 'returned', author: conclusion.author });
  await expect(reviewSurveyVersion(returned, firstId, approved, pendingArchive, digest)).rejects.toThrow(/另建新版/);
  const archive = await build(1);
  const next = await appendSurveyVersion(returned, archive, { ...evidence, id: secondId }, digest);
  const done = await reviewSurveyVersion(next.history, secondId, approved, archive, digest);
  expect(done.entries.map(version => version.review?.decision)).toEqual(['returned', 'reviewed']);
  expect(entry.review).toBeUndefined();
  expect(compareSurveyVersions(entry, next.entry, { units: [] }, { units: [] }).status).toBe('pending');
});

it('检测归档丢失、同长度内容替换、索引范围变化及异常版本路径', async () => {
  const archive = await build();
  const { entry } = await appendSurveyVersion(empty, archive, { ...evidence, id: firstId }, digest);
  await expect(inspectSurveyVersion(entry, undefined, digest)).rejects.toThrow(/缺失/);
  const replaced = archive.slice();
  replaced[30] ^= 1;
  await expect(inspectSurveyVersion(entry, replaced, digest)).rejects.toThrow(/摘要不一致/);
  await expect(inspectSurveyVersion({ ...entry, buildingId: 'B8' }, archive, digest)).rejects.toThrow(/范围或状态/);
  expect(() => parseSurveyHistory(JSON.stringify({ version: 1, entries: [{ ...entry, id: '../other' }] }))).toThrow(/无效/);
});
