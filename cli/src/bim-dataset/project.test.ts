import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, expect, it } from 'vitest';
import { buildProjectCandidates } from './project.js';
import profiles from './revit-profile.json';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'bim-context-'));
  roots.push(root);
  const rows = ['lv1', 'lv2', 'lv3'].map((scope, i) => {
    const table = i === 1 ? 'window' : 'door';
    const identity = { object: { scope, table, id: 'same' }, revitUniqueId: 'private-' + scope };
    if (i === 2 && change !== 'filters') return { ...identity, status: 'extraction-failed' };
    const parameters = ['instance', 'type'].flatMap(owner => ['WIDTH', 'HEIGHT'].map(dim => {
      const present = owner === 'type' && dim === 'WIDTH';
      return { owner, key: table.toUpperCase() + '_' + dim, name: 'private-label',
        status: present ? 'present' : 'absent', feet: present ? 2 : null,
        metres: present ? (change === 'unit' ? 2 : 0.6096) : null };
    }));
    if (table === 'window') parameters.push({ owner: 'instance', key: 'INSTANCE_SILL_HEIGHT_PARAM', name: 'private',
      status: 'present', feet: 0, metres: 0 });
    return { ...identity, status: 'observed', parameters,
      relations: { instanceOf: 'private-type-' + table, hostedBy: 'private-wall',
        belongsToLevel: change === 'filters' ? (i === 2 ? 'private-upper' : 'private-lower') : null } };
  });
  const text = rows.map(row => JSON.stringify(row)).join('\r\n') + '\r\n';
  const manifest = { version: 1, source: 'revit-host', modelRevision: 'private-r1', tables: ['door', 'window'],
    count: 3, failed: change === 'filters' ? 0 : 1, priorWarnings: 0,
    statuses: change === 'filters' ? { present: 4, absent: 9 } : { present: 3, absent: 6 },
    objectsSha256: createHash('sha256').update(text).digest('hex') };
  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({ engineering_revision: change === 'stale' ? 'r2' : 'private-r1' }),
    '_IdMap.csv': 'id,uuid,directory\nsame,private-lv1,lv1\nsame,private-lv2,lv2\nsame,private-lv3,lv3',
    'lv1/door.csv': change === 'duplicate' ? 'id\nsame\nsame' : 'id\nsame',
    'lv2/window.csv': change === 'missing' ? 'id\nother' : 'id\nsame',
    'lv3/door.csv': 'id\nsame',
    'dataset_context/manifest.json': JSON.stringify(manifest),
    'dataset_context/objects.jsonl': change === 'tampered' ? text + ' ' : text,
  };
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), value);
  }
  const zip = join(root, 'project.zip');
  writeFileSync(zip, zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
  return { root, zip };
}

it('preserves scoped IDs, shared hosts and zero but excludes missing values, failed objects and raw labels', () => {
  const { root, zip } = fixture();
  const result = buildProjectCandidates(root, 'private-group');
  expect(buildProjectCandidates(zip, 'private-group')).toEqual(result);
  expect(JSON.stringify(result)).not.toContain('private');
  expect(result.manifest).toMatchObject({ count: 3, failed: 1, missingRelations: 2, split: 'review-only', candidates: 12 });
  const answers = (kind: string) => result.candidates.filter(c => c.kind === kind).map(c => c.answer);
  expect(answers('conversion')).toEqual([609.6, 609.6, 0]);
  expect(answers('relation')).toEqual(['E2', 'E3', 'E5', 'E3']);
  expect(answers('count')).toEqual([1, 1]);
});

it.each(['stale', 'tampered', 'unit', 'duplicate', 'missing'])('rejects %s exports', change => {
  expect(() => buildProjectCandidates(fixture(change).root, 'group')).toThrow();
});

it('requires both category and level filters and reads spatial evidence from the same project', () => {
  const { root } = fixture('filters');
  const evidence = { version: 1, modelRevision: 'private-r1', observations: [{
    object: { scope: 'lv1', table: 'door', id: 'same' }, revitUniqueId: 'private-lv1',
    qto: { roomRelation: { status: 'unreviewed', phases: [{
      phaseRevitUniqueId: 'private-p', doorPhaseStatus: 'New',
      from: { status: 'no-room' }, to: { status: 'not-exported' },
    }] } },
  }] };
  writeFileSync(join(root, 'engineering_evidence.json'), JSON.stringify(evidence));
  const result = buildProjectCandidates(root, 'group');
  const filtered = result.candidates.filter(c => c.kind === 'filtered-count');
  expect(filtered).toHaveLength(1);
  expect(filtered[0]).toMatchObject({ answer: 1, question: expect.stringContaining('“门”') });
  expect(result.manifest.byKind['missing-room']).toBe(2);
  expect(result.spatial).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain('private');
});

it('links observed hosts across scopes, excludes shared names and GUIDs and validates parameter keys', () => {
  const { root } = fixture();
  const tables = Object.keys(profiles) as (keyof typeof profiles)[];
  const shared = 'shared:12345678-1234-1234-1234-123456789012';
  const rows = tables.map(table => {
    const scope = table === 'door' ? 'lv2' : 'lv1';
    writeFileSync(join(root, scope, table + '.csv'), 'id\n' + table);
    return {
      object: { scope, table, id: table }, revitUniqueId: 'private-' + table, status: 'observed',
      relations: { instanceOf: null, hostedBy: table === 'door' ? 'private-wall' : null,
        belongsToLevel: table === 'wall' ? 'private-level' : null },
      parameters: (['instance', 'type'] as const).flatMap(owner => profiles[table][owner].map(key =>
        ({ owner, key: String(key), status: 'absent', feet: null, metres: null }))),
    };
  });
  writeFileSync(join(root, '_IdMap.csv'), 'id,uuid,directory\n' +
    rows.map(r => [r.object.id, r.revitUniqueId, r.object.scope].join(',')).join('\n'));
  const absent = rows.reduce((sum, r) => sum + r.parameters.length, 0);
  function save(key: string) {
    const extra = { owner: 'instance', name: 'private', key, status: 'present', feet: 1, metres: 0.3048 };
    const data = rows.map((row, i) => i ? row : { ...row, parameters: [...row.parameters, extra] });
    const text = data.map(row => JSON.stringify(row)).join('\n');
    writeFileSync(join(root, 'dataset_context/objects.jsonl'), text);
    writeFileSync(join(root, 'dataset_context/manifest.json'), JSON.stringify({
      version: 2, modelRevision: 'private-r1', source: 'revit-host', tables, priorWarnings: 0,
      count: rows.length, failed: 0, statuses: { absent, present: 1 },
      objectsSha256: createHash('sha256').update(text).digest('hex'),
    }));
  }
  save(shared);
  const result = buildProjectCandidates(root, 'group');
  expect(result.graph).toHaveLength(tables.length);
  expect(result.manifest).toMatchObject({ sharedKeys: 1, edgeCount: 2, resolvedEdges: 2 });
  expect(result.candidates.filter(c => c.kind === 'two-hop').map(c => c.answer)).toEqual(['E1']);
  expect(result.candidates.find(c => c.kind === 'two-hop')?.evidence).toMatchObject({
    nodes: [{ category: '门', edges: { hostedBy: 'E3' } }, { object: 'E3', category: '墙' }],
  });
  expect(JSON.stringify(result)).not.toMatch(/private|12345678/);
  save('shared:bad');
  expect(() => buildProjectCandidates(root, 'group')).toThrow('参数');
});
