import { describe, expect, it } from 'vitest';
import { runQto } from './core/execute.js';
import {
  createBrowserQtoReplayBundle,
  DEFAULT_WEB_QTO_RULES,
  formatWebQtoCsv,
  formatWebQtoMarkdown,
  loadQtoSnapshotFromDataSource,
  verifyBrowserQtoReplayBundle,
} from './qto-browser-adapter.js';

const sampleFiles = new Map<string, string>([
  ['project_metadata.json', JSON.stringify({ units: 'm', engineering_revision: 'web-qto-rev-1' })],
  ['global/level.csv', 'id,name,elevation\nlv-1,Level 1,0\n'],
  ['types/wall_type.csv', 'id,name,thickness,material\nWT-200,200mm Wall,0.2,brick\n'],
  ['lv-1/wall.csv', 'id,type_id,length,height,thickness,material\nW-1,WT-200,5,3,,\n'],
  ['lv-1/door.csv', 'id,host_id,position,base_offset,width,height\nD-1,W-1,2.5,0,1,2\n'],
  ['lv-1/space.csv', 'id,name,x,y\nRM-1,Living,2,2\n'],
  [
    'lv-1/space.geojson',
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { id: 'RM-1' },
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 5], [0, 5], [0, 0]]] },
        },
      ],
    }),
  ],
  ['lv-1/pipe.csv', 'id,material,size_x,length\nP-1,galvanized_steel,0.05,10\n'],
]);

describe('Web QTO browser adapter and replay', () => {
  it('loads snapshot from DataSource, runs QTO with conservation, and formats CSV/Markdown', async () => {
    const snapshot = await loadQtoSnapshotFromDataSource(async p => sampleFiles.get(p) ?? null);
    expect(snapshot.modelVersion).toBe('web-qto-rev-1');
    expect(snapshot.elements).toHaveLength(3);
    expect(snapshot.openings).toHaveLength(1);

    const report = runQto(snapshot, DEFAULT_WEB_QTO_RULES);
    expect(report.status).toBe('success');
    expect(report.conservation.passed).toBe(true);

    const byCode = new Map(report.boqSummary.map(l => [l.boqCode, l]));
    // Wall: (5*3 - 1*2)*0.2 = 2.6 m3
    expect(byCode.get('010401001')?.netTotal).toBeCloseTo(2.6, 6);
    // Space floor: 4*5 = 20 m2
    expect(byCode.get('011101001')?.netTotal).toBeCloseTo(20, 6);
    // Door count: 1
    expect(byCode.get('010801001')?.netTotal).toBe(1);
    // Pipe run: 10 m
    expect(byCode.get('031001001')?.netTotal).toBeCloseTo(10, 6);

    expect(formatWebQtoCsv(report)).toContain('010401001');
    expect(formatWebQtoMarkdown(report)).toContain('011101001');
  });

  it('creates and verifies Web Crypto replay bundles and detects tampering', async () => {
    const snapshot = await loadQtoSnapshotFromDataSource(async p => sampleFiles.get(p) ?? null);
    const bundle = await createBrowserQtoReplayBundle(snapshot, DEFAULT_WEB_QTO_RULES);

    const ok = await verifyBrowserQtoReplayBundle(bundle);
    expect(ok.status).toBe('verified');
    expect(ok.matched).toBe(true);

    const tampered = structuredClone(bundle);
    tampered.report.boqSummary[0].netTotal += 5;
    const bad = await verifyBrowserQtoReplayBundle(tampered);
    expect(bad.status).toBe('tampered');
    expect(bad.matched).toBe(false);
  });
});
