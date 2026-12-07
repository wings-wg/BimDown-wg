import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { previewPropertyMeasurementImport, propertyMeasurementHeaders } from './property-measurement-import.js';
import { executeShanghaiPropertyArea, type ShanghaiPropertyPlan } from './shanghai-property.js';

const sample = new URL('../../../sample_data/shanghai-property-entrance-example/', import.meta.url);
const reviewedText = readFileSync(new URL('property_area.json', sample), 'utf8');
const metadata = readFileSync(new URL('project_metadata.json', sample), 'utf8');
const revision = 'synthetic-sh-entrance-v1';
const source = '合成权属及服务范围复核';
const sheet = (...rows: string[][]) => '\uFEFF' + [propertyMeasurementHeaders, ...rows].map(row => row.join('\t')).join('\r\n') + '\r\n';
const row = (...values: string[]) => ['P1', 'B1', revision, ...values];

it('将同批名册和独立测量分项带入草稿，保留已有受益范围并重新审核', async () => {
  const plan: ShanghaiPropertyPlan = JSON.parse(reviewedText);
  const table = sheet(
    ...plan.units.map(unit => row('套内中心线', unit.parts[0].id, unit.id, '', String(unit.parts[0].areaM2), unit.parts[0].source)),
    ...plan.units.map(unit => row('权属单元', '', unit.id, unit.entranceId!, '', unit.ownershipSource)),
    row('幢总量', 'gross', '', '', '260.00', source),
    ...plan.common.parts.map(part => row('共有中心线', part.id, '', '', String(part.areaM2), part.source)),
    ...plan.deductions.map(part => row('独立使用扣除', part.id, '', '', String(part.areaM2), part.source)),
  );
  const blank = { ...plan, gross: { id: 'gross', source: '', areaM2: null }, units: [], deductions: [],
    common: { ...plan.common, parts: [] } };
  const preview = previewPropertyMeasurementImport(JSON.stringify(blank), table, revision);
  expect(preview.status).toBe('ready');
  if (preview.status !== 'ready') throw new Error(preview.status);
  expect(preview.rows.map(item => item.status)).toEqual(Array(preview.rows.length).fill('new'));
  expect(preview.draft.review).toEqual({ confirmed: false, source: '' });
  expect(preview.draft.common.groups).toEqual(plan.common.groups);
  const imported = preview.draft;
  expect(previewPropertyMeasurementImport(JSON.stringify(imported), table, revision).status).toBe('unchanged');
  const report = await executeShanghaiPropertyArea(path => path === 'project_metadata.json' ? metadata : undefined,
    JSON.stringify({ ...imported, review: plan.review }));
  expect(report).toMatchObject({ status: 'success', reconciliation: { distributed: 53 },
    units: expect.arrayContaining([expect.objectContaining({ id: 'A/201', totalArea: 79.2 })]) });
});

it('拒绝跨幢、旧版本、未登记权属、重复和覆盖，出现待核行时不生成草稿', () => {
  const preview = previewPropertyMeasurementImport(reviewedText, sheet(
    ['P1', 'B2', revision, '权属单元', '', 'A/201', 'A', '', source],
    ['P1', 'B1', '旧版', '权属单元', '', 'A/201', 'A', '', source],
    row('套内中心线', 'candidate', '201', '', '25', source),
    row('套内中心线', 'candidate', 'A/201', '', '25', source),
    row('套内中心线', 'unit-A-201', 'A/201', '', '61', source),
    row('幢总量', 'other-gross', '', '', '260', source),
    row('共有中心线', 'valid', '', '', '1', source),
  ), revision);
  expect(preview).toMatchObject({ status: 'blocked', rows: [
    { line: 2, status: 'blocked', message: expect.stringContaining('不一致') },
    { line: 3, status: 'blocked', message: expect.stringContaining('不一致') },
    { line: 4, status: 'blocked', message: expect.stringContaining('已登记权属单元') },
    { line: 5, status: 'blocked', message: expect.stringContaining('重复') },
    { line: 6, status: 'blocked', message: expect.stringContaining('已存在') },
    { line: 7, status: 'blocked', message: expect.stringContaining('已有幢总量') },
    { line: 8, status: 'new' },
  ] });
  expect(preview).not.toHaveProperty('draft');
});

it('保留空白底稿的幢总量编号，零值须明示且空白面积进入待核', () => {
  const plan: ShanghaiPropertyPlan = JSON.parse(reviewedText);
  const draft = JSON.stringify({ ...plan, gross: { id: 'gross', source: '', areaM2: null } });
  expect(previewPropertyMeasurementImport(draft, sheet(
    row('共有中心线', 'gross', '', '', '0', source),
    row('共有中心线', 'empty-area', '', '', '', source),
    row('共有中心线', 'explicit-zero', '', '', '0', source),
  ), revision)).toMatchObject({ status: 'blocked', rows: [
    { status: 'blocked', message: expect.stringContaining('幢总量') },
    { status: 'blocked', message: expect.stringContaining('十进制') },
    { status: 'new' },
  ] });
});
