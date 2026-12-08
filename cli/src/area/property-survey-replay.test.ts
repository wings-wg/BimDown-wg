import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { capturePropertySurveyReplay, replayPropertySurvey } from './property-survey-replay.js';

const fixture = new URL('../../../sample_data/shanghai-property-example/', import.meta.url);
const boundary = 'lv-1/property_boundary.geojson';
const inputs = new Map(['project_metadata.json', 'property_area.json', boundary]
  .map(path => [path, readFileSync(new URL(path, fixture), 'utf8')]));

it('离线复现使用产权轮廓的复算，并定位删除外部轮廓和变更结果', async () => {
  const { result, replay } = await capturePropertySurveyReplay('calculate', path => inputs.get(path));
  expect(result.status).toBe('success');
  expect(replay.files.map(([path]) => path)).toContain(boundary);
  const archived = { ...result, replay };
  expect(await replayPropertySurvey(JSON.stringify(archived))).toMatchObject({ status: 'matched', calculationStatus: 'success' });
  expect(await replayPropertySurvey(JSON.stringify({ ...archived, units: [] })))
    .toMatchObject({ status: 'different', changedFields: ['units'] });
  expect(await replayPropertySurvey(JSON.stringify({ ...archived, replay: {
    ...replay, files: replay.files.filter(([path]) => path !== boundary),
  } }))).toMatchObject({ status: 'different', missing: [boundary], calculationStatus: 'input-incomplete' });
});

it('复现缺资料诊断，旧档明确显示暂无复算输入', async () => {
  const { result, replay } = await capturePropertySurveyReplay('inspect', path => path === boundary ? null : inputs.get(path));
  expect(replay.files).toContainEqual([boundary, null]);
  expect(await replayPropertySurvey(JSON.stringify({ ...result, replay })))
    .toMatchObject({ status: 'matched', calculationStatus: 'input-incomplete', missing: [] });
  expect(await replayPropertySurvey(JSON.stringify(result))).toMatchObject({ status: 'unavailable' });
});
