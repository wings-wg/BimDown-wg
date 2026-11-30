import type { EngineeringDatum } from './core/index.js';
import { objectId, type parseEvidence, type readScopedObjectRows } from './tool-evidence.js';
import type { Blocker } from './pal-readiness.js';
import { ROOM_PLACEMENT_TOOL, validateRoomPlacementRule, type RoomPlacementRule } from './room-placement-rule.js';
import { fingerprint } from './check-run-fingerprint.js';
import type { ModelLevel } from './storey-height.js';
export const placementConditions = {
  layout: '合理布置', ventilation: '通风', moistureProtection: '防潮',
  drainage: '排水', safetyProtection: '安全防护',
} as const;
export type PlacementConditionKey = keyof typeof placementConditions;
type ObjectRef = EngineeringDatum['object'];
export type RoomPlacementClassification = {
  object: ObjectRef;
  use: 'bedroom' | 'living' | 'kitchen' | 'other';
  position: 'above-grade' | 'basement' | 'semi-basement';
  source: string;
  confirmed: boolean;
  roomReviewFingerprint?: string;
  provisions?: Partial<Record<PlacementConditionKey, { provided: boolean; source: string; confirmed: boolean }>>;
};
type PlacementCondition = { key: PlacementConditionKey; label: string; provided: boolean | null; source: string | null };
type PlacementFinding = {
  ruleId: string;
  ruleVersion: string;
  source: RoomPlacementRule['source'];
  modelVersion: string;
  tool: string;
  object: ObjectRef | null;
  name?: string;
  status: 'indeterminate' | 'not-applicable' | 'pass' | 'fail';
  reason: string;
  blocker?: Blocker;
  applicabilitySource?: string;
  roomPlacement?: Pick<RoomPlacementClassification, 'use' | 'position' | 'source'> & { conditions?: PlacementCondition[] };
};
const present = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const roomUses = { bedroom: '卧室', living: '起居室', kitchen: '厨房', other: '其他房间' } as const;
export const roomPositions = { 'above-grade': '地上', basement: '地下室', 'semi-basement': '半地下室' } as const;
export const placementApplicabilityKey = (object: ObjectRef, rule: RoomPlacementRule) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);
export const roomReviewFingerprint = ({ id, name, elevation }: ModelLevel, row: Record<string, string>) =>
  fingerprint([id, name, elevation, row]);

export function indexRoomPlacement(input: unknown) {
  const entries = new Map<string, { record: RoomPlacementClassification; invalid: boolean }>();
  const duplicates = new Set<string>();
  if (input === undefined) return { entries, duplicates, invalid: false };
  if (!Array.isArray(input) || input.length > 100_000) return { entries, duplicates, invalid: true };
  for (const entry of input as (RoomPlacementClassification | null)[]) {
    if (entry?.object?.table !== 'space' || ![entry.object.scope, entry.object.id].every(present))
      return { entries, duplicates, invalid: true };
    const key = objectId(entry.object);
    if (entries.has(key)) duplicates.add(key);
    entries.set(key, { record: entry, invalid: !present(entry.source) || typeof entry.confirmed !== 'boolean' ||
      !Object.hasOwn(roomUses, entry.use) || !Object.hasOwn(roomPositions, entry.position) });
  }
  return { entries, duplicates, invalid: false };
}

export async function checkRoomPlacement(rule: RoomPlacementRule, rooms: Awaited<ReturnType<typeof readScopedObjectRows>>,
  levels: ReadonlyMap<string, ModelLevel>,
  modelVersion: string, evidence: ReturnType<typeof parseEvidence> | undefined,
  evidenceError: string | undefined, placement: ReturnType<typeof indexRoomPlacement>): Promise<PlacementFinding[]> {
  validateRoomPlacementRule(rule);
  const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: ROOM_PLACEMENT_TOOL };
  if (!rooms.objects.size) return [{ ...base, object: null, name: undefined, status: 'indeterminate' as const, reason: '没有可核查的房间清单。' }];
  const results = await Promise.all([...rooms.objects.values()].map(async ({ object, name, row }) => {
    const finding = { ...base, object, name };
    const pending = (reason: string, blocker: Blocker) => ({ ...finding, status: 'indeterminate' as const, reason, blocker });
    if (evidenceError) return pending(evidenceError, 'invalid-evidence');
    const key = objectId(object);
    if (rooms.ambiguous.has(key)) return pending('房间表中该编号重复。', 'input-conflict');
    const scope = placementApplicabilityKey(object, rule);
    const decision = evidence?.applicability.get(scope);
    if (evidence?.duplicate.has(scope)) return pending('房间适用性记录重复。', 'input-conflict');
    if (!rule.reviewed || !decision) return pending('请确认该房间及本条款的适用性。', 'confirm-applicability');
    const level = levels.get(object.scope);
    const currentFingerprint = () => level && roomReviewFingerprint(level, row);
    if (decision.roomReviewFingerprint !== undefined && decision.roomReviewFingerprint !== await currentFingerprint())
      return pending('房间或楼层记录已变化，请重新复核适用性及房间布置。', 'confirm-applicability');
    if (decision.decision === 'does-not-apply')
      return { ...finding, status: 'not-applicable' as const, reason: '经复核该房间不适用此条款。', applicabilitySource: decision.source };
    if (placement.invalid) return pending('房间布置证据格式无效。', 'invalid-evidence');
    if (placement.duplicates.has(key)) return pending('该房间的布置证据重复。', 'input-conflict');
    const entry = placement.entries.get(key);
    if (!entry || entry.invalid || !entry.record.confirmed)
      return pending('缺少已确认的房间用途、地上或地下分类及依据。', 'confirm-room-placement');
    if (entry.record.roomReviewFingerprint !== undefined &&
        entry.record.roomReviewFingerprint !== (decision.roomReviewFingerprint ?? await currentFingerprint()))
      return pending('房间或楼层记录已变化，请重新复核房间用途和位置。', 'confirm-room-placement');
    const { use, position, source, provisions } = entry.record;
    const checked = { ...finding, applicabilitySource: decision.source, roomPlacement: { use, position, source } };
    if (use === 'other') return { ...checked, status: 'not-applicable' as const, reason: '已确认用途不在该条范围内。' };
    if (position === 'above-grade') return { ...checked, status: 'pass' as const, reason: '已确认房间位于地上。' };
    if (position === 'basement') return { ...checked, status: 'fail' as const, reason: '该用途的房间布置在地下室。' };
    const conditions = (Object.keys(placementConditions) as PlacementConditionKey[]).map(key => {
      const fact = provisions?.[key];
      const reviewed = fact?.confirmed === true && typeof fact.provided === 'boolean' && present(fact.source);
      return { key, label: placementConditions[key], provided: reviewed ? fact.provided : null, source: reviewed ? fact.source : null };
    });
    const detailed = { ...checked, roomPlacement: { ...checked.roomPlacement, conditions } };
    const unmet = conditions.filter(item => item.provided === false).map(item => item.label);
    if (unmet.length) return { ...detailed, status: 'fail' as const, reason: `已确认未满足：${unmet.join('、')}。` };
    const missing = conditions.filter(item => item.provided === null).map(item => item.label);
    if (missing.length) return { ...detailed, status: 'indeterminate' as const, blocker: 'confirm-room-provisions' as const,
      reason: `半地下室措施待复核：${missing.join('、')}。` };
    return { ...detailed, status: 'pass' as const, reason: '半地下室布置与五项条件均已复核。' };
  }));
  if (!rooms.missingIds.size) return results;
  return [...results, { ...base, object: null, name: undefined, status: 'indeterminate' as const,
    blocker: 'missing-object' as const, reason: `房间记录缺少编号：${[...rooms.missingIds].join('、')}。` }];
}
