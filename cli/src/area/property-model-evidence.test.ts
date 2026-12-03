import { describe, expect, it } from 'vitest';
import { inspectPropertyModelEvidence } from './property-model-evidence.js';
import { executeShanghaiPropertyArea } from './shanghai-property.js';

const rect = (x0: number, y0: number, x1: number, y1: number) =>
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const polygon = (id: string, ...coordinates: number[][][]) =>
  ({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates } });
const collection = (...features: ReturnType<typeof polygon>[]) => JSON.stringify({ type: 'FeatureCollection', features });
const metadata = (units = 'm') => JSON.stringify({ format_version: '2', units, engineering_revision: 'rev-a' });
const lines = (...polylines: number[][][]) => JSON.stringify({ type: 'FeatureCollection',
  features: polylines.map((coordinates, index) =>
    ({ type: 'Feature', properties: { id: `w-${index + 1}` }, geometry: { type: 'LineString', coordinates } })) });

describe('property model evidence', () => {
  it('validates scoped column faces without substituting a footprint for an unavailable direction', async () => {
    const files: Record<string, string> = {
      'project_metadata.json': JSON.stringify({ format_version: 2, units: 'm', engineering_revision: 'rev-a' }),
      'global/level.csv': 'id,elevation\nlv-1,0',
      'lv-1/column.csv': 'id\nc-1\nc-2',
      'lv-1/structure_column.csv': 'id\nc-1\nc-2',
      'global/column.csv': 'id\nc-1',
    };
    const face = (z: number, normalZ: number) => ({
      kind: 'horizontal', normal: [0, 0, normalZ], minBoundaryZM: z, maxBoundaryZM: z, horizontalElevationM: z,
      loopsM: [[[0, 0, z], [1, 0, z], [1, 1, z], [0, 0, z]], [[0.3, 0.2, z], [0.5, 0.2, z], [0.5, 0.4, z], [0.3, 0.2, z]]],
    });
    const observation = (scope: string, table: string, z: number, id = 'c-1') => ({
      object: { scope, table, id }, revitUniqueId: `${scope}/${table}/${id}`,
      modelFacts: { horizontalFaces: { status: 'unreviewed', frame: 'revit-host-internal-xyz', unit: 'm',
        source: 'Revit element geometry',
        upward: { status: 'available', faces: [face(z, 1), face(z + 0.5, 1)], diagnostics: [] },
        downward: { status: 'unavailable', faces: [], diagnostics: ['No downward horizontal face.'] },
      } },
    });
    const wrongDirection = observation('lv-1', 'column', 6, 'c-2');
    wrongDirection.modelFacts.horizontalFaces.upward.faces[0].normal[2] = -1;
    const unique = observation('lv-1', 'structure_column', 5);
    const duplicate = observation('lv-1', 'structure_column', 5, 'c-2');
    const observations = [observation('lv-1', 'column', 3), unique, duplicate, duplicate, wrongDirection,
      observation('global', 'column', -1)];
    const inspect = (modelRevision: string) => {
      files['engineering_evidence.json'] = JSON.stringify({ version: 1, modelRevision, observations });
      return inspectPropertyModelEvidence(path => files[path]);
    };
    const current = await inspect('rev-a');
    expect(current.levels[0].columnFaces).toMatchObject([
      { level: 'lv-1', table: 'column', id: 'c-1', observation: {
        upward: { faces: [{ horizontalElevationM: 3, boundaryLoopCount: 2 }, { horizontalElevationM: 3.5 }] },
        downward: { status: 'unavailable', faces: [] },
      } },
      { level: 'lv-1', table: 'structure_column', id: 'c-1', observation: {
        upward: { faces: [{ horizontalElevationM: 5 }, { horizontalElevationM: 5.5 }] },
      } },
    ]);
    expect(current.globalColumnFaces).toMatchObject([{ level: 'global', table: 'column', id: 'c-1' }]);
    expect(current.levels[0].diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'invalid-column-faces', id: 'lv-1/column/c-2' }),
      expect.objectContaining({ code: 'duplicate-column-face-observation', id: 'lv-1/structure_column/c-2' }),
    ]));
    expect(current.levels[0].netProjectionM2).toBeNull();
    const stale = await inspect('older');
    expect(stale.levels[0].columnFaces).toEqual([]);
    expect(stale.globalColumnFaces).toEqual([]);
    expect(stale.levels[0].diagnostics).toContainEqual({ code: 'missing-column-faces', path: 'lv-1/column.csv' });
  });

  it('binds wall sides by revision, scope and table and keeps global walls separate', async () => {
    const files: Record<string, string> = {
      'project_metadata.json': JSON.stringify({ format_version: 2, units: 'm', engineering_revision: 'rev-a' }),
      'global/level.csv': 'id,elevation\nlv-1,0\nlv-2,3',
      'lv-1/wall.csv': 'id\nw-1\nw-missing',
      'lv-1/structure_wall.csv': 'id\nw-1',
      'lv-1/curtain_wall.csv': 'id\nw-1',
      'lv-2/wall.csv': 'id\nw-1',
      'global/wall.csv': 'id\nw-1',
    };
    const observation = (scope: string, table: string, z: number) => ({
      object: { scope, table, id: 'w-1' }, revitUniqueId: `${scope}/${table}`,
      modelFacts: { wallKind: 'Basic', wallSides: { frame: 'revit-host-internal-xyz', unit: 'm',
        status: 'unreviewed', source: 'Revit HostObjectUtils.GetSideFaces',
        exterior: { status: 'available', diagnostics: [], faces: [{ kind: 'vertical',
          loopsM: [[[0, 0, z], [1, 0, z], [1, 0, z + 2], [0, 0, z + 2], [0, 0, z]]],
          minBoundaryZM: z, maxBoundaryZM: z + 2, horizontalElevationM: null }] },
        interior: { status: 'unavailable', diagnostics: ['Revit returned no face references.'], faces: [] },
      } },
    });
    const invalid = observation('lv-1', 'curtain_wall', 0);
    invalid.modelFacts.wallSides.unit = 'ft';
    const duplicate = observation('lv-2', 'wall', 3);
    const observations = [observation('lv-1', 'wall', 0), observation('lv-1', 'structure_wall', 1),
      invalid, duplicate, duplicate, observation('global', 'wall', -2)];
    const inspect = (modelRevision: string) => {
      files['engineering_evidence.json'] = JSON.stringify({ version: 1, modelRevision, observations });
      return inspectPropertyModelEvidence(path => files[path]);
    };
    const current = await inspect('rev-a');
    expect(current.levels[0].wallSides).toMatchObject([
      { level: 'lv-1', table: 'wall', observation: { exterior: { faces: [{ kind: 'vertical', minBoundaryZM: 0 }] },
        interior: { status: 'unavailable', faces: [] } } },
      { level: 'lv-1', table: 'structure_wall', observation: { exterior: { faces: [{ minBoundaryZM: 1 }] } } },
    ]);
    expect(current.levels[0].diagnostics).toEqual(expect.arrayContaining([
      { code: 'missing-wall-sides', path: 'lv-1/wall.csv' },
      { code: 'invalid-wall-sides', path: 'engineering_evidence.json', id: 'lv-1/curtain_wall/w-1' },
    ]));
    expect(current.levels[1].wallSides).toEqual([]);
    expect(current.levels[1].diagnostics).toContainEqual(expect.objectContaining({ code: 'duplicate-wall-side-observation' }));
    expect(current.globalWallSides).toMatchObject([{ level: 'global',
      observation: { revitUniqueId: 'global/wall', exterior: { faces: [{ minBoundaryZM: -2 }] } } }]);
    expect(current.levels.every(level => level.netProjectionM2 === null)).toBe(true);
    const stale = await inspect('older');
    expect(stale.diagnostics).toContainEqual(expect.objectContaining({ code: 'engineering-revision-mismatch' }));
    expect(stale.globalWallSides).toEqual([]);
    expect(stale.levels.every(level => !level.wallSides.length)).toBe(true);
  });

  it('binds only current and unique railing paths to their own floor, without adopting area', async () => {
    const files: Record<string, string> = { 'project_metadata.json': metadata(),
      'global/level.csv': 'id,elevation\nlv-1,0\nlv-2,3\nlv-3,6\nlv-4,9', 'global/railing.csv': 'id\nrl-global' };
    for (const scope of ['lv-1', 'lv-2', 'lv-3', 'lv-4']) files[`${scope}/railing.csv`] = 'id\nrl-1';
    const observed = (scope: string, unit = 'm') => ({
      object: { scope, table: 'railing', id: 'rl-1' }, revitUniqueId: `source-${scope}`, modelFacts: {
        hostRevitUniqueId: 'source-host', hostClass: 'Floor', railingPath: { status: 'unreviewed', availability: 'available',
          frame: 'revit-host-internal-xyz', unit, source: 'Revit Railing.GetPath', diagnostics: [], segments: [
            { sampling: 'linear', pointsM: [[0, 0, 0], [1, 0, 0]] },
            { sampling: 'tessellated', pointsM: [[1, 0, 0], [2, 0.5, 0], [3, 1, 0]] },
          ] } },
    });
    const observations = [observed('lv-1'), observed('lv-2'), observed('lv-2'), observed('lv-3', 'mm')];
    const inspect = async (modelRevision: string) => {
      files['engineering_evidence.json'] = JSON.stringify({ version: 1, modelRevision, observations });
      return inspectPropertyModelEvidence(path => files[path]);
    };
    const current = await inspect('rev-a');
    expect(current.levels[0].railings[0].observation).toMatchObject({ availability: 'available', segmentCount: 2,
      tessellatedSegments: 1, hostClass: 'Floor', revitUniqueId: 'source-lv-1' });
    expect(current.levels.slice(1).every(level => level.railings[0].observation === null)).toBe(true);
    expect(current.levels.slice(1).map(level => level.diagnostics.map(issue => issue.code))).toEqual([
      expect.arrayContaining(['duplicate-railing-observation']), expect.arrayContaining(['invalid-railing-observation']),
      expect.arrayContaining(['missing-railing-observation']),
    ]);
    expect(current.diagnostics).toContainEqual(expect.objectContaining({ code: 'unscoped-railing' }));
    expect(current.levels.every(level => level.netProjectionM2 === null)).toBe(true);
    expect((await inspect('older')).levels[0].railings[0].observation).toBeNull();
  });

  it('derives centre-line room candidates for Web while retaining the original saved polygon for CLI', async () => {
    const finish = { ...polygon('sp-1', rect(0.1, 0.1, 3.9, 3.9)),
      properties: { id: 'sp-1', boundary_basis: 'revit-room-finish' } };
    const files: Record<string, string> = {
      'project_metadata.json': metadata(),
      'global/level.csv': 'id,elevation\nlv-1,0',
      'lv-1/space.csv': 'id,x,y\nsp-1,2,2',
      'lv-1/space.geojson': collection(finish),
      'lv-1/wall.geojson': lines(rect(0, 0, 4, 4)),
    };
    const read = (path: string) => files[path];
    const cli = await inspectPropertyModelEvidence(read);
    expect(cli.levels[0].rooms.items[0]).toMatchObject({ basis: 'revit-room-finish', status: 'stored' });
    expect(cli.levels[0].rooms.items[0].areaM2).toBeCloseTo(14.44);
    const web = await inspectPropertyModelEvidence(read, { centerlineRooms: true });
    expect(web.levels[0].rooms.items[0]).toMatchObject({ basis: 'wall-centerline', areaM2: 16, status: 'derived' });
  });

  it('binds valid Revit surface observations by revision, scope and table without reusing another slab’s height', async () => {
    const side = (z: number) => ({ status: 'available', diagnostics: [], faces: [{
      kind: 'horizontal', loopsM: [rect(0, 0, 4, 4).map(point => [...point, z])],
      horizontalElevationM: z, minBoundaryZM: z, maxBoundaryZM: z,
    }] });
    const observed = (scope: string, z: number) => ({
      object: { scope, table: 'structure_slab', id: 'ss-1' }, revitUniqueId: `revit-${scope}`,
      modelFacts: { physicalSurfaces: { status: 'unreviewed', frame: 'revit-host-internal-xyz', unit: 'm',
        source: 'Revit host faces', top: side(z), bottom: side(z - 0.05) } },
    });
    const files: Record<string, string> = {
      'project_metadata.json': metadata(),
      'global/level.csv': 'id,elevation\nlv-1,0\nlv-2,3\nlv-3,6',
    };
    for (const level of ['lv-1', 'lv-2', 'lv-3']) {
      files[`${level}/structure_slab.csv`] = 'id\nss-1';
      files[`${level}/structure_slab.geojson`] = collection(polygon('ss-1', rect(0, 0, 4, 4)));
    }
    const bad = observed('lv-3', 6);
    bad.modelFacts.physicalSurfaces.top.faces[0].horizontalElevationM = 5;
    const entries = [observed('lv-1', 0), observed('lv-2', 3), observed('lv-2', 3), bad];
    const writeEvidence = (modelRevision: string) => {
      files['engineering_evidence.json'] = JSON.stringify({ version: 1, modelRevision, observations: entries });
    };
    writeEvidence('rev-a');
    const read = (path: string) => files[path];
    const result = await inspectPropertyModelEvidence(read);
    expect(result.levels[0].surfaces[0].physicalSurfaces).toMatchObject({
      revitUniqueId: 'revit-lv-1', status: 'unreviewed', top: { faces: [{ horizontalElevationM: 0 }] },
    });
    expect(result.levels.slice(1).map(level => level.surfaces[0].physicalSurfaces)).toEqual([null, null]);
    expect(result.levels[1].diagnostics).toContainEqual(expect.objectContaining({ code: 'duplicate-surface-observation' }));
    expect(result.levels[2].diagnostics).toContainEqual(expect.objectContaining({ code: 'invalid-physical-surfaces' }));
    writeEvidence('older');
    expect((await inspectPropertyModelEvidence(read)).levels[0].surfaces[0].physicalSurfaces).toBeNull();
  });

  it('measures slab unions and deducts only the same-scope hosted opening, preserving existing holes', async () => {
    const files: Record<string, string> = {
      'project_metadata.json': metadata('mm'),
      'global/level.csv': '\ufeffid,name,elevation\r\nlv-1,"一层,图纸名",0\r\nlv-2,屋顶,3000\r\n',
      'lv-1/structure_slab.csv': 'id,function\nss-1,floor\nss-2,floor',
      'lv-1/structure_slab.geojson': collection(polygon('ss-1', rect(0, 0, 8000, 6000), rect(0.5 * 1000, 1000, 1500, 2000)),
        polygon('ss-2', rect(6000, 0, 10000, 6000))),
      'lv-1/opening.csv': 'id,host_id,top_level_id\na,ss-1,\nb,ss-1,\nc,ss-1,\nshaft,,lv-2',
      'lv-1/opening.geojson': collection(polygon('a', rect(500, 1000, 1500, 2000)),
        polygon('b', rect(2000, 1000, 4000, 3000)), polygon('c', rect(3000, 1000, 5000, 3000)),
        polygon('shaft', rect(1000, 3000, 2000, 4000))),
      'lv-2/structure_slab.csv': 'id,function\nss-1,roof',
      'lv-2/structure_slab.geojson': collection(polygon('ss-1', rect(0, 0, 8000, 6000))),
    };
    const read = (path: string) => files[path];
    const report = await inspectPropertyModelEvidence(read);
    expect(report).toMatchObject({ status: 'candidate-only', modelRevision: 'rev-a', inputUnits: 'mm' });
    expect(report.levels[0]).toMatchObject({ name: '一层,图纸名', projectedAreaM2: 59, netProjectionM2: 53 });
    expect(report.levels[0].openings.map(item => item.status))
      .toEqual(['already-in-host-hole', 'hosted-cut', 'hosted-cut', 'cross-level-shaft']);
    expect(report.levels[0].openings[1].host).toEqual({ level: 'lv-1', table: 'structure_slab', id: 'ss-1' });
    expect(report.levels[1]).toMatchObject({ elevationM: 3, roleHint: 'roof-datum-by-name', netProjectionM2: 48 });
    expect(await executeShanghaiPropertyArea(read, JSON.stringify(report))).toMatchObject({ status: 'input-incomplete' });
  });

  it('keeps same-elevation levels distinct and does not cut for ambiguous or missing hosts', async () => {
    const files: Record<string, string> = {
      'project_metadata.json': metadata(),
      'engineering_evidence.json': JSON.stringify({ version: 1, modelRevision: 'old' }),
      'global/level.csv': 'id,name,elevation\nlv-1,一层,0\nlv-2,结构标高,0',
      'lv-1/slab.csv': 'id\np',
      'lv-1/slab.geojson': collection(polygon('p', rect(0, 0, 12, 4))),
      'lv-1/structure_slab.csv': 'id\np',
      'lv-1/structure_slab.geojson': collection(polygon('p', rect(0, 0, 6, 4))),
      'lv-1/opening.csv': 'id,host_id\na,p\nb,ghost',
      'lv-1/opening.geojson': collection(polygon('a', rect(1, 1, 2, 2)), polygon('b', rect(1, 1, 2, 2))),
      'lv-2/space.csv': 'id\nsp-1',
      'lv-2/space.geojson': collection(polygon('sp-1', rect(0, 0, 4, 4))),
    };
    const report = await inspectPropertyModelEvidence(path => files[path]);
    expect(report.diagnostics).toEqual([{ code: 'engineering-revision-mismatch', path: 'engineering_evidence.json' }]);
    expect(report.levels[0]).toMatchObject({ sameElevationLevelIds: ['lv-2'], projectedAreaM2: 48, netProjectionM2: 48 });
    expect(report.levels[0].openings.map(item => item.status)).toEqual(['unresolved-host', 'unresolved-host']);
    expect(report.levels[1]).toMatchObject({ sameElevationLevelIds: ['lv-1'], projectedAreaM2: null, netProjectionM2: null,
      rooms: { rowCount: 1, outlineIds: ['sp-1'] } });
  });

  it('does not substitute zero for invalid or duplicated polygons', async () => {
    const files: Record<string, string> = {
      'project_metadata.json': metadata(),
      'global/level.csv': 'id,elevation\nlv-1,',
      'lv-1/structure_slab.csv': 'id\nss-1\ninvalid\nmissing',
      'lv-1/structure_slab.geojson': collection(polygon('ss-1', rect(0, 0, 5, 5)),
        polygon('ss-1', rect(0, 0, 6, 6)), polygon('invalid', [[0, 0], [5, 4], [0, 4], [5, 0], [0, 0]])),
    };
    const report = await inspectPropertyModelEvidence(path => files[path]);
    expect(report.levels[0]).toMatchObject({ elevationM: null, projectedAreaM2: null, netProjectionM2: null });
    expect(report.levels[0].diagnostics.map(item => item.code)).toEqual(expect.arrayContaining([
      'invalid-elevation', 'duplicate-id', 'invalid-surface-polygon', 'missing-surface-polygon', 'no-surface-polygons',
    ]));
  });

  it('uses saved room points and wall geometry without writing outlines or treating them as title evidence', async () => {
    const files: Record<string, string> = {
      'project_metadata.json': metadata('mm'),
      'global/level.csv': 'id,elevation\nlv-1,0\nlv-2,3000',
      'lv-1/space.csv': 'id,name,x,y\nsp-1,一层起居室,1000,2000\nsp-2,甲,6000,2000\nsp-3,乙,7000,2000\nsp-4,室外,12000,2000',
      'lv-1/wall.geojson': lines(rect(0, 0, 10000, 4000), [[0, 3000], [1500, 3000]]),
      'global/structure_wall.csv': 'id,base_level_id,top_level_id\nw-1,lv-1,lv-2',
      'global/structure_wall.geojson': lines([[5000, 0], [5000, 4000]]),
      'lv-2/space.csv': 'id,x,y\nsp-1,1000,1000',
      'lv-2/wall.geojson': lines(rect(0, 0, 4000, 3000), rect(2000, 1000, 3000, 2000)),
    };
    const read = (path: string) => files[path];
    const report = await inspectPropertyModelEvidence(read);
    expect(report.levels[0].rooms).toMatchObject({ rowCount: 4, outlineIds: [], derivedOutlineIds: ['sp-1'],
      sourceFiles: ['lv-1/wall.geojson', 'global/structure_wall.geojson'], needsReviewCount: 3 });
    expect(report.levels[0].rooms.items).toMatchObject([
      { id: 'sp-1', status: 'derived', basis: 'wall-centerline', areaM2: 20, seedM: [1, 2] },
      { id: 'sp-2', status: 'needs-review', areaM2: null, issue: 'shared-room-face' },
      { id: 'sp-3', status: 'needs-review', areaM2: null, issue: 'shared-room-face' },
      { id: 'sp-4', status: 'needs-review', areaM2: null, issue: 'unbounded-room' },
    ]);
    expect(report.levels[1].rooms).toMatchObject({ sourceFiles: ['lv-2/wall.geojson'],
      items: [{ id: 'sp-1', areaM2: null, issue: 'nested-room-face' }] });
    expect(files['lv-1/space.geojson']).toBeUndefined();
    expect(await executeShanghaiPropertyArea(read, JSON.stringify(report))).toMatchObject({ status: 'input-incomplete' });
  });

  it('preserves source semantics and reports orphan, overlapping or displaced saved outlines', async () => {
    const original = polygon('a', rect(0, 0, 5, 5));
    const files: Record<string, string> = {
      'project_metadata.json': metadata(),
      'global/level.csv': 'id,elevation\nlv-1,0',
      'lv-1/space.csv': 'id,x,y\na,1,1\nb,9,1\nc,0,0\nd,25,25',
      'lv-1/space.geojson': collection(original, polygon('b', rect(4, 0, 10, 5)), polygon('c', rect(11, 0, 12, 2)),
        polygon('orphan', rect(4, 4, 6, 6)), { ...polygon('d', rect(20, 20, 31, 30)),
          properties: { id: 'd', ...{ boundary_basis: 'revit-room-finish' } } }),
    };
    const report = await inspectPropertyModelEvidence(path => files[path]);
    expect(report.levels[0].rooms).toMatchObject({ outlineIds: ['d'], orphanOutlineIds: ['orphan'], needsReviewCount: 3,
      items: [
        { id: 'a', areaM2: null, issue: 'overlapping-room-outlines' },
        { id: 'b', areaM2: null, issue: 'overlapping-room-outlines' },
        { id: 'c', areaM2: null, issue: 'seed-outside-saved-outline' },
        { id: 'd', basis: 'revit-room-finish', areaM2: 110 },
      ] });
  });
});
