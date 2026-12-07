import type { DataSource } from 'bimdown-editor';
import { appendSurveyVersion, inspectSurveyVersion, parseSurveyHistory, reviewSurveyVersion, SURVEY_HISTORY_PATH,
  surveyVersionPath, type SurveyHistory, type SurveyVersion, type SurveyVersionReview } from './core/property-survey-history.js';
import { surveyAttachmentDigest } from './PropertySurveyAttachments.tsx';

const digest = async (bytes: Uint8Array) => surveyAttachmentDigest(new Uint8Array(bytes).buffer);

async function readIndex(ds: DataSource) {
  const raw = await ds.fetchText(SURVEY_HISTORY_PATH);
  if (raw === null && (await ds.listFiles?.())?.includes(SURVEY_HISTORY_PATH))
    throw new Error('版本台账已存在，但无法读取。');
  return raw;
}

export async function loadSurveyHistory(ds: DataSource) {
  return parseSurveyHistory(await readIndex(ds));
}

async function changeHistory(ds: DataSource, update: (history: SurveyHistory) => Promise<SurveyHistory>) {
  const write = async () => {
    const raw = await readIndex(ds);
    const next = await update(parseSurveyHistory(raw));
    if (await readIndex(ds) !== raw) throw new Error('版本台账已变化，请刷新后重试。');
    await ds.saveFile(SURVEY_HISTORY_PATH, JSON.stringify(next, null, 2) + '\n');
    return next;
  };
  return globalThis.navigator?.locks ? navigator.locks.request(SURVEY_HISTORY_PATH, write) : write();
}

export async function openSurveyVersion(ds: DataSource, entry: SurveyVersion) {
  const bytes = await ds.fetchBinary?.(surveyVersionPath(entry.id));
  const archive = bytes ? new Uint8Array(bytes) : undefined;
  const frozen = await inspectSurveyVersion(entry, archive, digest);
  return { bytes: bytes!, frozen };
}

export function saveSurveyVersion(ds: DataSource, archive: Uint8Array, author: string, source: string) {
  return changeHistory(ds, async history => {
    if (!ds.saveBinary || !ds.fetchBinary) throw new Error('请打开可保存附件的本地项目。');
    const next = await appendSurveyVersion(history, archive, { id: crypto.randomUUID(), at: new Date().toISOString(),
      author: author.trim(), source: source.trim() }, digest);
    await ds.saveBinary(surveyVersionPath(next.entry.id), new Uint8Array(archive).buffer);
    return next.history;
  });
}

export function saveSurveyVersionReview(ds: DataSource, id: string, review: SurveyVersionReview) {
  return changeHistory(ds, async history => {
    const bytes = await ds.fetchBinary?.(surveyVersionPath(id));
    return reviewSurveyVersion(history, id, review, bytes ? new Uint8Array(bytes) : undefined, digest);
  });
}
