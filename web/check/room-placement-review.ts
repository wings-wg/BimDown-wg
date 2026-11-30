import type { DataSource } from 'bimdown-editor';
import { indexRoomPlacement, placementApplicabilityKey, placementConditions, roomPositions, roomReviewFingerprint, roomUses,
  type PlacementConditionKey, type RoomPlacementClassification } from './room-placement.js';
import { validateRoomPlacementRule, type RoomPlacementRule } from './room-placement-rule.js';
import type { ModelLevel } from './storey-height.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, readScopedObjectRows, TOOL_EVIDENCE_PATH, type ScopedObjectRow } from './tool-evidence.js';

type ProjectFiles = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
export type RoomPlacementReview = {
  decision: '' | 'applies' | 'does-not-apply';
  applicabilitySource: string;
  use: '' | RoomPlacementClassification['use'];
  position: '' | RoomPlacementClassification['position'];
  source: string;
  conditions: Partial<Record<PlacementConditionKey, { outcome: '' | 'provided' | 'missing'; source: string }>>;
};
type Evidence = ReturnType<typeof parseEvidence>;
type Applicability = NonNullable<ReturnType<Evidence['applicability']['get']>>;

export const blankPlacementReview: RoomPlacementReview = {
  decision: '', applicabilitySource: '', use: '', position: '', source: '', conditions: {},
};

export function parsePlacementReviewEvidence(raw: string | null, metadata: string | null) {
  const modelRevision: unknown = metadata && JSON.parse(metadata)?.engineering_revision;
  if (typeof modelRevision !== 'string' || !modelRevision.trim())
    throw new Error('项目缺少工程版本标识 engineering_revision，补齐后可保存复核。');
  const parsed = parseEvidence(raw, modelRevision);
  const placement = indexRoomPlacement(parsed.roomPlacement);
  if (placement.invalid) throw new Error('房间布置证据格式无效，请检查工程证据文件。');
  return { raw, modelRevision, parsed, placement };
}

type ReviewEvidence = ReturnType<typeof parsePlacementReviewEvidence>;

export function getPlacementReview(evidence: ReviewEvidence, room: ScopedObjectRow, rule: RoomPlacementRule, fingerprint: string):
  { draft: RoomPlacementReview; saved: boolean; stale: boolean } {
  const key = objectId(room.object);
  const scope = placementApplicabilityKey(room.object, rule);
  if (evidence.parsed.duplicate.has(scope) || evidence.placement.duplicates.has(key))
    throw new Error('该房间有重复的适用性或布置证据，请处理冲突后再复核。');
  const decision = evidence.parsed.applicability.get(scope);
  const entry = evidence.placement.entries.get(key);
  const stale = (stored: unknown) => stored !== undefined && stored !== fingerprint;
  if (stale(decision?.roomReviewFingerprint) || (decision?.decision === 'applies' && stale(entry?.record.roomReviewFingerprint)))
    return { draft: blankPlacementReview, saved: false, stale: true };
  const record = !entry?.invalid && entry?.record.confirmed && !stale(entry.record.roomReviewFingerprint) ? entry.record : undefined;
  const conditions: RoomPlacementReview['conditions'] = {};
  for (const key of Object.keys(placementConditions) as PlacementConditionKey[]) {
    const fact = record?.provisions?.[key];
    if (fact?.confirmed === true && typeof fact.provided === 'boolean' && typeof fact.source === 'string' && fact.source.trim())
      conditions[key] = { outcome: fact.provided ? 'provided' : 'missing', source: fact.source };
  }
  return { saved: !!decision, stale: false, draft: {
    decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '', use: record?.use ?? '',
    position: record?.position ?? '', source: record?.source ?? '', conditions,
  } };
}

export function storePlacementReview(evidence: ReviewEvidence, room: ScopedObjectRow, rule: RoomPlacementRule,
  fingerprint: string, draft: RoomPlacementReview) {
  validateRoomPlacementRule(rule);
  getPlacementReview(evidence, room, rule, fingerprint);
  if ((draft.decision !== 'applies' && draft.decision !== 'does-not-apply') || !draft.applicabilitySource.trim())
    throw new Error('请选择条款适用性并填写依据。');
  const value = evidence.raw === null
    ? { version: 1, modelRevision: evidence.modelRevision, measurements: [], applicability: [] }
    : JSON.parse(evidence.raw);
  const scope = placementApplicabilityKey(room.object, rule);
  const applicability = (value.applicability as Applicability[]).filter(entry =>
    JSON.stringify([objectId(entry.object), entry.ruleId, entry.ruleVersion, entry.applicability]) !== scope);
  applicability.push({ object: room.object, ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability,
    decision: draft.decision, source: draft.applicabilitySource.trim(), roomReviewFingerprint: fingerprint });
  value.applicability = applicability;
  if (draft.decision === 'applies') {
    if (!draft.use || !Object.hasOwn(roomUses, draft.use) || !draft.position || !Object.hasOwn(roomPositions, draft.position) || !draft.source.trim())
      throw new Error('适用的房间须填写已复核的用途、位置与依据。');
    const provisions: NonNullable<RoomPlacementClassification['provisions']> = {};
    if (draft.position === 'semi-basement' && draft.use !== 'other') {
      for (const key of Object.keys(placementConditions) as PlacementConditionKey[]) {
        const condition = draft.conditions[key];
        if (!condition?.outcome) continue;
        const source = condition.source.trim();
        if (!source || !['provided', 'missing'].includes(condition.outcome))
          throw new Error(`${placementConditions[key]}须填写复核依据。`);
        provisions[key] = { provided: condition.outcome === 'provided', confirmed: true, source };
      }
    }
    const placements = (value.roomPlacement as RoomPlacementClassification[] | undefined) ?? [];
    const remaining = placements
      .filter(entry => objectId(entry.object) !== objectId(room.object));
    const classification: RoomPlacementClassification = { object: room.object, use: draft.use, position: draft.position,
      source: draft.source.trim(), confirmed: true, roomReviewFingerprint: fingerprint };
    if (Object.keys(provisions).length) classification.provisions = provisions;
    value.roomPlacement = [...remaining, classification];
  }
  const text = JSON.stringify(value, null, 2) + '\n';
  parseEvidence(text, evidence.modelRevision);
  return text;
}

export async function savePlacementReview(ds: ProjectFiles, level: ModelLevel, room: ScopedObjectRow, rule: RoomPlacementRule,
  evidence: ReviewEvidence, reviewedLevelFiles: (string | null)[], draft: RoomPlacementReview) {
  const write = async () => {
    const [raw, rooms, metadata, levels] = await Promise.all([
      readEngineeringEvidenceText(ds), readScopedObjectRows(ds, [level], ['space']),
      ds.fetchText('project_metadata.json'), ds.fetchText('global/level.csv'),
    ]);
    if (raw !== evidence.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    const key = objectId(room.object);
    const current = rooms.objects.get(key);
    const digest = await roomReviewFingerprint(level, room.row);
    if (metadata !== reviewedLevelFiles[0] || levels !== reviewedLevelFiles[1] || !current || rooms.ambiguous.has(key) ||
        await roomReviewFingerprint(level, current.row) !== digest)
      throw new Error('房间或楼层记录已变化，请重新读取后再复核。');
    const text = storePlacementReview(evidence, room, rule, digest, draft);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    return parsePlacementReviewEvidence(text, metadata);
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
