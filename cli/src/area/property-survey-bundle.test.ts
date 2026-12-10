import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { assembleParcelSurveys, packageParcelSurveys, packagePropertySurvey, readBuildingSurvey,
  SURVEY_INDEX, SURVEY_REPORT } from './property-survey-bundle.js';
import { propertySurveyScope, renderPropertySurveyDraft } from './property-survey-draft.js';
import { executeShanghaiPropertyArea, type ShanghaiPropertyPlan } from './shanghai-property.js';
import { allocateParcelCommonArea, type ParcelAllocationPlan } from './parcel-allocation.js';
import { capturePropertySurveyReplay, replayPropertySurvey } from './property-survey-replay.js';

const fixture = new URL('../../../sample_data/shanghai-property-entrance-example/', import.meta.url);
const planText = readFileSync(new URL('property_area.json', fixture), 'utf8');
const metadata = readFileSync(new URL('project_metadata.json', fixture), 'utf8');
const attachments = { rows: [], files: new Map<string, Uint8Array>() };
const roster = { version: 1 as const, parcelId: 'P1', source: '<b>合成幢清单</b>', buildingIds: ['B1', 'B2'],
  published: { source: '独立公布成果', grossM2: 521 } };

async function getBuilding(name: string, parcel = 'P1', confirmed = true) {
  const plan: ShanghaiPropertyPlan = JSON.parse(planText);
  plan.building.id = name;
  plan.building.parcelId = parcel;
  plan.review.confirmed = confirmed;
  const raw = JSON.stringify(plan);
  const result = await executeShanghaiPropertyArea(path => path === 'project_metadata.json' ? metadata : undefined, raw);
  const scope = propertySurveyScope(result, raw);
  const html = renderPropertySurveyDraft(result, undefined, { attachments, scope });
  return { name: `${name}.zip`, archive: packagePropertySurvey(result, scope, html, attachments) };
}

it('allocates parcel shares to verified buildings, conserves cents and reconciles posted amounts by part', async () => {
  const files = await Promise.all(['B1', 'B2', 'B3'].map(id => getBuilding(id)));
  const buildings = files.map(file => {
    const { buildingId, modelRevision } = readBuildingSurvey(file.archive).manifest;
    return { buildingId: buildingId!, modelRevision: modelRevision! };
  });
  const plan: ParcelAllocationPlan = {
    version: 1, parcelId: 'P1', source: '合成幢清单', buildings, review: { confirmed: true, source: '合成审核' },
    parts: [{ id: 'pump', areaM2: 10.01, areaSource: '合成测绘', serviceSource: '服务 B1、B2', allocationSource: '等权',
      excludedFromBuildingBase: true, recipients: [{ buildingId: 'B2', weight: 1 }, { buildingId: 'B1', weight: 1 }] }],
  };
  const preview = allocateParcelCommonArea(plan, files);
  expect(preview).toMatchObject({
    status: 'pending-posting', total: { sourceM2: 10.01, allocatedM2: 10.01, differenceM2: 0, missingCount: 2 },
    backfill: [
      { buildingId: 'B1', incomingM2: 5.01 }, { buildingId: 'B2', incomingM2: 5 }, { buildingId: 'B3', incomingM2: 0, items: [] },
    ],
  });
  const postings = buildings.slice(0, 2).map((building, index) =>
    ({ ...building, partId: 'pump', areaM2: index ? 5 : 5.01, source: '已回填台账' }));
  const reconciled = allocateParcelCommonArea({ ...plan, postings }, files);
  expect(reconciled.status).toBe('reconciled');
  expect(allocateParcelCommonArea({ ...plan, postings: [{ ...postings[0], areaM2: 5 }, postings[1]] }, files))
    .toMatchObject({ status: 'mismatch', total: { mismatchCount: 1 } });
  expect(() => allocateParcelCommonArea({ ...plan, postings: [{ ...postings[0], modelRevision: 'old' }] }, files)).toThrow('版本');
  expect(() => allocateParcelCommonArea(plan, [files[0], files[0], files[2]])).toThrow('需要同一宗地');
  expect(() => allocateParcelCommonArea({ ...plan, parts: [{ ...plan.parts[0], excludedFromBuildingBase: false }] }, files)).toThrow('去重');

  const single: ShanghaiPropertyPlan = JSON.parse(planText);
  const read = (path: string) => path === 'project_metadata.json' ? metadata : undefined;
  single.parcelTransfer = { report: reconciled, review: { confirmed: true, source: '合成转入审核' },
    scopes: [{ partId: 'pump', beneficiaryUnitIds: ['A/201', 'A/202'], source: '仅服务 A 门栋' }] };
  const { result, replay } = await capturePropertySurveyReplay('calculate', read, JSON.stringify(single));
  expect(result).toMatchObject({ status: 'success', reconciliation: { adoptedGross: 260 },
    parcelTransfer: { incomingM2: 5.01, distributedM2: 5.01, differenceM2: 0 } });
  if (result.status !== 'success') throw new Error('Expected successful unit allocation');
  expect(result.units.map(unit => unit.parcelSharedArea)).toEqual([3.01, 2, 0, 0]);
  expect(result.units[0]).toMatchObject({ buildingSharedArea: 19.2, sharedArea: 22.21, totalArea: 82.21 });
  const html = renderPropertySurveyDraft(result);
  expect(html).toContain('本幢共有（m²）');
  expect(html).toContain('跨幢转入（m²）');
  expect(html).toContain('82.21');
  expect((await replayPropertySurvey(JSON.stringify({ ...result, replay }))).status).toBe('matched');
  const finalBundle = packagePropertySurvey(result, propertySurveyScope(result), html, attachments);
  expect(() => allocateParcelCommonArea(plan, [{ name: 'B1-final.zip', archive: finalBundle }, ...files.slice(1)]))
    .toThrow('转入前');
  single.parcelTransfer.scopes[0].beneficiaryUnitIds = ['A/201', '未知户'];
  expect(await executeShanghaiPropertyArea(read, JSON.stringify(single))).toMatchObject({ status: 'input-incomplete',
    diagnostics: [expect.objectContaining({ field: 'parcelTransfer' })] });
});

it('按独立幢清单汇编原始单幢包和总目录，保留公布差额和待核事项', async () => {
  const b1 = await getBuilding('B1');
  const b2 = await getBuilding('B2');
  const assembly = assembleParcelSurveys(roster, [b2, b1]);
  expect(assembly.summary).toMatchObject({ status: 'review', total: {
    calculatedBuildings: 2, listedGrossM2: 520, publishedGrossM2: 521, differenceM2: -1,
  }, buildings: [
    { buildingId: 'B1', status: 'review', path: 'buildings/01-property-survey.zip', pending: expect.arrayContaining(['调查认签']) },
    { buildingId: 'B2', status: 'review', path: 'buildings/02-property-survey.zip' },
  ] });
  const archive = unzipSync(packageParcelSurveys(assembly));
  expect(archive['buildings/01-property-survey.zip']).toEqual(b1.archive);
  expect(archive['buildings/02-property-survey.zip']).toEqual(b2.archive);
  const html = strFromU8(archive['parcel-survey-index.html']);
  expect(html).toContain('&lt;b&gt;合成幢清单&lt;/b&gt;');
  expect(html).toContain('520.00 m²');
  expect(JSON.parse(strFromU8(archive['parcel-survey-summary.json']))).toMatchObject({ status: 'review' });
});

it('缺幢及待复算时显示已复算小计，完整合计和公布差额留空', async () => {
  const b1 = await getBuilding('B1');
  const b2 = await getBuilding('B2', 'P1', false);
  const missing = assembleParcelSurveys(roster, [b1]);
  expect(missing.summary.buildings[1].status).toBe('missing');
  const pending = assembleParcelSurveys(roster, [b1, b2]);
  expect(pending.summary).toMatchObject({ status: 'incomplete',
    total: { calculatedBuildings: 1, listedGrossM2: 260, expectedBuildings: 2 },
    buildings: [{ status: 'review' }, { status: 'pending', pending: expect.arrayContaining(['review']) }],
  });
  expect(pending.summary.total.differenceM2).toBeUndefined();
  expect(pending.files.get('buildings/02-property-survey.zip')).toEqual(b2.archive);
});

it('重复幢、外宗地及异常 ZIP 均无归档路径', async () => {
  const b1 = await getBuilding('B1');
  const foreign = await getBuilding('B2', 'P2');
  const legacy = zipSync({ [SURVEY_REPORT]: strToU8('原报告') });
  const invalid = zipSync({ ...unzipSync(b1.archive), '../outside.txt': strToU8('invalid') });
  const malformed = zipSync({ [SURVEY_INDEX]: strToU8('{}'), [SURVEY_REPORT]: strToU8('草稿') });
  const result = assembleParcelSurveys(roster, [
    b1, { ...b1, name: '重复 B1.zip' }, foreign, { name: '旧包.zip', archive: legacy },
    { name: '异常路径.zip', archive: invalid }, { name: '无作用域.zip', archive: malformed },
  ]);
  expect(result.files.size).toBe(0);
  expect(result.summary.buildings.map(row => row.status)).toEqual(['duplicate', 'missing']);
  expect(result.summary.rejected.map(row => row.diagnostic)).toEqual([
    expect.stringContaining('范围'), expect.stringContaining('重新导出'), expect.stringContaining('未知条目'),
    expect.stringContaining('缺少有效'),
  ]);
});
