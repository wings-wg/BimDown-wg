import { createHash } from 'node:crypto';
import { openProjectFiles, openProjectText } from '../utils/project-package.js';
import { calculateProjectAreasFromText, type ProjectAreaConfig } from './project-input.js';
import { executeShanghaiPropertyArea, inspectShanghaiPropertyArea, PROPERTY_AREA_PATH } from './shanghai-property.js';
import { inspectPropertyModelEvidence } from './property-model-evidence.js';
import { propertySurveyScope, readSurveyProjectName, renderPropertySurveyDraft } from './property-survey-draft.js';
import { inspectSurveyAttachments, SURVEY_ATTACHMENTS_PATH } from './property-survey-attachments.js';
import { previewPropertyMeasurementImport } from './property-measurement-import.js';
import { packagePropertySurvey } from './property-survey-bundle.js';
import { capturePropertySurveyReplay } from './property-survey-replay.js';
import { compareSurveyVersions, inspectSurveyVersion, parseSurveyHistory, SURVEY_HISTORY_PATH, surveyVersionPath,
  type SurveyVersion } from './property-survey-history.js';

export type { ProjectAreaConfig } from './project-input.js';

export function calculateProjectAreas(path: string, config: ProjectAreaConfig) {
  return calculateProjectAreasFromText(openProjectText(path), config);
}

export function calculateShanghaiPropertyProject(path: string, planText?: string) {
  return executeShanghaiPropertyArea(openProjectText(path), planText);
}

export function inspectShanghaiPropertyProject(path: string, planText?: string) {
  return inspectShanghaiPropertyArea(openProjectText(path), planText);
}

export function inspectPropertyModelProject(path: string) {
  return inspectPropertyModelEvidence(openProjectText(path));
}

export function previewPropertyMeasurementProject(path: string, table: string, draftText?: string) {
  const read = openProjectText(path);
  const metadata = JSON.parse(read('project_metadata.json') ?? 'null');
  return previewPropertyMeasurementImport(draftText ?? read(PROPERTY_AREA_PATH) ?? '', table, metadata?.engineering_revision);
}

export async function renderPropertySurveyProject(path: string, planText?: string, bundle = false, replayInputs = false) {
  const { readText: read, readAttachment } = openProjectFiles(path);
  const plan = planText ?? read(PROPERTY_AREA_PATH);
  const captured = replayInputs ? await capturePropertySurveyReplay('calculate', read, plan) : undefined;
  const result = captured?.result ?? await executeShanghaiPropertyArea(read, plan);
  const projectName = readSurveyProjectName(read('project_metadata.json'));
  const scope = propertySurveyScope(result, plan);
  const attachments = await inspectSurveyAttachments(read(SURVEY_ATTACHMENTS_PATH), scope,
    async (name, size) => readAttachment(name, size), async bytes => createHash('sha256').update(bytes).digest('hex'));
  const hasReviewIssues = result.status === 'success' && (
    (result.surveyVerification && result.surveyVerification.status !== 'within-limit') ||
    (result.publishedComparison && result.publishedComparison.status !== 'matched'));
  const html = renderPropertySurveyDraft(result, projectName, { attachments, includeAttachmentLinks: bundle, scope });
  const archive = bundle ? packagePropertySurvey(result, scope, html, attachments, captured?.replay) : undefined;
  return { status: result.status, hasReviewIssues, html, archive };
}

export async function inspectPropertySurveyHistoryProject(path: string, compare?: [string, string]) {
  const { readText, readAttachment } = openProjectFiles(path);
  const history = parseSurveyHistory(readText(SURVEY_HISTORY_PATH));
  const inspect = (entry: SurveyVersion) => inspectSurveyVersion(entry,
    readAttachment(surveyVersionPath(entry.id), entry.size),
    async bytes => createHash('sha256').update(bytes).digest('hex'));
  if (compare) {
    const before = history.entries.find(entry => entry.id === compare[0]);
    const after = history.entries.find(entry => entry.id === compare[1]);
    if (!before || !after) throw new Error('找不到选中的归档版本。');
    const [old, next] = await Promise.all([inspect(before), inspect(after)]);
    return compareSurveyVersions(before, after, old, next);
  }
  const entries = [];
  for (const entry of history.entries) {
    try {
      await inspect(entry);
      entries.push({ ...entry, integrity: 'verified' as const });
    } catch (error) {
      entries.push({ ...entry, integrity: 'unavailable' as const, diagnostic: error instanceof Error ? error.message : String(error) });
    }
  }
  return { status: entries.every(entry => entry.integrity === 'verified') ? 'verified' as const : 'unavailable' as const, entries };
}
