import { inspectRoomMeasurementEvidence, type DataSource, type EditorState, type RoomMeasurementEvidence } from 'bimdown-editor';
import { polygonArea } from './core/index.js';
import { projectGeometryPath } from './core/project-input.js';
import { readScopedClearHeightReviews } from '../check/clear-height-review.js';

const scales = new Map([['m', 1], ['mm', 0.001], ['ft', 0.3048], ['in', 0.0254]]);
export type RoomArea = Pick<RoomMeasurementEvidence, 'elementId' | 'name'> & {
  netM2?: number; originalOutline?: { areaM2: number; basis?: string };
} & (
  { status: 'saved' | 'derived'; areaM2: number } | { status: 'unavailable'; reason: string }
);

function areaOf(coordinates: unknown, scale: number) {
  try {
    const rings = (coordinates as number[][][]).map(ring => ring.map(point => {
      if (point.length < 2 || point.some(value => !Number.isFinite(value))) throw new Error('坐标无效');
      return [point[0] * scale, point[1] * scale];
    }));
    const areaM2 = polygonArea(rings);
    if (Number.isFinite(areaM2)) return areaM2;
  } catch { /* Invalid imported coordinates supply no area. */ }
}

export function measureRoom(entry: RoomMeasurementEvidence, scale: number): RoomArea {
  const { elementId, name, recordedNetArea, recordedOutline } = entry;
  const netM2 = recordedNetArea === undefined ? undefined : recordedNetArea * scale ** 2;
  const priorArea = recordedOutline && entry.status !== 'saved' ? areaOf(recordedOutline.geometry?.coordinates, scale) : undefined;
  const room = { elementId, name, netM2: Number.isFinite(netM2) ? netM2 : undefined,
    ...(priorArea !== undefined && { originalOutline: { areaM2: priorArea, basis: recordedOutline?.properties?.boundary_basis } }) };
  if (entry.status === 'unavailable') return { ...room, status: entry.status, reason: entry.reason };
  const areaM2 = areaOf(entry.feature.geometry?.coordinates, scale);
  return areaM2 === undefined ? { ...room, status: 'unavailable', reason: '墙中心线轮廓的坐标、闭合或面积无效。' }
    : { ...room, status: entry.status, areaM2 };
}

export function inspectRoomAreas(state: EditorState, level: string, files: { geometry: string | null; scale: number }, ids?: readonly string[]) {
  return inspectRoomMeasurementEvidence(state, level, files.geometry, ids).map(entry => measureRoom(entry, files.scale));
}

export async function readRoomAreaFiles(ds: Pick<DataSource, 'fetchText' | 'listFiles'>, level: string) {
  const path = projectGeometryPath({ level, table: 'space' });
  const [metadata, geometry] = await Promise.all([ds.fetchText('project_metadata.json'), ds.fetchText(path)]);
  const scale = scales.get(metadata ? JSON.parse(metadata)?.units : undefined);
  if (!scale) throw new Error('项目缺少有效的坐标单位，请检查 project_metadata.json。');
  if (geometry === null && (await ds.listFiles?.())?.includes(path)) throw new Error(`无法读取 ${path}。`);
  return { path, geometry, scale };
}

export async function readRoomAreaClearHeightEvidence(ds: Pick<DataSource, 'fetchText' | 'listFiles'>, level: string, roomId: string) {
  const { rooms } = await readScopedClearHeightReviews(ds, [{ scope: level, table: 'space', id: roomId }], 'JT-02');
  return rooms[0];
}
