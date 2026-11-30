import { validateRule, type EngineeringRule } from './core/index.js';

export const ROOM_PLACEMENT_TOOL = 'residential-room-placement@1';
export const ROOM_PLACEMENT_PROFILE = 'gb55038-2025-4.1.3';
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

export function validateRoomPlacementRule(rule: RoomPlacementRule) {
  if (rule?.kind !== 'residential-room-placement' || rule.profile !== ROOM_PLACEMENT_PROFILE ||
      rule.source?.document !== roomPlacementSource.document || rule.source?.locator !== roomPlacementSource.locator ||
      rule.source?.text !== roomPlacementSource.text)
    throw new Error('房间布置规则须绑定已核对的 GB 55038-2025 第 4.1.3 条。');
  validateRule({ ...rule, concept: 'space.residential-placement', unit: 'm', operator: '>=', threshold: 0 });
}
