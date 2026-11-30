import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { LineElement, PointElement } from '../model/elements.ts';
import { initialState } from './editorReducer.ts';
import { createHarness } from '../test/authorHarness.ts';
import { fc, memoryDataSource } from '../test/memoryDataSource.ts';
import { loadProject, parseCsv } from '../utils/loader.ts';
import { persistDocument } from '../utils/persist.ts';
import { centerlineRoomMeasurementGeometry, generateMeasurementOutlines, inspectRoomMeasurementEvidence } from './measurementOutlines.ts';

const path = 'lv-1/space.geojson';
const level = { id: 'lv-1', name: 'F1', number: '1', elevation: 0 };

function room(id: string, x: number, y: number): PointElement {
  return { id, tableName: 'space', discipline: 'architecture', geometry: 'point', position: { x, y },
    width: 0.3, height: 0.3, attrs: { id, x: String(x), y: String(y), name: id } };
}

function wall(id: string, x1: number, y1: number, x2: number, y2: number): LineElement {
  return { id, tableName: 'wall', discipline: 'architecture', geometry: 'line',
    start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, strokeWidth: 0.2, attrs: { id, thickness: '0.2' } };
}

function square(prefix: string, x: number, y: number, size = 4) {
  return [
    wall(`${prefix}-1`, x, y, x + size, y), wall(`${prefix}-2`, x + size, y, x + size, y + size),
    wall(`${prefix}-3`, x + size, y + size, x, y + size), wall(`${prefix}-4`, x, y + size, x, y),
  ];
}

describe('measurement outlines', () => {
  it('measures from centre lines even when a saved room polygon uses a different basis', () => {
    const h = createHarness([level]);
    h.dispatch({ type: 'CREATE_ELEMENTS', elements: [...square('w', 0, 0), room('sp-1', 2, 2)] });
    const content = fc([{ type: 'Feature', properties: { id: 'sp-1', boundary_basis: 'revit-room-finish', net_area: 14.44 },
      geometry: { type: 'Polygon', coordinates: [[[0.1, 0.1], [3.9, 0.1], [3.9, 3.9], [0.1, 3.9], [0.1, 0.1]]] } }]);
    const read = (saved: string | null) => JSON.parse(centerlineRoomMeasurementGeometry(h.state, level.id, ['sp-1'], saved)).features[0];
    expect(read(content)).toEqual(read(null));
    expect(read(content)).toMatchObject({ properties: { boundary_basis: 'wall-centerline', boundary_source: 'model-wall-graph' } });
    expect(read(content).geometry.coordinates[0]).toEqual(expect.arrayContaining([[0, 0], [4, 0], [4, 4], [0, 4]]));
    expect(() => centerlineRoomMeasurementGeometry(h.state, level.id, ['sp-missing'], content)).toThrow('缺少有效的墙中心线轮廓');
  });

  it('writes a wall-centre polygon and uses the existing save queue to keep room deletions consistent', async () => {
    const h = createHarness([level]);
    h.dispatch({ type: 'CREATE_ELEMENTS', elements: [...square('w', 0, 0),
      wall('w-stub', 0, 2, 2, 2), room('sp-1', 2, 3)] });
    const ds = memoryDataSource({});
    const generated = await generateMeasurementOutlines(h.state, ds, 'level');
    expect(generated).toEqual({ generated: 1, preserved: 0, issues: [] });
    const [feature] = JSON.parse(ds.files[path]).features;
    const [ring] = feature.geometry.coordinates as [number, number][][];
    expect(ring[0]).toEqual(ring.at(-1));
    expect(ring).not.toContainEqual([2, 2]);
    const area = Math.abs(ring.slice(0, -1).reduce((sum, [x, y], i) =>
      sum + x * ring[i + 1][1] - y * ring[i + 1][0], 0) / 2);
    expect(area).toBe(16);
    expect(feature.properties.net_area).toBeCloseTo(14.44);

    const repeated = generateMeasurementOutlines(h.state, ds, 'level');
    h.dispatch({ type: 'DELETE_ELEMENTS', ids: ['sp-1'] });
    await Promise.all([repeated, persistDocument(h.state.document!, ds, new Set(['architecture/space']))]);
    expect(JSON.parse(ds.files[path]).features).toEqual([]);
  });

  it('preserves stored polygons with holes and fills only the missing rooms', async () => {
    const h = createHarness([level]);
    h.dispatch({ type: 'CREATE_ELEMENTS', elements: [...square('w-a', 0, 0), ...square('w-b', 5, 0),
      room('sp-1', 2, 2), room('sp-2', 7, 2)] });
    const reviewed = { type: 'Feature', properties: { id: 'sp-1', net_area: 1 }, geometry: { type: 'Polygon',
      coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]]] } };
    const ds = memoryDataSource({ [path]: fc([reviewed]) });
    expect(await generateMeasurementOutlines(h.state, ds, 'level')).toEqual({ generated: 1, preserved: 1, issues: [] });
    expect(JSON.parse(ds.files[path]).features[0]).toEqual(reviewed);
    const original = ds.files[path];
    ds.saveFile = vi.fn(ds.saveFile);
    expect((await generateMeasurementOutlines(h.state, ds, 'level')).preserved).toBe(2);
    expect(ds.saveFile).not.toHaveBeenCalled();
    expect(ds.files[path]).toBe(original);
  });

  it('reports the saved and derived centre lines, stored net area, and missing evidence independently', () => {
    const h = createHarness([level]);
    h.dispatch({ type: 'CREATE_ELEMENTS', elements: [...square('w-a', 0, 0), ...square('w-b', 5, 0),
      room('sp-1', 2, 2), room('sp-2', 7, 2), room('sp-3', 20, 20), room('sp-4', 25, 25)] });
    const geometry = { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]],
      [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]]] };
    const saved = { type: 'Feature', properties: { id: 'sp-1', boundary_basis: 'wall-centerline', net_area: 12 }, geometry };
    const finished = { ...saved, properties: { id: 'sp-2', boundary_basis: 'revit-room-finish', net_area: 13 } };
    const duplicate = { ...saved, properties: { ...saved.properties, id: 'sp-4' } };
    const content = fc([saved, finished, duplicate, duplicate]);
    const records = inspectRoomMeasurementEvidence(h.state, level.id, content);
    expect(records).toMatchObject([
      { elementId: 'sp-1', status: 'saved', recordedNetArea: 12, feature: saved },
      { elementId: 'sp-2', status: 'derived', recordedNetArea: 13, feature: { properties: { boundary_source: 'model-wall-graph' } } },
      { elementId: 'sp-3', status: 'unavailable', reason: expect.stringContaining('未落在闭合') },
      { elementId: 'sp-4', status: 'unavailable', reason: expect.stringContaining('轮廓重复') },
    ]);
    expect(JSON.parse(centerlineRoomMeasurementGeometry(h.state, level.id, ['sp-1', 'sp-2'], content)).features)
      .toEqual(records.flatMap(entry => entry.status === 'unavailable' ? [] : [entry.feature]));
    expect(inspectRoomMeasurementEvidence(h.state, level.id, null, ['sp-2'])[0].recordedNetArea).toBeUndefined();
  });

  it('reports missing, duplicated and nested boundaries without writing unsafe polygons', async () => {
    const h = createHarness([level]);
    h.dispatch({ type: 'CREATE_ELEMENTS', elements: [
      ...square('w-duplicate', 0, 0), ...square('w-nested', 10, 0, 8), ...square('w-inner', 12, 2),
      room('sp-1', 1, 1), room('sp-2', 3, 3), room('sp-3', 6, 6), room('sp-4', 14, 4),
    ] });
    const ds = memoryDataSource({});
    const result = await generateMeasurementOutlines(h.state, ds, 'level');
    expect(result.issues.map(issue => [issue.room?.elementId, issue.reason])).toEqual([
      ['sp-1', expect.stringContaining('多个房间')], ['sp-2', expect.stringContaining('多个房间')],
      ['sp-3', expect.stringContaining('未落在闭合')], ['sp-4', expect.stringContaining('嵌套')],
    ]);
    expect(ds.files[path]).toBeUndefined();
  });

  it('scopes short room IDs by floor and blocks stale or failed writes independently', async () => {
    const second = { ...level, id: 'lv-2', number: '2', name: 'F2', elevation: 3 };
    const h = createHarness([level, second]);
    const firstElements = [...square('w', 0, 0), room('sp-1', 1, 1)];
    const secondElements = [...square('w', 10, 0), room('sp-1', 11, 1)];
    h.dispatch({ type: 'CREATE_ELEMENTS', elements: firstElements });
    h.dispatch({ type: 'APPLY_LEVEL_EDITS', description: 'Synthetic second floor',
      patches: new Map([[second.id, new Map(secondElements.map(el => [el.id, el]))]]) });
    const secondPath = 'lv-2/space.geojson';
    const ds = memoryDataSource({ [secondPath]: 'bad GeoJSON' });
    const result = await generateMeasurementOutlines(h.state, ds, 'project');
    expect(result.generated).toBe(1);
    expect(result.issues.map(issue => issue.level)).toEqual(['lv-2']);
    expect(ds.files[secondPath]).toBe('bad GeoJSON');
    expect(JSON.parse(ds.files[path]).features[0].properties.id).toBe('sp-1');

    const fresh = memoryDataSource({});
    expect((await generateMeasurementOutlines(h.state, fresh, 'project', () => false)).generated).toBe(0);
    expect(fresh.files).toEqual({});
    expect((await generateMeasurementOutlines(h.state, fresh, 'project')).generated).toBe(2);
    expect(JSON.parse(fresh.files[secondPath]).features[0].geometry.coordinates[0]).toContainEqual([10, 0]);
  });
});

const replayDir = process.env.BIMDOWN_ROOM_AREA_REPLAY_DIR;
it.skipIf(!replayDir)('reads the real project and reports room outline coverage without modifying it', async () => {
  const root = resolve(replayDir!);
  const inProject = (file: string) => {
    const path = relative(root, file);
    return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
  };
  const ds = memoryDataSource({});
  ds.listFiles = async () => (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => relative(root, resolve(entry.parentPath, entry.name)).split(sep).join('/'));
  ds.fetchText = async path => {
    const file = resolve(root, path);
    if (!inProject(file)) throw new Error('Unexpected path outside replay project');
    try { return await readFile(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  const project = await loadProject(ds);
  const state = { ...initialState, project };
  const levels = await Promise.all(project.levels.map(async level => {
    const [csv, geometry] = await Promise.all([ds.fetchText(`${level.id}/space.csv`), ds.fetchText(`${level.id}/space.geojson`)]);
    const rooms = csv ? parseCsv(csv) : [];
    const evidence = inspectRoomMeasurementEvidence(state, level.id, geometry, rooms.map(row => row.id));
    expect(evidence).toHaveLength(rooms.length);
    return { level: level.id, name: level.name, rooms: rooms.length, saved: evidence.filter(row => row.status === 'saved').length,
      derived: evidence.filter(row => row.status === 'derived').length, recordedNetArea: evidence.filter(row => row.recordedNetArea !== undefined).length,
      pending: evidence.flatMap(row => row.status === 'unavailable' ? [{ id: row.elementId, reason: row.reason }] : []) };
  }));
  expect(levels.some(level => level.rooms > 0)).toBe(true);
  const output = process.env.BIMDOWN_ROOM_AREA_REPLAY_REPORT;
  if (output) {
    const path = resolve(output);
    if (inProject(path)) throw new Error('Report must be outside the replay project');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ levels }, null, 2));
  }
});
