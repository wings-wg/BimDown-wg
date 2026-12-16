import { describe, expect, it } from 'vitest';
import { geometryEvidence } from './geometry.js';
import { spatialEvidence, type SourceNode } from './spatial.js';

const rectangle = (x: number, y: number, w: number, h: number) =>
  [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
const outer = rectangle(20, 30, 5, 4);
const hole = rectangle(21, 31, 2, 2);

function fixture(unit = 'm') {
  const sources = new Map<string, SourceNode>();
  const observations = [];
  for (const [scope, alias, z] of [['lv1', 'L1', 8], ['lv2', 'L2', 0]] as const) {
    const level = { scope: 'global', table: 'level', id: scope };
    const room = { scope, table: 'space', id: 'same' };
    sources.set(scope, { alias, ref: level });
    sources.set('room-' + scope, { alias: 'R' + alias, ref: room, level: alias });
    observations.push({ object: level, revitUniqueId: scope, modelFacts: { projectElevationM: z } },
      { object: room, revitUniqueId: 'room-' + scope, modelFacts: { footprintPath: scope + '/space.geojson' } });
  }
  const data = { version: 1, modelRevision: 'r', observations, planarFrame: 'revit-host-internal-xy' };
  const { geometryInputs } = spatialEvidence(JSON.stringify(data), 'r', sources);
  const feature = (rings: number[][][]) => ({ type: 'Feature', properties: {
    id: 'same', boundary_approximation: 'linear', frame: data.planarFrame, boundary_basis: 'revit-room-finish',
  }, geometry: { type: 'Polygon', coordinates: rings.map(r => r.map(p => p.map(v => unit === 'mm' ? v * 1000 : v))) } });
  const upper = feature([outer, hole]), lower = feature([rectangle(20, 30, 3, 4)]);
  const files = new Map([['lv1/space.geojson', [upper]], ['lv2/space.geojson', [lower]]]);
  const read = (path: string) => files.has(path) ?
    JSON.stringify({ type: 'FeatureCollection', features: files.get(path) }) : undefined;
  return { upper, lower, files, geometryInputs, sources, run: () => geometryEvidence(read, unit, sources, geometryInputs) };
}

describe('unreviewed Revit finish projections', () => {
  it.each(['m', 'mm'])('uses common XY and project elevations, subtracts holes and handles scoped IDs in %s', unit => {
    const result = fixture(unit).run();
    expect(result.summary).toMatchObject({ spaces: 2, footprints: 2, withElevation: 2, positive: 1 });
    expect(result.candidates.map(c => c.answer)).toEqual([16, 12, 8, 'RL1']);
    expect(result.records.at(-1)).toEqual({ kind: 'projection', lower: 'RL2', upper: 'RL1',
      areaM2: 8, elevationDifferenceM: 8 });
    expect(JSON.stringify(result)).not.toMatch(/lv1|room-lv|same/);
  });

  it.each([hole, rectangle(25, 31, 1, 1)].map(ring => ({ ring })))('only records measured zero for a hole or touch', ({ ring }) => {
    const f = fixture();
    f.lower.geometry.coordinates = [ring];
    expect(f.run().summary).toMatchObject({ zero: 1, positive: 0 });
    expect(f.run().candidates.map(c => c.kind)).not.toContain('higher-level');
  });

  it('diagnoses missing, mismatched or equal elevation without inventing a vertical order', () => {
    const f = fixture();
    f.geometryInputs.elevations.set('L1', 0);
    expect(f.run().summary.diagnostics).toEqual({ 'indistinguishable-elevations': 1 });
    f.geometryInputs.elevations.delete('L1');
    f.sources.get('room-lv2')!.level = 'L1';
    expect(f.run().summary).toMatchObject({ withElevation: 0, diagnostics: { 'missing-level-datum': 2 } });
    expect(f.run().candidates.map(c => c.answer)).toEqual([16, 12]);
  });

  it('excludes missing, malformed or incompatible outlines and diagnoses unsupported units', () => {
    const f = fixture();
    f.files.delete('lv2/space.geojson');
    f.upper.geometry.coordinates[0].pop();
    expect(f.run().summary.diagnostics).toEqual({ 'invalid-polygon': 1, 'missing-feature': 1 });
    f.upper.properties.frame = 'other';
    expect(f.run().summary.diagnostics['incompatible-boundary']).toBe(1);
    expect(f.run().candidates).toEqual([]);
    expect(fixture('ft').run().summary.diagnostics['unsupported-unit-or-frame']).toBe(2);
  });

  it('rejects duplicate features or ambiguous elevation evidence', () => {
    const f = fixture();
    f.files.get('lv1/space.geojson')!.push(f.upper);
    expect(f.run).toThrow('重复');
    const obs = { object: f.sources.get('lv1')!.ref, revitUniqueId: 'lv1', modelFacts: { projectElevationM: 8 } };
    expect(() => spatialEvidence(JSON.stringify({ version: 1, modelRevision: 'r', observations: [obs, obs] }),
      'r', f.sources)).toThrow('重复');
  });

  it('blocks cross-building, ambiguous-building and cross-phase projections with explicit diagnostics', () => {
    const f1 = fixture();
    f1.geometryInputs.buildings.set('L1', 'B1');
    f1.geometryInputs.buildings.set('L2', 'B2');
    const r1 = f1.run();
    expect(r1.summary.diagnostics['different-buildings']).toBe(1);
    expect(r1.candidates.some(c => c.kind === 'projection-area' || c.kind === 'higher-level')).toBe(false);

    const f2 = fixture();
    f2.geometryInputs.buildings.set('L1', 'ambiguous');
    const r2 = f2.run();
    expect(r2.summary.diagnostics['ambiguous-building']).toBe(1);
    expect(r2.candidates.some(c => c.kind === 'projection-area')).toBe(false);

    const f3 = fixture();
    f3.geometryInputs.phases.set('RL1', 'P1');
    f3.geometryInputs.phases.set('RL2', 'P2');
    const r3 = f3.run();
    expect(r3.summary.diagnostics['different-phases']).toBe(1);
    expect(r3.candidates.some(c => c.kind === 'projection-area')).toBe(false);
  });
});
