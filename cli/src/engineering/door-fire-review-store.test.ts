import { describe, expect, it } from 'vitest';
import type { DoorFireReviews } from './door-fire-check.js';
import { diagnoseDoorFireProjectText } from './door-fire-preflight.js';
import { DOOR_FIRE_REVIEW_PATH, findDoorFireProjectReview, parseDoorFireReviewStore,
  readDoorFireProjectReviews, saveDoorFireProjectReviews } from './door-fire-review-store.js';

function fixture() {
  const files = new Map([
    ['global/level.csv', 'id\nlv-1\n'],
    ['lv-1/door.csv', 'id\nd-1\n'],
    ['project_metadata.json', '{"engineering_revision":"fixture-1"}'],
  ]);
  return { files, source: {
    fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, value: string) => { files.set(path, value); },
    listFiles: async () => [...files.keys()],
  } };
}

async function reviewed(reader: ReturnType<typeof fixture>['source']): Promise<DoorFireReviews> {
  const { modelVersion } = await diagnoseDoorFireProjectText(reader.fetchText);
  return { modelVersion, ruleVersion: 'fixture-rule',
    reviews: [{ decision: 'excluded', reviewer: '合成复核人', applicabilitySource: '合成设计图',
      object: { scope: 'lv-1', table: 'door', id: 'd-1' } }] };
}

describe('project GG-12 review storage', () => {
  it('retains prior version packets and restores only the exact model and rule', async () => {
    const { files, source } = fixture();
    const packet = await reviewed(source);
    const former = { ...packet, modelVersion: 'older' };
    const raw = JSON.stringify({ version: 1, packets: [former] });
    files.set(DOOR_FIRE_REVIEW_PATH, raw);
    const written = await saveDoorFireProjectReviews(source, packet, raw);
    const { store } = await readDoorFireProjectReviews(source);
    expect(store.packets).toEqual([former, packet]);
    expect(findDoorFireProjectReview(store, packet.modelVersion, packet.ruleVersion)).toEqual(packet);
    expect(findDoorFireProjectReview(store, packet.modelVersion, 'other')).toBeUndefined();
    const updated = { ...packet, reviews: [{ ...packet.reviews[0], reviewer: '复核人二' }] };
    const next = await saveDoorFireProjectReviews(source, updated, written);
    expect(parseDoorFireReviewStore(next).packets).toEqual([former, updated]);
    expect((await diagnoseDoorFireProjectText(source.fetchText)).modelVersion).toBe(packet.modelVersion);
  });

  it('refuses changed project inputs, concurrent saves and changed or unreadable stores', async () => {
    const { files, source } = fixture();
    const packet = await reviewed(source);
    const first = saveDoorFireProjectReviews(source, packet, null);
    await expect(saveDoorFireProjectReviews(source, packet, null)).rejects.toThrow('正在保存');
    const written = await first;
    await expect(saveDoorFireProjectReviews(source, packet, null)).rejects.toThrow('项目中的防火门复核已变更');
    files.set('lv-1/door.csv', 'id,name\nd-1,changed\n');
    await expect(saveDoorFireProjectReviews(source, packet, written)).rejects.toThrow('工程快照已变更');
    expect(files.get(DOOR_FIRE_REVIEW_PATH)).toBe(written);
    await expect(readDoorFireProjectReviews({ ...source, fetchText: async () => null })).rejects.toThrow('无法读取');
    const duplicate = JSON.stringify({ version: 1, packets: [packet, packet] });
    expect(() => parseDoorFireReviewStore(duplicate)).toThrow('重复');
  });
});
