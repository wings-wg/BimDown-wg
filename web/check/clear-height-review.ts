import type { DataSource } from 'bimdown-editor';
import { checkClearHeight, type ClearHeightRule } from './core/clear-height.js';
import { textPresent } from './core/tool-recipes.js';
import { fingerprint } from './check-run-fingerprint.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import type { ModelLevel } from './storey-height.js';

type RoomRef = { scope: string; table: 'space'; id: string };
type ReviewedRule = Pick<ClearHeightRule, 'id' | 'version' | 'applicability' | 'nominalHeight'>;
type Measurement = { minimumHeightM: number; usableAreaM2: number; lowAreaM2: number; boundaryRef: string; source: string };
export type SavedClearHeightReview = {
  object: RoomRef;
  ruleId: string;
  ruleVersion: string;
  applicability: string;
  belowHeightMetres: number;
  roomFingerprint: string;
  applicabilitySource: string;
} & ({ decision: 'excluded' | 'sloped' } | { decision: 'applies'; measurement: Measurement });

export type ClearHeightDraft = {
  decision: '' | SavedClearHeightReview['decision'];
  applicabilitySource: string;
  boundaryRef: string;
  minimumHeight: string;
  usableArea: string;
  lowArea: string;
  source: string;
};
export const blankClearHeightDraft: ClearHeightDraft = {
  decision: '', applicabilitySource: '', boundaryRef: '', minimumHeight: '', usableArea: '', lowArea: '', source: '',
};

const reviewKey = (entry: SavedClearHeightReview) => JSON.stringify([
  objectId(entry.object), entry.ruleId, entry.ruleVersion, entry.applicability, entry.belowHeightMetres,
]);
export const clearHeightReviewKey = (object: RoomRef, rule: ReviewedRule) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability, rule.nominalHeight]);

export function clearHeightRoomFingerprint(level: ModelLevel, unit: string | undefined,
  room: { csvRow?: Record<string, string>; features: unknown[] }) {
  return fingerprint([level.id, level.name, level.elevation, unit, room.csvRow ?? null, room.features]);
}

export function indexClearHeightReviews(value: unknown) {
  const entries = new Map<string, SavedClearHeightReview>();
  const duplicates = new Set<string>();
  if (value === undefined) return { entries, duplicates, invalid: false };
  if (!Array.isArray(value) || value.length > 100_000) return { entries, duplicates, invalid: true };
  for (const entry of value as (SavedClearHeightReview | null)[]) {
    if (entry?.object?.table !== 'space' || ![entry.object.scope, entry.object.id, entry.ruleId, entry.ruleVersion,
      entry.applicability, entry.applicabilitySource, entry.roomFingerprint].every(textPresent) ||
      !/^[0-9a-f]{64}$/.test(entry.roomFingerprint) || !Number.isFinite(entry.belowHeightMetres) || entry.belowHeightMetres <= 0 ||
      !['applies', 'excluded', 'sloped'].includes(entry.decision)) return { entries, duplicates, invalid: true };
    if (entry.decision === 'applies') {
      const data = entry.measurement;
      if (!data || ![data.minimumHeightM, data.usableAreaM2, data.lowAreaM2].every(Number.isFinite) ||
        data.minimumHeightM <= 0 || data.usableAreaM2 <= 0 || data.lowAreaM2 < 0 || data.lowAreaM2 > data.usableAreaM2 ||
        !textPresent(data.boundaryRef) || !textPresent(data.source)) return { entries, duplicates, invalid: true };
    }
    const key = reviewKey(entry);
    if (entries.has(key)) duplicates.add(key);
    entries.set(key, entry);
  }
  return { entries, duplicates, invalid: false };
}

export async function resolveClearHeightReview(index: ReturnType<typeof indexClearHeightReviews>, key: string,
  currentFingerprint: () => Promise<string | undefined>) {
  if (index.invalid) return { status: 'invalid' as const, reason: '项目净高复核记录格式无效。', blocker: 'invalid-evidence' as const };
  if (index.duplicates.has(key)) return { status: 'duplicate' as const, reason: '该房间有重复的净高复核记录。', blocker: 'input-conflict' as const };
  const review = index.entries.get(key);
  if (!review) return { status: 'missing' as const };
  if (await currentFingerprint() !== review.roomFingerprint) return { status: 'stale' as const,
    reason: '房间或楼层记录已变化，请重新复核净高证据。', blocker: 'confirm-height-boundary' as const };
  return { status: 'verified' as const, review };
}

export function clearHeightReviewDraft(review: SavedClearHeightReview): ClearHeightDraft {
  const draft = { ...blankClearHeightDraft, decision: review.decision, applicabilitySource: review.applicabilitySource };
  if (review.decision !== 'applies') return draft;
  const measurement = review.measurement;
  return { ...draft, minimumHeight: String(measurement.minimumHeightM), usableArea: String(measurement.usableAreaM2),
    lowArea: String(measurement.lowAreaM2), boundaryRef: measurement.boundaryRef, source: measurement.source };
}

function makeReview(object: RoomRef, rule: ClearHeightRule, roomFingerprint: string, draft: ClearHeightDraft): SavedClearHeightReview {
  const applicabilitySource = draft.applicabilitySource.trim();
  if (!draft.decision || !applicabilitySource) throw new Error('请选择适用性并填写复核依据。');
  const base = { object, ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability,
    belowHeightMetres: rule.nominalHeight, roomFingerprint, applicabilitySource };
  if (draft.decision !== 'applies') return { ...base, decision: draft.decision };
  const boundaryRef = draft.boundaryRef.trim();
  if (!boundaryRef) throw new Error('请填写共同的使用面积边界编号。');
  const number = (value: string) => value.trim() ? Number(value) : NaN;
  const minimumHeightM = number(draft.minimumHeight);
  const usableAreaM2 = number(draft.usableArea);
  const lowAreaM2 = number(draft.lowArea);
  const source = draft.source.trim();
  const result = checkClearHeight({ ...rule, reviewed: true }, { minimumHeight: minimumHeightM, usableArea: usableAreaM2,
    lowArea: lowAreaM2, belowHeight: rule.nominalHeight, source });
  if (result.status === 'indeterminate') throw new Error(result.reason);
  return { ...base, decision: 'applies', measurement: { minimumHeightM, usableAreaM2, lowAreaM2, boundaryRef, source } };
}

export async function readClearHeightReviews(ds: Pick<DataSource, 'fetchText' | 'listFiles'>, modelRevision: string) {
  const raw = await readEngineeringEvidenceText(ds);
  const indexed = indexClearHeightReviews(parseEvidence(raw, modelRevision).roomClearHeightReviews);
  if (indexed.invalid) throw new Error('房间净高复核记录格式无效，请检查工程证据文件。');
  return { raw, ...indexed };
}

export async function saveClearHeightReview(ds: Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>,
  object: RoomRef, rule: ClearHeightRule, roomFingerprint: string, draft: ClearHeightDraft,
  snapshot: { modelRevision: string; evidence: string | null; modelFiles: ReadonlyMap<string, string | null> }) {
  const review = makeReview(object, rule, roomFingerprint, draft);
  const write = async () => {
    const [current, modelFiles] = await Promise.all([readClearHeightReviews(ds, snapshot.modelRevision),
      Promise.all([...snapshot.modelFiles].map(async ([path, text]) => [await ds.fetchText(path), text]))]);
    if (current.raw !== snapshot.evidence) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (modelFiles.some(([actual, reviewed]) => actual !== reviewed))
      throw new Error('房间或楼层记录已变化，请刷新模型证据后再复核。');
    const key = reviewKey(review);
    if (current.duplicates.has(key)) throw new Error('该房间有重复的净高复核记录，请先处理冲突。');
    const value = current.raw === null
      ? { version: 1, modelRevision: snapshot.modelRevision, measurements: [], applicability: [], roomClearHeightReviews: [] }
      : JSON.parse(current.raw);
    const existing: SavedClearHeightReview[] = value.roomClearHeightReviews ?? [];
    value.roomClearHeightReviews = [...existing.filter(entry => reviewKey(entry) !== key), review];
    if (indexClearHeightReviews(value.roomClearHeightReviews).invalid) throw new Error('净高复核记录无效或超过限制。');
    const raw = JSON.stringify(value, null, 2) + '\n';
    await ds.saveFile(TOOL_EVIDENCE_PATH, raw);
    return { raw, review };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
