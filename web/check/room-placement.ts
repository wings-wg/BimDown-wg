import { validateRule, type EngineeringRule, type EngineeringDatum } from './core/index.js';
import { objectId, type parseEvidence, type readScopedObjectRows } from './tool-evidence.js';
import type { Blocker } from './pal-readiness.js';

export const ROOM_PLACEMENT_TOOL = 'residential-room-placement@1';
export const ROOM_PLACEMENT_PROFILE = 'gb55038-2025-4.1.3';
export const placementConditions = {
  layout: '合理布置', ventilation: '通风', moistureProtection: '防潮',
  drainage: '排水', safetyProtection: '安全防护',
} as const;
export const roomPlacementSource = {
  document: 'GB 55038-2025 住宅项目规范', locator: '4.1.3',
  text: '地下室禁设卧室、起居室和厨房。半地下室布置这些房间时，应复核布局及通风、防潮、排水和安全防护。',
};
export const roomPlacementConflict = 'ZT-02 原表将地下室与半地下室一律禁设，且未覆盖厨房。请核对 GB 55038-2025 第 4.1.3 条并使用分支规则。';
export const hasRoomPlacementConflict = (id: string, limit: string) =>
  id === 'ZT-02' && /不得设于地下或半地下/.test(limit.replace(/\s+/g, ''));

export type RoomPlacementRule = Pick<EngineeringRule, 'id' | 'version' | 'reviewed' | 'source' | 'applicability'> & {
  kind: 'residential-room-placement';
  profile: typeof ROOM_PLACEMENT_PROFILE;
};
type Condition = keyof typeof placementConditions;
type ObjectRef = EngineeringDatum['object'];
type Classification = {
  object: ObjectRef;
  use: 'bedroom' | 'living' | 'kitchen' | 'other';
  position: 'above-grade' | 'basement' | 'semi-basement';
  source: string;
  confirmed: boolean;
  provisions?: Partial<Record<Condition, { provided: boolean; source: string; confirmed: boolean }>>;
};
const present = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const roomUses = { bedroom: '卧室', living: '起居室', kitchen: '厨房', other: '其他房间' } as const;
export const roomPositions = { 'above-grade': '地上', basement: '地下室', 'semi-basement': '半地下室' } as const;

export function validateRoomPlacementRule(rule: RoomPlacementRule) {
  if (rule?.kind !== 'residential-room-placement' || rule.profile !== ROOM_PLACEMENT_PROFILE ||
      !rule.source?.document?.includes('GB 55038-2025') || rule.source?.locator !== '4.1.3' ||
      rule.source?.text !== roomPlacementSource.text)
    throw new Error('房间布置规则须绑定 GB 55038-2025 第 4.1.3 条的已核对规则原文依据。');
  validateRule({ ...rule, concept: 'space.residential-placement', unit: 'm', operator: '>=', threshold: 0 });
}

export function indexRoomPlacement(input: unknown) {
  const entries = new Map<string, { record: Classification; invalid: boolean }>();
  const duplicates = new Set<string>();
  if (input === undefined) return { entries, duplicates, invalid: false };
  if (!Array.isArray(input) || input.length > 100_000) return { entries, duplicates, invalid: true };
  for (const entry of input as (Classification | null)[]) {
    if (entry?.object?.table !== 'space' || ![entry.object.scope, entry.object.id].every(present))
      return { entries, duplicates, invalid: true };
    const key = objectId(entry.object);
    if (entries.has(key)) duplicates.add(key);
    entries.set(key, { record: entry, invalid: !present(entry.source) || typeof entry.confirmed !== 'boolean' ||
      !Object.hasOwn(roomUses, entry.use) || !Object.hasOwn(roomPositions, entry.position) });
  }
  return { entries, duplicates, invalid: false };
}

export function checkRoomPlacement(rule: RoomPlacementRule, rooms: Awaited<ReturnType<typeof readScopedObjectRows>>,
  modelVersion: string, evidence: ReturnType<typeof parseEvidence> | undefined,
  evidenceError: string | undefined, placement: ReturnType<typeof indexRoomPlacement>) {
  validateRoomPlacementRule(rule);
  const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: ROOM_PLACEMENT_TOOL };
  if (!rooms.objects.size) return [{ ...base, object: null, name: undefined, status: 'indeterminate' as const, reason: '没有可核查的房间清单。' }];
  const results = [...rooms.objects.values()].map(({ object, name }) => {
    const row = { ...base, object, name };
    const pending = (reason: string, blocker: Blocker) => ({ ...row, status: 'indeterminate' as const, reason, blocker });
    if (evidenceError) return pending(evidenceError, 'invalid-evidence');
    const key = objectId(object);
    if (rooms.ambiguous.has(key)) return pending('房间表中该编号重复。', 'input-conflict');
    const scope = JSON.stringify([key, rule.id, rule.version, rule.applicability]);
    const decision = evidence?.applicability.get(scope);
    if (evidence?.duplicate.has(scope)) return pending('房间适用性记录重复。', 'input-conflict');
    if (!rule.reviewed || !decision) return pending('请确认该房间及本条款的适用性。', 'confirm-applicability');
    if (decision.decision === 'does-not-apply')
      return { ...row, status: 'not-applicable' as const, applicabilitySource: decision.source };
    if (placement.invalid) return pending('房间布置证据格式无效。', 'invalid-evidence');
    if (placement.duplicates.has(key)) return pending('该房间的布置证据重复。', 'input-conflict');
    const entry = placement.entries.get(key);
    if (!entry || entry.invalid || !entry.record.confirmed)
      return pending('缺少已确认的房间用途、地上或地下分类及依据。', 'confirm-room-placement');
    const { use, position, source, provisions } = entry.record;
    const checked = { ...row, applicabilitySource: decision.source, roomPlacement: { use, position, source } };
    if (use === 'other') return { ...checked, status: 'not-applicable' as const, reason: '已确认用途不在该条范围内。' };
    if (position === 'above-grade') return { ...checked, status: 'pass' as const, reason: '已确认房间位于地上。' };
    if (position === 'basement') return { ...checked, status: 'fail' as const, reason: '该用途的房间布置在地下室。' };
    const conditions = (Object.keys(placementConditions) as Condition[]).map(key => {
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
  });
  return [...results, ...[...rooms.missingIds].map(file => ({ ...base, object: null, name: file,
    status: 'indeterminate' as const, blocker: 'missing-object' as const, reason: '房间记录缺少编号。' }))];
}
