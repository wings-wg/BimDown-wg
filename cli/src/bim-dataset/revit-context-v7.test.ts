import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildProjectCandidates } from './project.js';
import { buildCandidateTrace } from './package.js';
import { buildPreferencePairs } from './preference.js';
import { verifiedReferencePlan } from './pal-tools.js';
import profiles from './revit-profile.json';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const units: Record<string, string> = {
  area: 'm2', volume: 'm3', angle: 'rad', number: '1', integer: 'count', boolean: 'bool', text: 'text',
  flow: 'm3/s', velocity: 'm/s', pressure: 'Pa', friction: 'Pa/m', roughness: 'm', power: 'W', powerDensity: 'W/m2',
  thermalResistance: 'm2K/W', heatTransferCoefficient: 'W/m2K', thermalMass: 'J/m2K',
  coolingLoadDensity: 'W/m2', heatingLoadDensity: 'W/m2', airflowDensity: 'm3/s/m2',
};
const profile = (table: string) => (profiles as Record<string, any>)[table];
type Override = { owner: 'instance' | 'type'; key: string; kind: string; raw: number; value: number };
const overrides: Record<string, Record<string, Override[]>> = {
  space: {
    s1: [
      { owner: 'instance', key: 'ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM', kind: 'coolingLoadDensity', raw: 45, value: 45 },
      { owner: 'instance', key: 'ROOM_CALCULATED_HEATING_LOAD_PER_AREA_PARAM', kind: 'heatingLoadDensity', raw: 30, value: 30 },
      { owner: 'instance', key: 'ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM', kind: 'airflowDensity', raw: 0.5, value: 0.5 * 0.3048 },
      { owner: 'instance', key: 'ROOM_PLENUM_LIGHTING_PARAM', kind: 'number', raw: 0.2, value: 0.2 },
    ],
  },
  wall: {
    w1: [
      { owner: 'type', key: 'ANALYTICAL_THERMAL_RESISTANCE', kind: 'thermalResistance', raw: 7.3435, value: 7.3435 },
      { owner: 'type', key: 'ANALYTICAL_HEAT_TRANSFER_COEFFICIENT', kind: 'heatTransferCoefficient', raw: 0.136, value: 0.136 },
      { owner: 'type', key: 'ANALYTICAL_THERMAL_MASS', kind: 'thermalMass', raw: 482573.5, value: 482573.5 },
      { owner: 'type', key: 'ANALYTICAL_ABSORPTANCE', kind: 'number', raw: 0.7, value: 0.7 },
    ],
  },
  window: {
    wn1: [
      { owner: 'type', key: 'ANALYTICAL_SOLAR_HEAT_GAIN_COEFFICIENT', kind: 'number', raw: 0.76, value: 0.76 },
      { owner: 'type', key: 'ANALYTICAL_VISUAL_LIGHT_TRANSMITTANCE', kind: 'number', raw: 0.81, value: 0.81 },
    ],
  },
  level: {},
};

function parameters(table: string, present: Override[], version: number, includeSince7: boolean) {
  const spec = profile(table);
  const entries: any[] = [];
  for (const owner of ['instance', 'type'] as const) {
    for (const key of spec[owner]) entries.push({ owner, key, status: 'absent', name: 'private-label', feet: null, metres: null });
    for (const [key, kind] of Object.entries((spec[owner === 'instance' ? 'typedInstance' : 'typedType'] ?? {}) as Record<string, string>))
      entries.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    if (includeSince7) {
      for (const [key, kind] of Object.entries((spec[owner === 'instance' ? 'typedInstanceSince7' : 'typedTypeSince7'] ?? {}) as Record<string, string>))
        entries.push({ owner, key, kind, unit: units[kind], status: 'absent', name: 'private-label', raw: null, value: null });
    }
    if (version >= 4) {
      for (const key of Object.keys((spec[owner === 'instance' ? 'textInstance' : 'textType'] ?? {}) as Record<string, string>))
        entries.push({ owner, key, kind: 'text', unit: 'text', status: 'absent', name: 'private-label', raw: null, value: null });
    }
  }
  for (const value of present) {
    const entry = entries.find(e => e.owner === value.owner && e.key === value.key);
    if (!entry) throw new Error('fixture override missing: ' + value.key);
    if (entry.kind !== value.kind || entry.unit !== units[value.kind]) throw new Error('fixture override kind mismatch: ' + value.key);
    entry.status = 'present'; entry.raw = value.raw; entry.value = value.value;
  }
  return entries;
}

function fixture(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'bim-context-v7-'));
  roots.push(root);
  const includeSince7 = change !== 'legacy-v6';
  const version = ['legacy-v6', 'since7-in-v6'].includes(change) ? 6 : 7;
  const revision = 'private-r1';
  const rows = [
    ['level', 'global', 'lv1', 'private-level'],
    ['space', 'lv1', 's1', 'private-space'],
    ['wall', 'lv1', 'w1', 'private-wall'],
    ['window', 'lv1', 'wn1', 'private-window'],
  ].map(([table, scope, id, uid]) => ({
    object: { scope, table, id }, revitUniqueId: uid, status: 'observed', origin: 'element',
    parameters: parameters(table, change === 'legacy-v6' ? [] : ((overrides[table] as any)[id] ?? []), version, includeSince7),
    relations: { instanceOf: 'private-type-' + table, hostedBy: null, belongsToLevel: table === 'level' ? null : 'private-level' },
  }));
  const param = (uid: string, key: string) => rows.find(r => r.revitUniqueId === uid)!.parameters.find((p: any) => p.key === key)!;
  if (change === 'airflow-factor') param('private-space', 'ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM').value = 0.25;
  if (change === 'resistance-factor') param('private-wall', 'ANALYTICAL_THERMAL_RESISTANCE').value = 7.2;
  if (change === 'hcoeff-factor') param('private-wall', 'ANALYTICAL_HEAT_TRANSFER_COEFFICIENT').value = 0.272;
  if (change === 'wrong-unit') param('private-space', 'ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM').unit = 'W';
  if (change === 'kind-mismatch') { const p = param('private-window', 'ANALYTICAL_VISUAL_LIGHT_TRANSMITTANCE'); p.kind = 'thermalMass'; p.unit = 'J/m2K'; }
  if (change === 'missing-typed') rows.find(r => r.revitUniqueId === 'private-wall')!.parameters = rows.find(r => r.revitUniqueId === 'private-wall')!.parameters.filter((p: any) => p.key !== 'ANALYTICAL_THERMAL_MASS');
  const statuses: Record<string, number> = {};
  for (const row of rows) for (const p of row.parameters) statuses[p.status] = (statuses[p.status] ?? 0) + 1;
  const text = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const tables = rows.map(r => r.object.table).sort();
  const manifest = {
    version, modelRevision: revision, source: 'revit-host', trainingPermission: 'pending', tables, count: rows.length, failed: 0,
    statuses, priorWarnings: 0, objectsSha256: createHash('sha256').update(text).digest('hex'),
    coverage: { basis: 'synthetic', nativeRows: rows.length, derivedRows: 0, failedRows: 0, byDerivation: {},
      tables: Object.fromEntries(tables.map(table => [table, { examined: 1, emitted: 1, filtered: 0, failed: 0 }])), unprofiledTables: [] },
    linkedInstances: [],
  };
  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({ engineering_revision: revision, units: 'm' }),
    '_IdMap.csv': 'id,uuid,directory\n' + rows.map(r => [r.object.id, r.revitUniqueId, r.object.scope].join(',')).join('\n'),
    'dataset_context/manifest.json': JSON.stringify(manifest), 'dataset_context/objects.jsonl': text,
  };
  for (const row of rows) files[`${row.object.scope}/${row.object.table}.csv`] = 'id\n' + row.object.id + '\n';
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), value);
  }
  return { root };
}

it('reads v7 thermal and room load-density parameters in canonical units', () => {
  const result = buildProjectCandidates(fixture().root, 'private-group');
  expect(result.manifest).toMatchObject({ version: 4, contextVersion: 7, count: 4, statuses: { present: 10 } });
  expect(result.manifest.byKind).toEqual({ attribute: 10, relation: 7, count: 4 });
  const typed = result.candidates.filter(c => c.kind === 'attribute');
  const find = (key: string, owner = 'instance') => typed.find(c => (c.evidence as any).key === key && (c.evidence as any).owner === owner)!;
  const near = (actual: unknown, expected: number) => expect(actual as number).toBeCloseTo(expected, 12);
  near(find('ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM').answer, 0.1524);
  expect(find('ROOM_CALCULATED_SUPPLY_AIRFLOW_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'airflowDensity', unit: 'm3/s/m2' });
  near(find('ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM').answer, 45);
  expect(find('ROOM_CALCULATED_COOLING_LOAD_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'coolingLoadDensity', unit: 'W/m2' });
  near(find('ROOM_CALCULATED_HEATING_LOAD_PER_AREA_PARAM').answer, 30);
  expect(find('ROOM_CALCULATED_HEATING_LOAD_PER_AREA_PARAM').evidence).toMatchObject({ quantity: 'heatingLoadDensity', unit: 'W/m2' });
  near(find('ROOM_PLENUM_LIGHTING_PARAM').answer, 0.2);
  expect(find('ROOM_PLENUM_LIGHTING_PARAM').evidence).toMatchObject({ quantity: 'number', unit: '1' });
  near(find('ANALYTICAL_THERMAL_RESISTANCE', 'type').answer, 7.3435);
  expect(find('ANALYTICAL_THERMAL_RESISTANCE', 'type').evidence).toMatchObject({ quantity: 'thermalResistance', unit: 'm2K/W' });
  near(find('ANALYTICAL_HEAT_TRANSFER_COEFFICIENT', 'type').answer, 0.136);
  expect(find('ANALYTICAL_HEAT_TRANSFER_COEFFICIENT', 'type').evidence).toMatchObject({ quantity: 'heatTransferCoefficient', unit: 'W/m2K' });
  near(find('ANALYTICAL_THERMAL_MASS', 'type').answer, 482573.5);
  expect(find('ANALYTICAL_THERMAL_MASS', 'type').evidence).toMatchObject({ quantity: 'thermalMass', unit: 'J/m2K' });
  near(find('ANALYTICAL_ABSORPTANCE', 'type').answer, 0.7);
  near(find('ANALYTICAL_SOLAR_HEAT_GAIN_COEFFICIENT', 'type').answer, 0.76);
  near(find('ANALYTICAL_VISUAL_LIGHT_TRANSMITTANCE', 'type').answer, 0.81);
  expect(find('ANALYTICAL_SOLAR_HEAT_GAIN_COEFFICIENT', 'type').question).toContain('无量纲');
  expect(JSON.stringify(result)).not.toContain('private');
});

it('keeps v6 exports gated from v7 profile fields', () => {
  const legacy = buildProjectCandidates(fixture('legacy-v6').root, 'group');
  expect(legacy.manifest).toMatchObject({ contextVersion: 6, statuses: { absent: expect.any(Number) } });
  expect(legacy.manifest.statuses).not.toHaveProperty('present');
  expect(legacy.manifest.byKind).toEqual({ relation: 7, count: 4 });
  expect(JSON.stringify(legacy)).not.toContain('thermalResistance');
});

it.each(['airflow-factor', 'resistance-factor', 'hcoeff-factor', 'wrong-unit', 'kind-mismatch', 'missing-typed',
  'since7-in-v6'])('rejects invalid or version-mismatched v7 parameter: %s', change => {
  expect(() => buildProjectCandidates(fixture(change).root, 'group')).toThrow();
});

it('verifies v7 quantity plans and controlled preference pairs', () => {
  const result = buildProjectCandidates(fixture().root, 'group');
  for (const candidate of result.candidates.filter(c => c.kind === 'attribute')) {
    const { plan, execution } = verifiedReferencePlan(candidate);
    expect(plan).toEqual([{ tool: 'read_quantity@1', inputs: { value: '/value' } }]);
    expect(execution.status).toBe('executed');
    const trace = buildCandidateTrace(candidate);
    expect(trace.rationale).toContain((candidate.evidence as any).unit === '1' ? '1' : (candidate.evidence as any).unit);
    const pairs = buildPreferencePairs(candidate, trace);
    expect(pairs.map(p => p.view).sort()).toEqual(['pal-qra', 'text-qra']);
    expect(pairs.every(p => p.chosenReward === 1 && p.rejectedReward !== 1)).toBe(true);
    const text = pairs.find(p => p.view === 'text-qra')!;
    expect(text.perturbation).toBe('unit-confusion');
    if ((candidate.evidence as any).quantity === 'airflowDensity') {
      expect((candidate.evidence as any).unit).toBe('m3/s/m2');
      expect(JSON.parse(text.rejected).answer).toBeCloseTo(0.5, 9);
    }
  }
});
