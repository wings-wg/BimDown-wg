import { describe, expect, it } from 'vitest';
import type { RoomMeasurementEvidence } from 'bimdown-editor';
import { measureRoom, readRoomAreaFiles } from './room-area-evidence.js';

describe('room area evidence display', () => {
  const room = { elementId: 'sp-1', name: '合成房间' };
  const stored: RoomMeasurementEvidence = { ...room, status: 'saved', recordedNetArea: 12_000_000,
    feature: { geometry: { type: 'Polygon', coordinates: [
      [[0, 0, 0], [4000, 0, 0], [4000, 4000, 0], [0, 4000, 0], [0, 0, 0]],
      [[1000, 1000], [1000, 2000], [2000, 2000], [2000, 1000], [1000, 1000]],
    ] } } };

  it('deducts holes and converts both values to square metres as separate measurements', () => {
    expect(measureRoom(stored, 0.001)).toEqual({ ...room, status: 'saved', areaM2: 15, netM2: 12 });
    expect(measureRoom({ ...stored, status: 'derived', recordedNetArea: undefined }, 0.001))
      .toMatchObject({ status: 'derived', areaM2: 15, netM2: undefined });
  });

  it('does not report an area from an open loop or a missing centre-line outline', () => {
    const open = { ...stored, feature: { geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]] } } };
    expect(measureRoom(open, 0.001)).toEqual({ ...room, status: 'unavailable', netM2: 12,
      reason: '墙中心线轮廓的坐标、闭合或面积无效。' });
    expect(measureRoom({ ...room, status: 'unavailable', reason: '房间有多个定位点' }, 1)).toMatchObject({ status: 'unavailable' });
  });

  it('distinguishes a geometry file that is absent from one that cannot be read', async () => {
    const fetchText = async (path: string) => path === 'project_metadata.json' ? '{"units":"mm"}' : null;
    await expect(readRoomAreaFiles({ fetchText, listFiles: async () => [] }, 'lv-1'))
      .resolves.toEqual({ path: 'lv-1/space.geojson', geometry: null, scale: 0.001 });
    await expect(readRoomAreaFiles({ fetchText, listFiles: async () => ['lv-1/space.geojson'] }, 'lv-1'))
      .rejects.toThrow('无法读取 lv-1/space.geojson');
    await expect(readRoomAreaFiles({ fetchText: async () => null }, 'lv-1')).rejects.toThrow('坐标单位');
  });
});
