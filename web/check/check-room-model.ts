import { parseCsv, type DataSource } from 'bimdown-editor';
import type { ModelLevel } from './storey-height.js';

type Reader = Pick<DataSource, 'fetchText'>;
type Geometry = { type?: unknown; geometry?: { type?: unknown; coordinates?: unknown }; properties?: Record<string, unknown> };
const scales = new Map([['m', 1], ['mm', 0.001], ['ft', 0.3048], ['in', 0.0254]]);
const validScope = (value: string) => !!value && !/[/\\:\0]/.test(value) && value !== '.' && value !== '..';
export const checkNumber = (value: string | undefined) =>
  value?.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined;

export async function readCheckLevels(ds: Reader) {
  const [metadata, table] = await Promise.all([ds.fetchText('project_metadata.json'), ds.fetchText('global/level.csv')]);
  const unit: unknown = metadata ? JSON.parse(metadata)?.units : undefined;
  const levels: ModelLevel[] = table ? parseCsv(table.replace(/^\uFEFF/, '')).map(row => ({
    id: row.id, name: row.name || row.number || row.id, elevation: checkNumber(row.elevation),
    usage: row.usage || undefined, elevationBasis: row.elevation_basis || undefined,
    elevationSource: row.elevation_source || undefined, upperLevelId: row.upper_level_id || undefined,
  })) : [];
  if (levels.some(level => !validScope(level.id)) || new Set(levels.map(level => level.id)).size !== levels.length)
    throw new Error('楼层表有缺失、无效或重复的楼层 ID。');
  return { levels, unit: typeof unit === 'string' ? unit : undefined,
    scale: typeof unit === 'string' ? scales.get(unit) : undefined, raw: [metadata, table] };
}

export async function readCheckRoomFloor(ds: Reader, level: ModelLevel) {
  if (!validScope(level.id)) throw new Error('楼层 ID 无效。');
  const path = `${level.id}/space`;
  const raw = await Promise.all([ds.fetchText(`${path}.csv`), ds.fetchText(`${path}.geojson`)]);
  const csv = raw[0] ? parseCsv(raw[0].replace(/^\uFEFF/, '')) : [];
  const byId = new Map<string, { name: string; features: Geometry[]; csvRow?: Record<string, string> }>();
  for (const row of csv) {
    if (!row.id?.trim() || byId.has(row.id)) throw new Error(`${level.name}的房间表有缺失或重复的 ID。`);
    byId.set(row.id, { name: row.name || row.id, features: [], csvRow: row });
  }
  const geojson = raw[1] ? JSON.parse(raw[1]) : undefined;
  if (geojson && (geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features)))
    throw new Error(`${level.name}的房间轮廓不是有效的 GeoJSON 要素集。`);
  for (const feature of (geojson?.features ?? []) as Geometry[]) {
    const id = feature?.properties?.id;
    if (typeof id !== 'string' && typeof id !== 'number') continue;
    const key = String(id);
    if (!key.trim()) continue;
    const room = byId.get(key) ?? { name: key, features: [] };
    byId.set(key, room);
    room.features.push(feature);
  }
  return { level, byId, csvIds: new Set(csv.map(row => row.id)), path, raw };
}

export async function readCheckRooms(ds: Reader, levels: ModelLevel[]) {
  const data = await Promise.all(levels.map(level => readCheckRoomFloor(ds, level)));
  const rooms = data.flatMap(({ level, byId }) => [...byId].map(([id, room]) => ({
    id, scope: level.id, name: `${level.name} · ${room.name} · ${id}`,
  })));
  const snapshot = JSON.stringify(data.map(room => [room.level.id, room.raw]));
  return { data, rooms, snapshot };
}
