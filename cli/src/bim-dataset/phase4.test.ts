import { auditGeometry } from './geometry-audit.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildViewAlignment } from './view-alignment.js';
import { buildChangePairs } from './change-pairs.js';
import { replayAgentOperation } from './agent-sandbox.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function writeTree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'bim-p4-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

describe('Phase 4: view alignment, cross-revision change pairs and agent sandbox replay', () => {
  it('aligns rendered SVG plan primitives to GeoJSON objects with pixel bboxes and occlusion flags', () => {
    const dir = writeTree({
      'project_metadata.json': JSON.stringify({ format_version: '3.0', units: 'm', project_name: 'private-proj' }),
      'global/level.csv': 'id,name,elevation\nlv-1,Ground,0\n',
      'lv-1/wall.csv': 'id,thickness,height\nprivate-w1,0.2,3\nprivate-w2,0.2,3\n',
      'lv-1/wall.geojson': JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', properties: { id: 'private-w1' }, geometry: { type: 'LineString', coordinates: [[0, 0], [6, 0]] } },
          { type: 'Feature', properties: { id: 'private-w2' }, geometry: { type: 'LineString', coordinates: [[3, 0], [3, 4]] } },
        ],
      }),
      'lv-1/space.csv': 'id,name\nprivate-sp1,Office\n',
      'lv-1/space.geojson': JSON.stringify({
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', properties: { id: 'private-sp1' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [6, 0], [6, 4], [0, 4], [0, 0]]] } },
        ],
      }),
    });

    const aligned = buildViewAlignment(dir, 'lv-1', { imageSize: 512 });
    expect(aligned.manifest).toMatchObject({
      version: 1,
      method: 'bimdown-svg-plan-align@1',
      reviewStatus: 'pending-human-spot-check',
    });
    expect(aligned.manifest.visibleObjects).toBeGreaterThanOrEqual(2);
    expect(aligned.manifest.occlusionFlagged).toBeGreaterThanOrEqual(1);
    for (const obj of aligned.objects) {
      expect(obj.object).toMatch(/^V\d+$/);
      expect(obj.pixelBbox[0]).toBeLessThanOrEqual(obj.pixelBbox[2]);
      expect(obj.pixelBbox[1]).toBeLessThanOrEqual(obj.pixelBbox[3]);
      expect(obj.normalizedBbox.every(v => v >= -0.01 && v <= 1.01)).toBe(true);
    }
    expect(JSON.stringify(aligned.objects)).not.toContain('private');
    expect(JSON.stringify(aligned.candidates)).not.toContain('private');
    expect(aligned.candidates.some(c => c.kind === 'view-locate')).toBe(true);
    expect(aligned.candidates.some(c => c.kind === 'view-count')).toBe(true);
    expect(aligned.candidates.some(c => c.kind === 'view-overlap')).toBe(true);
  });

  it('detects added, deleted, modified and recreated objects across revisions with hosted impact and explicit reasons', () => {
    const makeRev = (revision: string, observations: object[]) => writeTree({
      'project_metadata.json': JSON.stringify({ format_version: '3.0', units: 'm', engineering_revision: revision }),
      'engineering_evidence.json': JSON.stringify({
        version: 1,
        modelRevision: revision,
        planarFrame: 'ifc-import-xy',
        ifcSource: { schema: 'IFC4' },
        observations,
      }),
    });

    const revA = makeRev('private-rev-a', [
      { object: { scope: 'lv-1', table: 'wall', id: 'w-1' }, ifcSourceObjects: [{ expressId: 100 }], modelFacts: { nominalThicknessM: 0.2 } },
      { object: { scope: 'lv-1', table: 'wall', id: 'w-del' }, ifcSourceObjects: [{ expressId: 101 }], modelFacts: { nominalThicknessM: 0.15 } },
      { object: { scope: 'lv-1', table: 'door', id: 'd-1' }, ifcSourceObjects: [{ expressId: 200 }],
        modelFacts: { hostIfcObject: { expressId: 100 }, nominalWidthM: 0.9 } },
      { object: { scope: 'lv-1', table: 'door', id: 'd-recreate' }, ifcSourceObjects: [{ expressId: 201 }],
        modelFacts: { hostIfcObject: { expressId: 100 }, nominalWidthM: 0.8 } },
    ]);
    const revB = makeRev('private-rev-b', [
      // Modified wall (same expressId 100, thickness 0.2 -> 0.25)
      { object: { scope: 'lv-1', table: 'wall', id: 'w-1' }, ifcSourceObjects: [{ expressId: 100 }], modelFacts: { nominalThicknessM: 0.25 } },
      // Unchanged door on modified wall
      { object: { scope: 'lv-1', table: 'door', id: 'd-1' }, ifcSourceObjects: [{ expressId: 200 }],
        modelFacts: { hostIfcObject: { expressId: 100 }, nominalWidthM: 0.9 } },
      // Recreated door (same scope/table/id lv-1/door/d-recreate, DIFFERENT expressId 202!)
      { object: { scope: 'lv-1', table: 'door', id: 'd-recreate' }, ifcSourceObjects: [{ expressId: 202 }],
        modelFacts: { hostIfcObject: { expressId: 100 }, nominalWidthM: 0.8 } },
      // Added window
      { object: { scope: 'lv-1', table: 'window', id: 'win-new' }, ifcSourceObjects: [{ expressId: 300 }],
        modelFacts: { nominalWidthM: 1.2 } },
    ]);

    expect(() => buildChangePairs(revA, revA, 'group-1', { legacyExpressIds: true })).toThrow('修订号相同');

    const diff = buildChangePairs(revA, revB, 'private-group', {
      legacyExpressIds: true,
      changeReasons: { 'lv-1/wall/w-1': '设计变更单 #12：防火隔墙加厚至 250 mm' },
    });
    expect(diff.manifest.byChangeKind).toEqual({ added: 1, deleted: 1, modified: 1, recreated: 1 });
    expect(diff.manifest.recordedReasons).toBe(1);
    expect(JSON.stringify(diff)).not.toMatch(/private|w-1|d-recreate|win-new|lv-1/);

    const mod = diff.events.find(e => e.kind === 'modified')!;
    expect(mod.changedFields).toEqual([{ field: 'IFC_NOMINAL_THICKNESS', before: 0.2, after: 0.25 }]);
    expect(mod.impactedChildren).toHaveLength(3); // d-1, old d-recreate, new d-recreate
    expect(mod.reasonSource).toBe('change-log');

    const recreated = diff.events.find(e => e.kind === 'recreated')!;
    expect(recreated.replacedBy).toMatch(/^E\d+$/);
    expect(recreated.reasonSource).toBe('unrecorded');
    expect(recreated.reason).toBeNull();
    expect(diff.candidates.some(c => c.kind === 'change-impact')).toBe(true);
  });

  it('replays typed agent operations in an isolated sandbox and verifies byte-exact rollback', () => {
    const dir = writeTree({
      'lv-1/wall.csv': 'id,thickness,height\nw-1,0.2,3\nw-free,0.2,3\n',
      'lv-1/door.csv': 'id,host_id,width,height\nd-1,w-1,0.9,2.1\n',
    });
    const originalDoor = readFileSync(join(dir, 'lv-1/door.csv'), 'utf8');

    // Valid update-param -> applied, verified, rolled back, original untouched
    const ok = replayAgentOperation(dir, {
      op: 'update-param',
      target: { scope: 'lv-1', table: 'door', id: 'd-1' },
      column: 'width',
      expectedBefore: '0.9',
      value: 1.0,
    }, {
      allowedTables: ['door', 'wall'],
      verifyPost: sandbox => ({
        ok: readFileSync(join(sandbox, 'lv-1/door.csv'), 'utf8').includes('d-1,w-1,1,2.1'),
      }),
    });
    expect(ok).toMatchObject({
      status: 'applied-and-rolled-back',
      code: 'ok',
      changedFiles: ['lv-1/door.csv'],
      changedRows: 1,
      invariantsPassed: true,
      rollbackVerified: true,
      reward: 1,
    });
    expect(ok.beforeDigest).not.toBe(ok.afterDigest);
    expect(readFileSync(join(dir, 'lv-1/door.csv'), 'utf8')).toBe(originalDoor);

    // Precondition mismatch rejected
    expect(replayAgentOperation(dir, {
      op: 'update-param',
      target: { scope: 'lv-1', table: 'door', id: 'd-1' },
      column: 'width',
      expectedBefore: '0.8',
      value: 1.0,
    })).toMatchObject({ status: 'rejected', code: 'precondition-mismatch', reward: -1 });

    // Deleting hosted wall without allowCascade rejected
    expect(replayAgentOperation(dir, {
      op: 'delete-row',
      target: { scope: 'lv-1', table: 'wall', id: 'w-1' },
    })).toMatchObject({ status: 'rejected', code: 'has-hosted-dependents', reward: -1 });

    // Deleting unreferenced wall succeeds and rolls back
    expect(replayAgentOperation(dir, {
      op: 'delete-row',
      target: { scope: 'lv-1', table: 'wall', id: 'w-free' },
    })).toMatchObject({ status: 'applied-and-rolled-back', rollbackVerified: true, reward: 1 });

    // Table out of scope & path traversal rejected
    expect(replayAgentOperation(dir, {
      op: 'add-row',
      target: { scope: 'lv-1', table: 'wall', id: 'w-2' },
      values: { thickness: 0.25, height: 3 },
    }, { allowedTables: ['door'] })).toMatchObject({ status: 'rejected', code: 'table-out-of-scope', reward: -1 });

    expect(replayAgentOperation(dir, {
      op: 'delete-row',
      target: { scope: '../etc', table: 'wall', id: 'w-1' },
    })).toMatchObject({ status: 'rejected', code: 'invalid-target', reward: -1 });

    // Post-invariant failure still verifies rollback and assigns negative reward
    expect(replayAgentOperation(dir, {
      op: 'add-row',
      target: { scope: 'lv-1', table: 'wall', id: 'w-2' },
      values: { thickness: 0.25, height: 3 },
    }, {
      verifyPost: () => ({ ok: false, reason: '几何守恒校验未通过' }),
    })).toMatchObject({ status: 'post-check-failed', code: 'invariant-violated', rollbackVerified: true, reward: -1 });
  });
});

it('matches IFC GlobalId through STEP renumbering and rejects ambiguous identities', () => {
  function revision(modelRevision: string, n: number, globalId?: string) {
    const wall = { expressId: n, globalId: 'wall-global' };
    return writeTree({
      'project_metadata.json': JSON.stringify({ engineering_revision: modelRevision }),
      'engineering_evidence.json': JSON.stringify({ version: 1, modelRevision, planarFrame: 'ifc-import-xy',
        observations: [
          { object: { scope: 'L', table: 'door', id: 'd' }, ifcSourceObjects: [{ expressId: 3-n, globalId }],
            modelFacts: { hostIfcObject: wall } },
          { object: { scope: 'L', table: 'wall', id: 'w' }, ifcSourceObjects: [wall] },
        ] }),
    });
  }
  const a = revision('a', 1, 'door-global');
  const compare = (id?: string) => buildChangePairs(a, revision('b', 2, id), 'fixture');
  expect(compare('door-global').events).toEqual([]);
  expect(compare('new-door').manifest.byChangeKind.recreated).toBe(1);
  expect(() => compare()).toThrow('GlobalId');
  expect(() => compare('wall-global')).toThrow('GlobalId');
});

it('flags mirrored and near-grid layouts while preserving holes and relative room offsets', () => {
  function review(group: string, shift: number, hole = true) {
    function ring(x: number, size: number) {
      return [[x,0],[x+size,0],[x+size,size],[x,size],[x,0]].map(([u,v]) =>
        group === 'a' ? [u,v] : [20-v,30-u]).reverse();
    }
    const rooms = [[ring(0,4), ...(hole ? [ring(1,1).map(([x,y]) => group === 'a' ? [x,y+1] : [x-1,y])] : [])],
      [ring(5+shift,2)]];
    return writeTree({
      'manifest.json': JSON.stringify({ version: 4, projectGroup: group.repeat(64), source: 'ifc-import', geometry: { footprints: 2 } }),
      'geometry.jsonl': rooms.map((ringsM,i) => JSON.stringify({ kind: 'footprint',
        footprint: { room: 'E'+(i+1), level: 'E3', ringsM } })).join('\n'),
    });
  }
  const original = review('a', 0);
  const levels = (dir: string) => auditGeometry([original, dir]).matches.filter(m => m.kind === 'level' && m.crossGroup);
  expect(levels(review('b', 0))).toHaveLength(2);
  expect(levels(review('b', 0.01)).map(m => m.gridM)).toEqual([0.05]);
  expect(levels(review('b', 1))).toHaveLength(0);
  expect(levels(review('b', 0, false))).toHaveLength(0);
});
