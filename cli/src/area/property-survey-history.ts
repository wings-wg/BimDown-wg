import { cents, squareMetres } from '../engineering/decimal.js';
import { readBuildingSurvey, SURVEY_BUNDLE_LIMIT } from './property-survey-bundle.js';
import { surveyAreaReviewLabels } from './property-survey-draft.js';

export const SURVEY_HISTORY_PATH = 'property_survey_history.json';
const idFormat = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digestFormat = /^[a-f0-9]{64}$/;
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 256;
const isArea = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isDate = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const isDigest = (value: unknown) => typeof value === 'string' && digestFormat.test(value);
type DateAndAuthor = { at: string; author: string; source: string };
export type SurveyVersionReview = DateAndAuthor & { decision: 'reviewed' | 'returned' };
export type SurveyVersion = DateAndAuthor & {
  id: string; parcelId: string; buildingId: string; modelRevision: string;
  status: 'success' | 'input-incomplete' | 'ready-for-review'; pending: string[];
  sha256: string; size: number; review?: SurveyVersionReview;
};
export type SurveyHistory = { version: 1; entries: SurveyVersion[] };
type FrozenUnit = { id: string; entranceId?: string; internalArea: number; sharedArea: number; totalArea: number };
type FrozenCalculation = {
  grossM2?: number; sharedM2?: number; units: FrozenUnit[];
};
type Digest = (bytes: Uint8Array) => Promise<string>;

const validAuthor = (value?: DateAndAuthor | null) => !!value && isDate(value.at) && hasText(value.author) && hasText(value.source);
export function surveyVersionCanAccept(entry: Pick<SurveyVersion, 'status' | 'pending'>) {
  return entry.status === 'success' &&
    !Object.values(surveyAreaReviewLabels).some(label => entry.pending.includes(label));
}
export const surveyVersionPath = (id: string) => {
  if (!idFormat.test(id)) throw new Error('归档编号无效。');
  return `survey_versions/${id}.zip`;
};

export function parseSurveyHistory(text?: string | null): SurveyHistory {
  if (text == null) return { version: 1, entries: [] };
  const history: SurveyHistory | null = JSON.parse(text);
  const seen = new Set<string>();
  if (history?.version !== 1 || !Array.isArray(history.entries) || !history.entries.every(entry => {
    if (!entry || !hasText(entry.id) || !idFormat.test(entry.id) || seen.has(entry.id) || !validAuthor(entry) ||
      !hasText(entry.parcelId) || !hasText(entry.buildingId) || !hasText(entry.modelRevision) ||
      !['success', 'input-incomplete', 'ready-for-review'].includes(entry.status) ||
      !Array.isArray(entry.pending) || !entry.pending.every(hasText) || !isDigest(entry.sha256) ||
      !Number.isInteger(entry.size) || entry.size < 1 || entry.size > SURVEY_BUNDLE_LIMIT) return false;
    seen.add(entry.id);
    const review = entry.review;
    return review === undefined || (validAuthor(review) && review.at >= entry.at &&
      (review.decision === 'returned' || (review.decision === 'reviewed' && surveyVersionCanAccept(entry))));
  })) throw new Error('调查成果版本台账包含无效或重复记录。');
  return history;
}

function getFrozenSurvey(archive: Uint8Array) {
  const { manifest, calculation } = readBuildingSurvey(archive, true);
  const result = JSON.parse(calculation!);
  if (result?.status !== manifest.status || result.modelRevision !== manifest.modelRevision)
    throw new Error('冻结测算记录与版本清单不一致。');
  const frozen: FrozenCalculation = { units: [] };
  if (manifest.status === 'success') {
    if (result.plan?.building?.id !== manifest.buildingId || result.plan.building.parcelId !== manifest.parcelId ||
      result.reconciliation?.adoptedGross !== manifest.grossM2 || !isArea(result.reconciliation.distributed) ||
      !Array.isArray(result.units) || result.units.length > 2_000) throw new Error('冻结测算记录缺少有效的幢面积或分户数据。');
    const seen = new Set<string>();
    for (const unit of result.units as FrozenUnit[]) {
      if (!hasText(unit?.id) || seen.has(unit.id) || (unit.entranceId !== undefined && !hasText(unit.entranceId)) ||
        ![unit.internalArea, unit.sharedArea, unit.totalArea].every(isArea)) throw new Error('冻结测算记录含无效或重复权属单元。');
      seen.add(unit.id);
      frozen.units.push({ id: unit.id, entranceId: unit.entranceId,
        internalArea: unit.internalArea, sharedArea: unit.sharedArea, totalArea: unit.totalArea });
    }
    frozen.grossM2 = manifest.grossM2;
    frozen.sharedM2 = result.reconciliation.distributed;
  }
  return { manifest, frozen };
}

export async function appendSurveyVersion(history: SurveyHistory, archive: Uint8Array,
  input: DateAndAuthor & { id: string }, digest: Digest) {
  surveyVersionPath(input.id);
  if (!validAuthor(input) || history.entries.some(entry => entry.id === input.id)) throw new Error('请提供编制人、归档依据和新的版本编号。');
  const { manifest } = getFrozenSurvey(archive);
  const sha256 = await digest(archive);
  if (!isDigest(sha256)) throw new Error('无法生成归档摘要。');
  const entry: SurveyVersion = { ...input, parcelId: manifest.parcelId!, buildingId: manifest.buildingId!,
    modelRevision: manifest.modelRevision!, status: manifest.status, pending: manifest.pending, sha256, size: archive.byteLength };
  return { history: { ...history, entries: [...history.entries, entry] }, entry };
}

export async function inspectSurveyVersion(entry: SurveyVersion, archive: Uint8Array | null | undefined, digest: Digest) {
  if (!archive) throw new Error('版本归档文件缺失。');
  if (archive.byteLength !== entry.size || await digest(archive) !== entry.sha256)
    throw new Error('版本归档文件与台账摘要不一致。');
  const { manifest, frozen } = getFrozenSurvey(archive);
  if (manifest.parcelId !== entry.parcelId || manifest.buildingId !== entry.buildingId ||
    manifest.modelRevision !== entry.modelRevision || manifest.status !== entry.status ||
    JSON.stringify(manifest.pending) !== JSON.stringify(entry.pending)) throw new Error('版本台账与归档范围或状态不一致。');
  return frozen;
}

export async function reviewSurveyVersion(history: SurveyHistory, id: string, review: SurveyVersionReview,
  archive: Uint8Array | undefined, digest: Digest): Promise<SurveyHistory> {
  const entry = history.entries.find(version => version.id === id);
  if (!entry || entry.review || !validAuthor(review) || review.at < entry.at ||
    !['reviewed', 'returned'].includes(review.decision)) throw new Error('请填写复核人和依据，已记录结论的版本可另建新版。');
  await inspectSurveyVersion(entry, archive, digest);
  if (review.decision === 'reviewed' && !surveyVersionCanAccept(entry))
    throw new Error('请完成面积复算并处理面积对账或复测问题，再归档新版本提交复核。');
  return { ...history, entries: history.entries.map(version => version === entry ? { ...version, review } : version) };
}

export function compareSurveyVersions(before: SurveyVersion, after: SurveyVersion, old: FrozenCalculation, next: FrozenCalculation) {
  if (before.id === after.id || before.parcelId !== after.parcelId || before.buildingId !== after.buildingId)
    throw new Error('请选择同一宗地、同一物理幢的两个不同版本。');
  const scope = { parcelId: before.parcelId, buildingId: before.buildingId,
    before: { id: before.id, modelRevision: before.modelRevision, status: before.status },
    after: { id: after.id, modelRevision: after.modelRevision, status: after.status } };
  const delta = (from?: number, to?: number) => from === undefined || to === undefined
    ? undefined : squareMetres(cents([to]) - cents([from]));
  if (before.status !== 'success' || after.status !== 'success') return { ...scope, rows: [], status: 'pending' as const };
  const previous = new Map(old.units.map(unit => [unit.id, unit]));
  const current = new Map(next.units.map(unit => [unit.id, unit]));
  const rows = [...new Set([...previous.keys(), ...current.keys()])].flatMap(id => {
    const from = previous.get(id);
    const to = current.get(id);
    if (from && to && from.entranceId === to.entranceId && from.internalArea === to.internalArea &&
      from.sharedArea === to.sharedArea && from.totalArea === to.totalArea) return [];
    return [{ id, status: (!from ? 'added' : !to ? 'removed' : 'changed') as 'added' | 'removed' | 'changed',
      before: from, after: to, deltaM2: delta(from?.totalArea, to?.totalArea) }];
  });
  return { ...scope, status: 'compared' as const, gross: { before: old.grossM2, after: next.grossM2,
    delta: delta(old.grossM2, next.grossM2) }, shared: { before: old.sharedM2, after: next.sharedM2,
    delta: delta(old.sharedM2, next.sharedM2) }, rows };
}
