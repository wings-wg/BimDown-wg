import type { DataSource } from 'bimdown-editor';
import { validateRule, type EngineeringRule } from './core/index.js';
import { fingerprint } from './fingerprint.js';
import { readCheckLevels } from './check-room-model.js';
import { isStoreyPair, manualHeightMetres, storeyHeightMetres, suggestStoreyChoices } from './storey-height.js';
import { parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH } from './tool-evidence.js';

export type StoreyHeightReview = { object: { scope: 'global'; table: 'level'; id: string }; ruleId: string; ruleVersion: string;
  applicability: string; source: string; reviewFingerprint: string } &
  ({ mode: 'upper'; upperLevelId: string } | { mode: 'manual'; heightM: number } | { mode: 'excluded' });
export type StoreyHeightDraft = { mode: '' | 'upper' | 'manual' | 'excluded'; upperLevelId: string; height: string; source: string };
export const blankStoreyHeightDraft: StoreyHeightDraft = { mode: '', upperLevelId: '', height: '', source: '' };
type LevelData = Awaited<ReturnType<typeof readCheckLevels>>;
type Rule = Pick<EngineeringRule, 'id' | 'version' | 'applicability'>;
type Files = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
const present = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const storeyHeightReviewKey = (id: string, rule: Rule) => JSON.stringify([id, rule.id, rule.version, rule.applicability]);

export function indexStoreyHeightReviews(value: unknown) {
  const entries = new Map<string, StoreyHeightReview>(); const duplicates = new Set<string>();
  if (value === undefined) return { entries, duplicates, invalid: false };
  if (!Array.isArray(value) || value.length > 100_000) return { entries, duplicates, invalid: true };
  for (const review of value as (StoreyHeightReview | null)[]) {
    if (review?.object?.scope !== 'global' || review.object.table !== 'level' ||
        ![review.object.id, review.ruleId, review.ruleVersion, review.applicability, review.source, review.reviewFingerprint].every(present) ||
        !/^[a-f0-9]{64}$/.test(review.reviewFingerprint) || !['upper', 'manual', 'excluded'].includes(review.mode) ||
        (review.mode === 'upper' && (!present(review.upperLevelId) || review.upperLevelId === review.object.id)) ||
        (review.mode === 'manual' && (!Number.isFinite(review.heightM) || review.heightM <= 0))) return { entries, duplicates, invalid: true };
    const key = storeyHeightReviewKey(review.object.id, { id: review.ruleId, version: review.ruleVersion, applicability: review.applicability });
    if (entries.has(key)) duplicates.add(key); else entries.set(key, review);
  }
  return { entries, duplicates, invalid: false };
}
export function storeyReviewFingerprint(data: LevelData, id: string, choice: Pick<StoreyHeightDraft, 'mode' | 'upperLevelId'>) {
  const lower = data.levels.find(level => level.id === id);
  const upper = choice.mode === 'upper' ? data.levels.find(level => level.id === choice.upperLevelId) : undefined;
  const interval = upper && lower ? data.levels.filter(level => level.elevation !== undefined && lower.elevation !== undefined &&
    upper.elevation !== undefined && level.elevation >= lower.elevation && level.elevation <= upper.elevation)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : null;
  return fingerprint([data.unit, lower ?? null, upper ?? null, interval]);
}
export async function resolveStoreyHeightReview(index: ReturnType<typeof indexStoreyHeightReviews>, data: LevelData, id: string, rule: Rule) {
  if (index.invalid) return { status: 'invalid' as const, reason: '项目层高复核记录格式无效。' };
  const key = storeyHeightReviewKey(id, rule);
  if (index.duplicates.has(key)) return { status: 'invalid' as const, reason: '该楼层和条款有重复层高复核记录。' };
  const review = index.entries.get(key);
  if (!review) return { status: 'missing' as const };
  if (review.reviewFingerprint !== await storeyReviewFingerprint(data, id, { mode: review.mode, upperLevelId: review.mode === 'upper' ? review.upperLevelId : '' }))
    return { status: 'stale' as const, reason: '楼层、单位或建筑标高配对范围已变化，请重新复核层高。' };
  return { status: 'verified' as const, review };
}
export async function readStoreyHeightReview(ds: Pick<Files, 'fetchText' | 'listFiles'>) {
  const [levelData, raw] = await Promise.all([readCheckLevels(ds), readEngineeringEvidenceText(ds)]);
  const modelRevision: unknown = levelData.raw[0] && JSON.parse(levelData.raw[0])?.engineering_revision;
  if (!present(modelRevision)) throw new Error('保存建筑层高复核需要 engineering_revision。');
  const parsed = parseEvidence(raw, modelRevision);
  return { levelData, raw, modelRevision, parsed, index: indexStoreyHeightReviews(parsed.storeyHeightReviews) };
}
type Snapshot = Awaited<ReturnType<typeof readStoreyHeightReview>>;
export async function getStoreyHeightDraft(snapshot: Snapshot, id: string, rule: Rule) {
  const resolution = await resolveStoreyHeightReview(snapshot.index, snapshot.levelData, id, rule);
  if (resolution.status === 'invalid') throw new Error(resolution.reason);
  if (resolution.status === 'verified') {
    const review = resolution.review;
    return { saved: true, stale: false, draft: { mode: review.mode, upperLevelId: review.mode === 'upper' ? review.upperLevelId : '',
      height: review.mode === 'manual' ? String(review.heightM) : '', source: review.source } as StoreyHeightDraft };
  }
  const suggested = suggestStoreyChoices(snapshot.levelData.levels).get(id);
  return { saved: false, stale: resolution.status === 'stale', draft: { ...blankStoreyHeightDraft,
    ...(suggested?.mode === 'upper' && { mode: 'upper' as const, upperLevelId: suggested.id }) } };
}
export function consecutiveStoreyPairs(snapshot: Snapshot, rule: Rule) {
  const { levels, scale } = snapshot.levelData;
  const suggestions = suggestStoreyChoices(levels);
  const floorNumber = (name: string) => Number(/^F([1-9]\d*)$/i.exec(name.trim())?.[1]);
  return levels.flatMap(lower => {
    const n = floorNumber(lower.name);
    const key = storeyHeightReviewKey(lower.id, rule);
    if (!Number.isSafeInteger(n) || snapshot.index.invalid || snapshot.index.entries.has(key)) return [];
    const choice = suggestions.get(lower.id);
    const upper = choice?.mode === 'upper' ? levels.find(row => row.id === choice.id) : undefined;
    if (!upper || floorNumber(upper.name) !== n + 1 ||
      levels.filter(row => floorNumber(row.name) === n || floorNumber(row.name) === n + 1).length !== 2) return [];
    const heightM = storeyHeightMetres(lower.elevation, upper.elevation, scale);
    if (heightM === undefined || levels.some(row => row.id !== lower.id && row.id !== upper.id &&
      row.elevation !== undefined && row.elevation >= lower.elevation! && row.elevation <= upper.elevation!)) return [];
    return [{ lower, upper, heightM }];
  });
}

export function saveConsecutiveStoreyReviews(ds: Files, snapshot: Snapshot, rule: EngineeringRule, source: string) {
  const drafts = consecutiveStoreyPairs(snapshot, rule).map(({ lower, upper }) => ({
    id: lower.id, draft: { ...blankStoreyHeightDraft, mode: 'upper' as const, upperLevelId: upper.id, source },
  }));
  if (!drafts.length) throw new Error('没有可批量确认的连续楼层。');
  return saveStoreyReviews(ds, snapshot, rule, drafts);
}

export function saveStoreyHeightReview(ds: Files, snapshot: Snapshot, id: string, rule: EngineeringRule, draft: StoreyHeightDraft) {
  return saveStoreyReviews(ds, snapshot, rule, [{ id, draft }]);
}

async function saveStoreyReviews(ds: Files, snapshot: Snapshot, rule: EngineeringRule, drafts: { id: string; draft: StoreyHeightDraft }[]) {
  const write = async () => {
    const [raw, metadata, levels] = await Promise.all([readEngineeringEvidenceText(ds), ds.fetchText('project_metadata.json'), ds.fetchText('global/level.csv')]);
    if (raw !== snapshot.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (metadata !== snapshot.levelData.raw[0] || levels !== snapshot.levelData.raw[1]) throw new Error('楼层或单位已变化，请重新读取后复核。');
    validateRule(rule);
    if (rule.concept !== 'storey.architectural-height' || rule.unit !== 'm') throw new Error('只支持建筑层高标量规则。');
    const value = raw === null ? { version: 1, modelRevision: snapshot.modelRevision, measurements: [], applicability: [] } : JSON.parse(raw);
    const updated = new Map<string, StoreyHeightReview>();
    for (const { id, draft } of drafts) {
      await getStoreyHeightDraft(snapshot, id, rule);
      const lower = snapshot.levelData.levels.find(level => level.id === id);
      if (!lower || !draft.source.trim() || !['upper', 'manual', 'excluded'].includes(draft.mode)) throw new Error('请选择楼层、复核方式并填写适用性及取数依据。');
      const base = { object: { scope: 'global' as const, table: 'level' as const, id }, ruleId: rule.id, ruleVersion: rule.version,
        applicability: rule.applicability, source: draft.source.trim(), reviewFingerprint: await storeyReviewFingerprint(snapshot.levelData, id, draft) };
      let review: StoreyHeightReview;
      if (draft.mode === 'upper') {
        const upper = snapshot.levelData.levels.find(level => level.id === draft.upperLevelId);
        if (!upper || !isStoreyPair(lower, upper) || storeyHeightMetres(lower.elevation, upper.elevation, snapshot.levelData.scale) === undefined)
          throw new Error('配对需要标高有序、口径相容的建筑标高及受支持单位。');
        review = { ...base, mode: 'upper', upperLevelId: upper.id };
      } else if (draft.mode === 'manual') {
        const heightM = draft.height.trim() ? manualHeightMetres(draft.height) : undefined;
        if (heightM === undefined) throw new Error('手工建筑层高须为正的有限米值。');
        review = { ...base, mode: 'manual', heightM };
      } else review = { ...base, mode: 'excluded' };
      updated.set(storeyHeightReviewKey(id, rule), review);
    }
    value.storeyHeightReviews = [...(value.storeyHeightReviews ?? []).filter((entry: StoreyHeightReview) =>
      !updated.has(storeyHeightReviewKey(entry.object.id, { id: entry.ruleId, version: entry.ruleVersion, applicability: entry.applicability }))), ...updated.values()];
    const text = JSON.stringify(value, null, 2) + '\n'; const parsed = parseEvidence(text, snapshot.modelRevision);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    return { ...snapshot, raw: text, parsed, index: indexStoreyHeightReviews(parsed.storeyHeightReviews) };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
