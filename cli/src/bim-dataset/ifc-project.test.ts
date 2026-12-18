import { generateSyntheticIfc, syntheticRoom } from './synthetic-ifc.js';
import { auditGeometry } from './geometry-audit.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import * as W from 'web-ifc';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { importIfc } from '../ifc-import/index.js';
import { fixtureIfc } from '../ifc-import/fixture.test-util.js';
import { buildProjectCandidates } from './project.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

let api: W.IfcAPI;
beforeAll(async () => {
  api = new W.IfcAPI();
  await api.Init();
  api.SetLogLevel(W.LogLevel.LOG_LEVEL_OFF);
});

const rectangle = (x: number, y: number, w: number, h: number) =>
  [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
const outer = rectangle(20, 30, 5, 4);
const hole = rectangle(21, 31, 2, 2);

function writeFiles(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'bim-ifc-dataset-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const zip = join(root, 'project.zip');
  writeFileSync(zip, zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
  return { root, zip };
}

function multiStoreyIfcFixture(opts: {
  unit?: string;
  revision?: string;
  planarFrame?: string;
  upperElevation?: number | null;
  dropFootprintPath?: boolean;
  boundaryBasis?: string;
  duplicateCsv?: boolean;
  doorMode?: 'chain' | 'unbound';
  ambiguousHost?: boolean;
  crossBuilding?: 'different' | 'ambiguous';
} = {}) {
  const unit = opts.unit ?? 'm';
  const scale = unit === 'mm' ? 1000 : 1;
  const poly = (rings: number[][][], id: string) => ({
    type: 'Feature',
    properties: {
      id,
      frame: opts.planarFrame ?? 'ifc-import-xy',
      boundary_basis: opts.boundaryBasis ?? 'ifc-space-footprint',
      boundary_approximation: 'body-derived',
    },
    geometry: {
      type: 'Polygon',
      coordinates: rings.map(ring => ring.map(([x, y]) => [x * scale, y * scale])),
    },
  });

  const lv1RoomA = { scope: 'lv1', table: 'space', id: 'room-dup' };
  const lv1RoomB = { scope: 'lv1', table: 'space', id: 'sp-b' };
  const lv1RoomC = { scope: 'lv1', table: 'space', id: 'sp-c' };
  const lv2Room = { scope: 'lv2', table: 'space', id: 'room-dup' };

  const observations: object[] = [
    {
      object: { scope: 'global', table: 'level', id: 'lv1' },
      ifcSourceObjects: [{ expressId: 10, globalId: 'private-lv1', ifcClass: 'IfcBuildingStorey' }],
      modelFacts: {
        exportedElevationM: 0,
        ...(opts.crossBuilding === 'different' ? { buildingIfcObject: { expressId: 501, globalId: 'private-b1', ifcClass: 'IfcBuilding' } } : {}),
        ...(opts.crossBuilding === 'ambiguous' ? { buildingAmbiguous: true } : {}),
      },
    },
    {
      object: { scope: 'global', table: 'level', id: 'lv2' },
      ifcSourceObjects: [{ expressId: 11, globalId: 'private-lv2', ifcClass: 'IfcBuildingStorey' }],
      modelFacts: {
        exportedElevationM: opts.upperElevation === undefined ? 3.5 : opts.upperElevation,
        ...(opts.crossBuilding === 'different' ? { buildingIfcObject: { expressId: 502, globalId: 'private-b2', ifcClass: 'IfcBuilding' } } : {}),
      },
    },
    {
      object: { scope: 'lv1', table: 'wall', id: 'w-1' },
      ifcSourceObjects: [{ expressId: 20, globalId: 'private-w1', ifcClass: 'IfcWallStandardCase' }],
      modelFacts: {
        typeIfcObject: { expressId: 200, globalId: 'private-wt1', ifcClass: 'IfcWallType' },
        nominalThicknessM: 0.2,
      },
    },
    {
      object: { scope: 'lv2', table: 'wall', id: 'w-1' },
      ifcSourceObjects: [{ expressId: opts.ambiguousHost ? 20 : 21, globalId: 'private-w2', ifcClass: 'IfcWallStandardCase' }],
      modelFacts: { nominalThicknessM: null },
    },
    {
      object: lv1RoomA,
      ifcSourceObjects: [{ expressId: 30, globalId: 'private-r1', ifcClass: 'IfcSpace' }],
      qto: { finishHeightM: 2.8 },
      modelFacts: {
        footprintPath: opts.dropFootprintPath ? undefined : 'underlays/ifc/lv1/space.geojson',
        boundaryBasis: 'ifc-space-footprint',
        boundaryIfcExpressIds: [20, 999],
      },
    },
    {
      object: lv1RoomB,
      ifcSourceObjects: [{ expressId: 31, globalId: 'private-r2', ifcClass: 'IfcSpace' }],
      modelFacts: { footprintPath: 'underlays/ifc/lv1/space.geojson', boundaryBasis: 'ifc-space-footprint' },
    },
    {
      object: lv1RoomC,
      ifcSourceObjects: [{ expressId: 32, globalId: 'private-r3', ifcClass: 'IfcSpace' }],
      modelFacts: { footprintPath: 'underlays/ifc/lv1/space.geojson', boundaryBasis: 'ifc-space-footprint' },
    },
    {
      object: lv2Room,
      ifcSourceObjects: [{ expressId: 33, globalId: 'private-r4', ifcClass: 'IfcSpace' }],
      modelFacts: { footprintPath: 'underlays/ifc/lv2/space.geojson', boundaryBasis: 'ifc-space-footprint' },
    },
    {
      object: { scope: 'lv1', table: 'door', id: 'd-1' },
      ifcSourceObjects: [{ expressId: 40, globalId: 'private-d1', ifcClass: 'IfcDoor' }],
      qto: {
        adjacentSpaces: opts.doorMode === 'unbound'
          ? [{ status: 'not-exported', object: null }, { status: 'bound', object: { scope: 'lv9', table: 'space', id: 'missing' } }]
          : [{ status: 'bound', object: lv1RoomA }, { status: 'bound', object: lv1RoomB }],
      },
      modelFacts: {
        typeIfcObject: { expressId: 400, globalId: 'private-dt1', ifcClass: 'IfcDoorStyle' },
        hostIfcObject: { expressId: 20, globalId: 'private-w1', ifcClass: 'IfcWallStandardCase' },
        nominalWidthM: 0.9,
        nominalHeightM: 2.1,
        doorRoomRelation: { status: 'unreviewed', adjacentSpaces: [] },
      },
    },
    {
      object: { scope: 'lv1', table: 'door', id: 'd-2' },
      ifcSourceObjects: [{ expressId: 41, globalId: 'private-d2', ifcClass: 'IfcDoor' }],
      qto: {
        adjacentSpaces: opts.doorMode === 'unbound'
          ? []
          : [{ status: 'bound', object: lv1RoomB }, { status: 'bound', object: lv1RoomC }],
      },
      modelFacts: {
        hostIfcObject: { expressId: 20, globalId: 'private-w1', ifcClass: 'IfcWallStandardCase' },
        nominalWidthM: 1.0,
        nominalHeightM: null,
        doorRoomRelation: {
          status: opts.doorMode === 'unbound' ? 'no-space-boundary' : 'unreviewed',
          adjacentSpaces: [],
        },
      },
    },
    // Synthetic junction must be skipped rather than treated as native IFC object
    {
      object: { scope: 'lv1', table: 'mep_node', id: 'mn-1' },
      ifcSourceObjects: [],
      qto: { synthetic: true },
      modelFacts: { source: 'Generated network junction' },
    },
  ];

  const evidence = {
    version: 1,
    modelRevision: opts.revision ?? 'private-rev-1',
    planarFrame: opts.planarFrame ?? 'ifc-import-xy',
    ifcSource: { schema: 'IFC4', translationAppliedM: { x: 0, y: 0 } },
    measurements: [],
    applicability: [],
    observations,
  };

  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({
      format_version: '3.0',
      units: unit,
      project_name: 'private-project',
      engineering_revision: 'private-rev-1',
    }),
    'global/level.csv': 'id\nlv1\nlv2\n',
    'lv1/wall.csv': opts.duplicateCsv ? 'id\nw-1\nw-1\n' : 'id\nw-1\n',
    'lv2/wall.csv': 'id\nw-1\n',
    'lv1/space.csv': 'id\nroom-dup\nsp-b\nsp-c\n',
    'lv2/space.csv': 'id\nroom-dup\n',
    'lv1/door.csv': 'id\nd-1\nd-2\n',
    'lv1/mep_node.csv': 'id\nmn-1\n',
    'underlays/ifc/lv1/space.geojson': JSON.stringify({
      type: 'FeatureCollection',
      features: [
        poly([rectangle(20, 30, 3, 4)], 'room-dup'),
        poly([rectangle(25, 30, 2, 2)], 'sp-b'),
        poly([rectangle(28, 30, 2, 2)], 'sp-c'),
      ],
    }),
    'underlays/ifc/lv2/space.geojson': JSON.stringify({
      type: 'FeatureCollection',
      features: [poly([outer, hole], 'room-dup')],
    }),
    'engineering_evidence.json': JSON.stringify(evidence),
  };

  return writeFiles(files);
}

describe('Phase 2: IFC shared graph, spatial topology, geometry projections and perturbations', () => {
  it.each(['m', 'mm'])('maps IFC exports (dir & zip) to shared graph with holes, projections, room-chain and %s units', unit => {
    const { root, zip } = multiStoreyIfcFixture({ unit });
    const result = buildProjectCandidates(root, 'private-group');
    expect(buildProjectCandidates(zip, 'private-group')).toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/private|lv1|lv2|room-dup|sp-b|w-1|d-1/);

    expect(result.manifest).toMatchObject({
      version: 4,
      source: 'ifc-import',
      ifcSchema: 'IFC4',
      count: 10,
      skippedSynthetic: 1,
      split: 'review-only',
      geometry: { method: 'ifc-space-footprint-xy@1', spaces: 4, footprints: 4, withElevation: 4, positive: 1 },
      spatial: { doorPairs: 2, boundaryWalls: 1, unresolvedBoundaryTargets: 1 },
    });

    // Two-hop: door -> hostedBy wall -> belongsToLevel lv1 (E1)
    expect(result.candidates.filter(c => c.kind === 'two-hop').map(c => c.answer)).toEqual(['E1', 'E1']);
    // Unphased two-door room chain R1 -> R2 -> R3
    expect(result.candidates.filter(c => c.kind === 'room-chain')).toHaveLength(1);
    expect(result.candidates.filter(c => c.kind === 'room-chain')[0].question).not.toContain('阶段');
    // Filtered count (category + level distractors exist on lv1 and lv2)
    expect(result.candidates.filter(c => c.kind === 'filtered-count').length).toBeGreaterThanOrEqual(1);
    // Geometry: hole subtraction (16), lower rooms (12, 4, 4), positive overlap (8) + touching zero (0), higher-level only on positive overlap
    expect(result.candidates.filter(c => c.kind === 'footprint-area').map(c => c.answer)).toEqual([12, 4, 4, 16]);
    expect(result.candidates.filter(c => c.kind === 'projection-area').map(c => c.answer)).toEqual([8, 0]);
    expect(result.candidates.filter(c => c.kind === 'higher-level').map(c => c.answer)).toEqual(['E8']);
    // Explicit 0 elevation preserved, missing nominalThicknessM / nominalHeightM counted as absent (never 0)
    expect(result.manifest.statuses).toEqual({ present: 7, absent: 5 });
    expect(result.candidates.filter(c => c.kind === 'conversion').map(c => c.answer))
      .toContain(0);
    expect(result.candidates.filter(c => c.kind === 'conversion').map(c => c.answer))
      .toContain(900);
  });

  it('handles single-field evidence perturbations without silent passes', () => {
    // Stale revision & unsupported planarFrame reject
    expect(() => buildProjectCandidates(multiStoreyIfcFixture({ revision: 'stale' }).root, 'g')).toThrow('版本');
    expect(() => buildProjectCandidates(multiStoreyIfcFixture({ planarFrame: 'other' }).root, 'g')).toThrow('坐标系');
    expect(() => buildProjectCandidates(multiStoreyIfcFixture({ duplicateCsv: true }).root, 'g')).toThrow('重复');

    // Missing upper elevation -> missing-level-datum, no fabricated projection
    const missingElev = buildProjectCandidates(multiStoreyIfcFixture({ upperElevation: null }).root, 'g');
    expect(missingElev.manifest.geometry.diagnostics['missing-level-datum']).toBe(1);
    expect(missingElev.candidates.some(c => c.kind === 'projection-area')).toBe(false);
    expect(missingElev.candidates.some(c => c.kind === 'higher-level')).toBe(false);

    // Equal elevations -> indistinguishable-elevations for both overlapping/touching pairs, no fabricated higher-level
    const equalElev = buildProjectCandidates(multiStoreyIfcFixture({ upperElevation: 0 }).root, 'g');
    expect(equalElev.manifest.geometry.diagnostics['indistinguishable-elevations']).toBe(2);
    expect(equalElev.candidates.some(c => c.kind === 'higher-level')).toBe(false);

    // Missing footprintPath -> missing-footprint-reference
    const missingPath = buildProjectCandidates(multiStoreyIfcFixture({ dropFootprintPath: true }).root, 'g');
    expect(missingPath.manifest.geometry.diagnostics['missing-footprint-reference']).toBe(1);

    // Incompatible boundary basis (Revit basis in IFC package) -> incompatible-boundary
    const wrongBasis = buildProjectCandidates(multiStoreyIfcFixture({ boundaryBasis: 'revit-room-finish' }).root, 'g');
    expect(wrongBasis.manifest.geometry.diagnostics['incompatible-boundary']).toBe(4);
    expect(wrongBasis.candidates.some(c => c.kind === 'footprint-area')).toBe(false);

    // Unbound door room sides -> explicit missing-room statuses, zero adjacency
    const unbound = buildProjectCandidates(multiStoreyIfcFixture({ doorMode: 'unbound' }).root, 'g');
    expect(unbound.manifest.spatial.doorPairs).toBe(0);
    expect(unbound.candidates.filter(c => c.kind === 'missing-room').map(c => c.answer))
      .toEqual(['not-exported', 'outside-context', 'no-space-boundary']);

    // Ambiguous expressId -> hostedBy is not guessed
    const ambig = buildProjectCandidates(multiStoreyIfcFixture({ ambiguousHost: true }).root, 'g');
    expect(ambig.candidates.filter(c => c.kind === 'two-hop')).toHaveLength(0);

    // Cross-building & ambiguous-building -> projections blocked with diagnostics
    const diffBld = buildProjectCandidates(multiStoreyIfcFixture({ crossBuilding: 'different' }).root, 'g');
    expect(diffBld.manifest.geometry.diagnostics['different-buildings']).toBe(2);
    expect(diffBld.candidates.some(c => c.kind === 'projection-area' || c.kind === 'higher-level')).toBe(false);

    const ambigBld = buildProjectCandidates(multiStoreyIfcFixture({ crossBuilding: 'ambiguous' }).root, 'g');
    expect(ambigBld.manifest.geometry.diagnostics['ambiguous-building']).toBe(2);
    expect(ambigBld.candidates.some(c => c.kind === 'projection-area')).toBe(false);
  });

  it('runs end-to-end from web-ifc importIfc through buildProjectCandidates and independent geometry replay', () => {
    const base = fixtureIfc({
      walls: [
        { from: [0, 0], to: [6000, 0], thickness: 200 },
        { from: [6000, 0], to: [6000, 4000], thickness: 200 },
        { from: [6000, 4000], to: [0, 4000], thickness: 200 },
        { from: [0, 4000], to: [0, 0], thickness: 200 },
      ],
      doors: [{ wall: 0, at: 2500, width: 900, height: 2100 }],
      slab: { x0: -100, y0: -100, x1: 6100, y1: 4100, thickness: 200 },
      spaces: [{ name: 'PrivateOffice', number: '101', x0: 100, y0: 100, x1: 5900, y1: 3900 }],
    });
    const wall = base.match(/(#\d+)=IFCWALLSTANDARDCASE\(/)?.[1];
    const space = base.match(/(#\d+)=IFCSPACE\(/)?.[1];
    const door = base.match(/(#\d+)=IFCDOOR\(/)?.[1];
    const extra = [
      `#950=IFCRELSPACEBOUNDARY('3F50$QAN91ABHjCwQMHa91',$,$,$,${space},${wall},$,.PHYSICAL.,.INTERNAL.);`,
      `#951=IFCRELSPACEBOUNDARY('3F50$QAN91ABHjCwQMHa92',$,$,$,${space},${door},$,.PHYSICAL.,.INTERNAL.);`,
    ].join('\n');
    const ifcText = base.replace('ENDSEC;\nEND-ISO', `${extra}\nENDSEC;\nEND-ISO`);
    const { files } = importIfc(api, new TextEncoder().encode(ifcText), { fileName: 'private-model.ifc' });
    const { root } = writeFiles(files);

    const result = buildProjectCandidates(root, 'private-group');
    expect(result.manifest.source).toBe('ifc-import');
    expect(result.manifest.geometry.method).toBe('ifc-space-footprint-xy@1');
    expect(result.manifest.spatial.boundaryWalls).toBe(1);
    expect(result.candidates.filter(c => c.kind === 'two-hop')).toHaveLength(1);
    expect(result.candidates.filter(c => c.kind === 'boundary-count').map(c => c.answer)).toEqual([1]);
    expect(result.candidates.filter(c => c.kind === 'footprint-area')).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/PrivateOffice|private-model|private-group/);

    // Write output directory and verify independent arithmetic replay script passes
    const outDir = mkdtempSync(join(tmpdir(), 'bim-ifc-replay-'));
    roots.push(outDir);
    writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(result.manifest, null, 2));
    writeFileSync(join(outDir, 'candidates.jsonl'), result.candidates.map(r => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(outDir, 'geometry.jsonl'), result.geometry.map(r => JSON.stringify(r)).join('\n'));
    expect(auditGeometry([outDir]).reviews[0]).toMatchObject({ footprints: 1, unbound: 0 });
    const replayScript = resolve(process.cwd(), '../scripts/check-dataset-geometry.mjs');
    const output = execFileSync(process.execPath, [replayScript, outDir], { encoding: 'utf8' });
    expect(output).toContain("'footprint-area': 1");
  });
});

it('generates single-group IFC reviews checked against rectangle dimensions and nominal door widths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'synthetic-ifc-'));
  roots.push(root);
  const dir = join(root, 'batch');
  expect(() => syntheticRoom(-1)).toThrow();
  await expect(generateSyntheticIfc(dir, 513)).rejects.toThrow();
  const result = await generateSyntheticIfc(dir, 2);
  expect(result.models[0]).toMatchObject({ nominalDoorWidthMm: 800, footprintM2: 12.2816 });
  expect(result.models[1]).toMatchObject({ nominalDoorWidthMm: 850 });
  const report = auditGeometry(result.models.map(m => join(dir, m.id, 'review')));
  expect(new Set(report.reviews.map(r => r.projectGroup)).size).toBe(1);
  expect(report.reviews.every(r => r.footprints === 1)).toBe(true);
  await expect(generateSyntheticIfc(dir, 1)).rejects.toThrow();
});

it('round-trips chain, branching and cyclic door networks with two occupied storeys', async () => {
  const root = mkdtempSync(join(tmpdir(), 'synthetic-layout-'));
  roots.push(root);
  const dir = join(root, 'models');
  const { models } = await generateSyntheticIfc(dir, 9, true);
  for (const model of models) {
    if (!('neighbors' in model)) throw Error('Expected layout reference');
    const lower = model.neighbors.slice(0, -2);
    expect(model.neighbors.slice(-2)).toEqual([[lower.length+1], [lower.length]]);
    const degrees = lower.map(list => list.length);
    if (model.mode === 'loop') expect(degrees.every(n => n === 2)).toBe(true);
    if (model.mode === 'branch') expect(Math.max(...degrees)).toBe(3);
    if (model.mode === 'chain') expect(degrees.filter(n => n === 1)).toHaveLength(2);
    expect(model.projectionsM2.length).toBeGreaterThanOrEqual(lower.length);
    const report = auditGeometry([join(dir, model.id, 'review')]);
    expect(report.reviews[0]).toMatchObject({ levels: 2, unbound: 0, footprints: lower.length + 2 });
  }
});
