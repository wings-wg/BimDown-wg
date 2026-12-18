import { auditProjectReview } from './audit.js';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildProjectCandidates } from './project.js';
import { buildPreferencePairs } from './preference.js';
import { buildCandidateTrace } from './package.js';
import { verifiedReferencePlan } from './pal-tools.js';
import profiles from './revit-profile.json';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Kind = 'area' | 'volume' | 'angle' | 'number' | 'integer' | 'boolean';
const units: Record<Kind, string> = { area: 'm2', volume: 'm3', angle: 'rad', number: '1', integer: 'count', boolean: 'bool' };
const v5Kinds = new Set(['flow', 'velocity', 'pressure', 'friction', 'roughness', 'power', 'powerDensity']);
const profile = (table: string) => (profiles as Record<string, any>)[table];
const sharedArea = '11111111-1111-1111-1111-111111111111';
const sharedVolume = '22222222-2222-2222-2222-222222222222';
const sharedFlag = '33333333-3333-3333-3333-333333333333';

type Override = { owner: 'instance' | 'type'; key: string; feet?: number; metres?: number; raw?: number; value?: number | boolean };

function parameters(table: string, overrides: Override[] = []) {
  const spec = profile(table);
  const entries: any[] = [];
  for (const owner of ['instance', 'type'] as const) {
    for (const key of spec[owner]) entries.push({ owner, key, status: 'absent', name: 'private-label', feet: null, metres: null });
    const typed = spec[owner === 'instance' ? 'typedInstance' : 'typedType'] ?? {};
    for (const [key, kind] of Object.entries(typed as Record<string, Kind>)) {
      if (v5Kinds.has(kind)) continue; // v3 exports predate extended engineering quantities.
      entries.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    }
  }
  for (const change of overrides) {
    const entry = entries.find(e => e.owner === change.owner && e.key === change.key);
    if (!entry) throw new Error('fixture override missing: ' + change.key);
    entry.status = 'present';
    if (entry.kind) {
      entry.raw = change.raw; entry.value = change.value;
    } else {
      entry.feet = change.feet; entry.metres = change.metres;
    }
  }
  return entries;
}

function fixture(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'bim-context-v3-'));
  roots.push(root);
  const revision = 'private-r1';
  const native = (table: string, scope: string, id: string, uid: string, overrides: Override[] = [], extras: any[] = []) => ({
    object: { scope, table, id }, revitUniqueId: uid, status: 'observed', origin: 'element',
    parameters: [...parameters(table, overrides), ...extras],
    relations: { instanceOf: 'private-type-' + table, hostedBy: null, belongsToLevel: 'private-level' },
  });
  const rows: any[] = [
    native('level', 'global', 'lv1', 'private-level', [{ owner: 'instance', key: 'LEVEL_ELEV', feet: 10, metres: 3.048 }]),
    native('space', 'lv1', 's1', 'private-space', [
      { owner: 'instance', key: 'ROOM_AREA', raw: 100, value: 100 * 0.09290304 },
      { owner: 'instance', key: 'ROOM_VOLUME', raw: 1000, value: 1000 * 0.028316846592 },
      { owner: 'instance', key: 'ROOM_NUMBER_OF_PEOPLE_PARAM', raw: 4, value: 4 },
    ]),
    native('beam', 'lv1', 'bm1', 'private-beam', [{ owner: 'instance', key: 'STRUCTURAL_BEND_DIR_ANGLE', raw: 0.5, value: 0.5 }]),
    native('slab', 'lv1', 'sl1', 'private-slab', [{ owner: 'instance', key: 'FLOOR_PARAM_IS_STRUCTURAL', raw: 1, value: true }]),
    native('stair', 'lv1', 'st1', 'private-stair', [{ owner: 'instance', key: 'STAIRS_ACTUAL_NUM_RISERS', raw: 16, value: 16 }]),
    native('terminal', 'lv1', 'tm1', 'private-terminal', [], [
      { owner: 'instance', key: 'shared:' + sharedArea, kind: 'area', unit: 'm2', status: 'present', name: 'private-label', raw: 10, value: 10 * 0.09290304 },
      { owner: 'type', key: 'shared:' + sharedVolume, kind: 'volume', unit: 'm3', status: 'present', name: 'private-label', raw: 10, value: 10 * 0.028316846592 },
      { owner: 'instance', key: 'shared:' + sharedFlag, kind: 'boolean', unit: 'bool', status: 'present', name: 'private-label', raw: 1, value: true },
    ]),
    { object: { scope: 'lv1', table: 'stair', id: 'st2' }, revitUniqueId: 'private-stair@private-level',
      status: 'observed', origin: 'derived', derivation: 'stair-placement', derivedFrom: 'private-stair' },
    { object: { scope: 'lv1', table: 'opening', id: 'op1' }, revitUniqueId: 'private-slab:opening:0',
      status: 'observed', origin: 'derived', derivation: 'slab-opening', derivedFrom: 'private-slab' },
    { object: { scope: 'lv1', table: 'connector', id: 'cn1' }, revitUniqueId: 'private-terminal.c0',
      status: 'observed', origin: 'derived', derivation: 'connector-port', derivedFrom: 'private-terminal' },
  ];
  rows[0].relations.belongsToLevel = null;

  const mutate = (predicate: (row: any) => boolean, changeRow: (row: any) => void) => {
    const row = rows.find(predicate); if (!row) throw new Error('fixture row missing'); changeRow(row);
  };
  if (change === 'area-unit') mutate(r => r.revitUniqueId === 'private-space', r => {
    const p = r.parameters.find((x: any) => x.key === 'ROOM_AREA'); p.value = 100;
  });
  if (change === 'missing-typed') mutate(r => r.revitUniqueId === 'private-space', r => {
    r.parameters = r.parameters.filter((x: any) => !(x.owner === 'instance' && x.key === 'ROOM_AREA_PER_PERSON_PARAM'));
  });
  if (change === 'raw-on-absent') mutate(r => r.revitUniqueId === 'private-space', r => {
    r.parameters.find((x: any) => x.key === 'ROOM_AREA_PER_PERSON_PARAM').raw = 0;
  });
  if (change === 'kind-mismatch') mutate(r => r.revitUniqueId === 'private-space', r => {
    const p = r.parameters.find((x: any) => x.key === 'ROOM_AREA'); p.kind = 'volume'; p.unit = 'm3';
  });
  if (change === 'type-binding') mutate(r => r.revitUniqueId === 'private-terminal', r => { r.relations.instanceOf = null; });
  if (change === 'bad-derivation') mutate(r => r.revitUniqueId === 'private-stair@private-level', r => { r.derivation = 'connector-port'; });
  if (change === 'shared-kind') mutate(r => r.revitUniqueId === 'private-terminal', r => {
    r.parameters.find((x: any) => x.key === 'shared:' + sharedArea).kind = 'number';
  });

  const statuses: Record<string, number> = {};
  let nativeCount = 0, derivedCount = 0;
  for (const row of rows) {
    if (row.origin === 'element') nativeCount++; else derivedCount++;
    for (const p of row.parameters ?? []) statuses[p.status] = (statuses[p.status] ?? 0) + 1;
  }
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const tables = [...new Set(rows.map(r => r.object.table))].sort();
  const coverage = {
    basis: 'synthetic', nativeRows: change === 'coverage-count' ? nativeCount + 1 : nativeCount, derivedRows: derivedCount, failedRows: 0,
    byDerivation: { 'connector-port': 1, 'slab-opening': 1, 'stair-placement': 1 },
    tables: Object.fromEntries(tables.map(table => [table, { examined: table === 'connector' || table === 'opening' ? 0 : 1,
      emitted: table === 'connector' || table === 'opening' ? 0 : 1, filtered: 0, failed: 0 }])),
    unprofiledTables: [],
  };
  const manifest = {
    version: 3, modelRevision: revision, source: 'revit-host', trainingPermission: 'pending', tables, count: rows.length, failed: 0,
    statuses, priorWarnings: 0, objectsSha256: createHash('sha256').update(text).digest('hex'), coverage,
    linkedInstances: [{ revitUniqueId: 'private-link', typeUniqueId: 'private-link-type', documentTitle: 'Private Title',
      linkedFileStatus: 'Loaded', isLoaded: true, transform: { originM: [1.5, 0, 0], basisX: [1, 0, 0], basisY: [0, 1, 0], basisZ: [0, 0, 1] } }],
  };
  const idMap = rows.filter(r => r.revitUniqueId !== 'private-stair@private-level')
    .map(r => [r.object.id, r.revitUniqueId, r.object.scope].join(','));
  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({ engineering_revision: revision, units: 'm' }),
    '_IdMap.csv': 'id,uuid,directory\n' + idMap.join('\n'),
    '_PlacementMap.csv': 'id,uuid,directory\nst2,private-stair@private-level,lv1',
    'dataset_context/manifest.json': JSON.stringify(manifest), 'dataset_context/objects.jsonl': text,
  };
  if (change === 'unbound-placement') delete files['_PlacementMap.csv'];
  for (const table of tables) {
    const scoped = rows.filter(r => r.object.table === table);
    for (const scope of new Set(scoped.map(r => r.object.scope)))
      files[`${scope}/${table}.csv`] = 'id\n' + scoped.filter(r => r.object.scope === scope).map(r => r.object.id).join('\n') + '\n';
  }
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), value);
  }
  return { root };
}

it('reads v3 native typed quantities, shared numeric parameters, derived rows, links and coverage', () => {
  const { root } = fixture();
  const result = buildProjectCandidates(root, 'private-group');
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/private|11111111|22222222|33333333|shared:/);
  expect(result.manifest).toMatchObject({ version: 4, contextVersion: 3, count: 9, derivedRows: 3, failed: 0 });
  if (result.manifest.source !== 'revit-host') throw Error('Expected Revit fixture');
  expect(result.manifest.linkedInstances).toEqual({ total: 1, loaded: 1, withNonIdentityTransform: 1 });
  expect(result.manifest.byKind.attribute).toBe(8);
  expect(result.manifest.byKind.conversion).toBe(1);
  const typed = result.candidates.filter(c => c.kind === 'attribute' && typeof (c.evidence as any).quantity === 'string');
  const byKind = (quantity: string) => typed.filter(c => (c.evidence as any).quantity === quantity);
  expect(byKind('area').map(c => c.answer)).toEqual([100 * 0.09290304, 10 * 0.09290304]);
  expect(byKind('volume').map(c => c.answer)).toEqual([1000 * 0.028316846592, 10 * 0.028316846592]);
  expect(byKind('angle').map(c => c.answer)).toEqual([0.5]);
  expect(byKind('number').map(c => c.answer)).toEqual([4]);
  expect(byKind('integer').map(c => c.answer)).toEqual([16]);
  expect(byKind('boolean')).toHaveLength(0);
  for (const c of typed) {
    const ev = c.evidence as any;
    expect(ev).not.toHaveProperty('raw');
    expect(ev.key).not.toContain('shared:');
    expect(c.question).not.toContain('private');
  }
  expect(byKind('area').map(c => (c.evidence as any).key).filter(k => /^S\d+$/.test(k))).toHaveLength(1);
  expect(result.manifest.statuses).toMatchObject({ present: 10, absent: expect.any(Number) });
  const derived = result.graph.filter(node => node.edges.derivedFrom);
  expect(derived).toHaveLength(3);
  expect(new Set(derived.map(node => node.category))).toEqual(new Set(['楼梯', '洞口', '连接件']));
  const nodes = new Set(result.graph.map(node => node.object));
  for (const node of derived) expect(nodes.has(node.edges.derivedFrom)).toBe(true);
  const derivedCandidates = result.candidates.filter(c => c.question.includes('派生来源'));
  expect(derivedCandidates).toHaveLength(3);
  for (const candidate of derivedCandidates) {
    expect(verifiedReferencePlan(candidate).plan).toEqual([{ tool: 'read_edge@1', inputs: { target: '/edges/derivedFrom' } }]);
    expect(buildPreferencePairs(candidate, buildCandidateTrace(candidate)).map(pair => pair.view)).toEqual(['pal-qra']);
  }
});

it.each(['area-unit', 'missing-typed', 'raw-on-absent', 'kind-mismatch', 'type-binding', 'bad-derivation',
  'shared-kind', 'coverage-count', 'unbound-placement'])('rejects tampered v3 export: %s', change => {
  expect(() => buildProjectCandidates(fixture(change).root, 'group')).toThrow();
});

it('executes typed quantities through the registered tool and builds verified preference pairs', () => {
  const values: [string, string, string, number][] = [
    ['area', 'm2', 'RBS_CURVE_SURFACE_AREA', 9.290304],
    ['volume', 'm3', 'HOST_VOLUME_COMPUTED', 28.316846592],
    ['angle', 'rad', 'STRUCTURAL_BEND_DIR_ANGLE', 0.5],
    ['number', '1', 'RELATIVE_ROUGHNESS', 0.025],
    ['integer', 'count', 'STAIRS_ACTUAL_NUM_RISERS', 16],
  ];
  for (const [quantity, unit, key, value] of values) {
    const candidate = {
      kind: 'attribute' as const, answer: value,
      question: `E1 实例参数 ${key} 的值是多少？`,
      evidence: { object: 'E1', category: '测试', owner: 'instance', key, quantity, unit, value },
    };
    const { plan, execution } = verifiedReferencePlan(candidate);
    expect(plan).toEqual([{ tool: 'read_quantity@1', inputs: { value: '/value' } }]);
    expect(execution.status).toBe('executed');
    const trace = buildCandidateTrace(candidate);
    expect(trace.trace[0]).toContain(unit);
    expect(trace.rationale).toContain(String(value));
    const pairs = buildPreferencePairs(candidate, trace);
    expect(pairs.map(p => p.view).sort()).toEqual(['pal-qra', 'text-qra']);
    expect(pairs.every(p => p.chosenReward === 1 && p.rejectedReward !== 1)).toBe(true);
  }
  const zeroArea = {
    kind: 'attribute' as const, answer: 0, question: 'E1 实例参数 HOST_AREA_COMPUTED 的值是多少？',
    evidence: { object: 'E1', category: '测试', owner: 'instance', key: 'HOST_AREA_COMPUTED', quantity: 'area', unit: 'm2', value: 0 },
  };
  expect(buildPreferencePairs(zeroArea, buildCandidateTrace(zeroArea)).map(p => p.view)).toEqual(['pal-qra']);
  // Length answers keep using the existing length/feet tools.
  const length = { kind: 'attribute' as const, answer: 3.048, question: 'E1 实例参数 LEVEL_ELEV 的值是多少米？',
    evidence: { object: 'E1', category: '楼层', owner: 'instance', key: 'LEVEL_ELEV', metres: 3.048 } };
  expect(verifiedReferencePlan(length).plan[0].tool).toBe('read_length_m@1');
});

it('audits generated Revit candidates with the original observation denominator', () => {
  const { root } = fixture();
  const { manifest, candidates } = buildProjectCandidates(root, 'private-group');
  const review = join(root, 'review');
  mkdirSync(review);
  writeFileSync(join(review, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(review, 'candidates.jsonl'), candidates.map(row => JSON.stringify(row)).join('\n'));
  expect(auditProjectReview(review)).toMatchObject({ ok: true, candidates: candidates.length,
    parameterObservations: Object.values(manifest.statuses).reduce((a, b) => a + b, 0) });
});
