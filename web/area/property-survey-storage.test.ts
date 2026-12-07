import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { createMemoryDataSource, loadProjectFromZip } from 'bimdown-editor/data-sources';
import { packagePropertySurvey, readBuildingSurvey } from './core/property-survey-bundle.js';
import { propertySurveyScope, renderPropertySurveyDraft } from './core/property-survey-draft.js';
import { SHANGHAI_PROFILE } from './core/shanghai-property.js';
import { capturePropertySurveyReplay, replayPropertySurvey } from './core/property-survey-replay.js';
import { loadSurveyHistory, openSurveyVersion, saveSurveyVersion, saveSurveyVersionReview } from './property-survey-storage.js';

it('从项目 ZIP 重开后恢复归档原字节和内部复核结论', async () => {
  const metadata = JSON.stringify({ format_version: 2, engineering_revision: 'r1' });
  const plan = JSON.stringify({ version: 1, profile: SHANGHAI_PROFILE, modelRevision: 'r1', building: { id: 'B1', parcelId: 'P1' } });
  const { result, replay } = await capturePropertySurveyReplay('inspect', path => path === 'project_metadata.json' ? metadata : undefined, plan);
  const scope = propertySurveyScope(result, plan);
  const attachments = { rows: [], files: new Map<string, Uint8Array>() };
  const bytes = packagePropertySurvey(result, scope, renderPropertySurveyDraft(result, undefined, { attachments, scope }), attachments, replay);
  const initial = createMemoryDataSource(new Map([['project_metadata.json', metadata]]));
  const history = await saveSurveyVersion(initial.dataSource, bytes, '编制人', '合成核对');
  await saveSurveyVersionReview(initial.dataSource, history.entries[0].id,
    { at: new Date().toISOString(), author: '复核人', source: '补业务依据', decision: 'returned' });

  const zip = new JSZip();
  for (const [path, content] of initial.getFiles()) zip.file(path, content);
  const restored = createMemoryDataSource(await loadProjectFromZip(await zip.generateAsync({ type: 'blob' }))).dataSource;
  const loaded = await loadSurveyHistory(restored);
  expect(loaded.entries[0]).toMatchObject({ parcelId: 'P1', review: { decision: 'returned', source: '补业务依据' } });
  const frozen = await openSurveyVersion(restored, loaded.entries[0]);
  expect(new Uint8Array(frozen.bytes)).toEqual(bytes);
  const { calculation } = readBuildingSurvey(new Uint8Array(frozen.bytes), true);
  expect(await replayPropertySurvey(calculation!)).toMatchObject({ status: 'matched', calculationStatus: 'input-incomplete' });
});
