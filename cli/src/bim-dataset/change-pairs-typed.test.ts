import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildChangePairs } from './change-pairs.js';
import { curateProject } from './curate.js';
import { packageProjectDataset, type DatasetSplit, type PackageView } from './package.js';
import { SYSTEM_PROMPTS, projectMessages } from './project-reward.js';
import { checkCuratedDataset } from './train-readiness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const sharedNumber = 'shared:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const sharedText = 'shared:ffffffff-1111-2222-3333-444444444444';
const numeric = (owner: string, key: string, kind: string, unit: string, raw: number, value: number) =>
  ({ owner, key, kind, unit, status: 'present', name: 'private-label', raw, value });
const boolean = (owner: string, key: string, value: boolean) =>
  ({ owner, key, kind: 'boolean', unit: 'bool', status: 'present', name: 'private-label', raw: value ? 1 : 0, value });
const text = (owner: string, key: string, value: string) =>
  ({ owner, key, kind: 'text', unit: 'text', status: 'present', name: 'private-label', raw: null, value });
const unset = (owner: string, key: string, kind: string, unit: string) =>
  ({ owner, key, kind, unit, status: 'unset', name: 'private-label', raw: null, value: null });
const length = (owner: string, key: string, feet: number, metres: number) =>
  ({ owner, key, status: 'present', name: 'private-label', feet, metres });

function row(table: string, id: string, uid: string, parameters: object[]) {
  return { object: { scope: 'lv1', table, id }, revitUniqueId: uid, status: 'observed', origin: 'element', parameters,
    relations: { instanceOf: 'private-type-' + table, hostedBy: null, belongsToLevel: 'private-level' } };
}

function revision(name: string, revisionId: string, rows: object[]) {
  const root = mkdtempSync(join(tmpdir(), 'bim-diff-typed-'));
  roots.push(root);
  const text = rows.map(item => JSON.stringify(item)).join('\n') + '\n';
  const files: Record<string, string> = {
    'project_metadata.json': JSON.stringify({ format_version: '2', units: 'm', engineering_revision: revisionId }),
    'dataset_context/objects.jsonl': text,
    'dataset_context/manifest.json': JSON.stringify({ version: 6, source: 'revit-host', modelRevision: revisionId,
      trainingPermission: 'pending', objectsSha256: sha(text), count: rows.length, failed: 0, priorWarnings: 0, statuses: {}, tables: [], coverage: {}, linkedInstances: [] }),
  };
  for (const [file, value] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), value);
  }
  return root;
}

function revisions(change = '') {
  const roomA = {
    height: length('instance', 'ROOM_HEIGHT', 10, 3.048), area: numeric('instance', 'ROOM_AREA', 'area', 'm2', 100, 100 * 0.09290304),
    people: numeric('instance', 'ROOM_NUMBER_OF_PEOPLE_PARAM', 'number', '1', 0, 0),
    floor: text('instance', 'ROOM_FINISH_FLOOR', '  Polished   Concrete  '), wall: text('instance', 'ROOM_FINISH_WALL', 'Concrete'),
    department: text('instance', 'ROOM_DEPARTMENT', 'Facilities / Private'),
    ceiling: text('instance', 'ROOM_FINISH_CEILING', 'contact alpha@example.com'),
  };
  const roomB = {
    height: length('instance', 'ROOM_HEIGHT', 3.5 / 0.3048, 3.5), area: numeric('instance', 'ROOM_AREA', 'area', 'm2', 110, 110 * 0.09290304),
    people: numeric('instance', 'ROOM_NUMBER_OF_PEOPLE_PARAM', 'number', '1', 4, 4),
    floor: text('instance', 'ROOM_FINISH_FLOOR', 'Terrazzo'), wall: text('instance', 'ROOM_FINISH_WALL', 'Concrete'),
    department: text('instance', 'ROOM_DEPARTMENT', 'Facilities / Secret'),
    ceiling: text('instance', 'ROOM_FINISH_CEILING', 'contact beta@example.com'),
  };
  if (change === 'zero-missing') roomB.people = { owner: 'instance', key: 'ROOM_NUMBER_OF_PEOPLE_PARAM', kind: 'number', unit: '1', status: 'unset', name: 'private-label', raw: null, value: null } as any;
  const room2 = row('space', 's2', 'stable-room-2', [
    numeric('instance', 'ROOM_AREA', 'area', 'm2', 50, 50 * 0.09290304), numeric('instance', 'ROOM_NUMBER_OF_PEOPLE_PARAM', 'number', '1', 0, 0),
    text('instance', 'ROOM_FINISH_FLOOR', 'Concrete'), text('instance', 'ROOM_FINISH_WALL', 'Concrete'),
  ]);
  const room2Whitespace = row('space', 's2', 'stable-room-2', [
    numeric('instance', 'ROOM_AREA', 'area', 'm2', 50, 50 * 0.09290304), numeric('instance', 'ROOM_NUMBER_OF_PEOPLE_PARAM', 'number', '1', 0, 0),
    text('instance', 'ROOM_FINISH_FLOOR', '  Concrete  '), text('instance', 'ROOM_FINISH_WALL', 'Concrete'),
  ]);
  const slabA = row('slab', 'sl1', 'stable-slab', [
    boolean('instance', 'FLOOR_PARAM_IS_STRUCTURAL', true), numeric('instance', 'HOST_VOLUME_COMPUTED', 'volume', 'm3', 10, 10 * 0.028316846592),
  ]);
  const slabB = row('slab', 'sl1', 'stable-slab', [
    boolean('instance', 'FLOOR_PARAM_IS_STRUCTURAL', false), unset('instance', 'HOST_VOLUME_COMPUTED', 'volume', 'm3'),
  ]);
  const terminalA = row('terminal', 'tm1', 'stable-terminal', [
    numeric('instance', sharedNumber, 'number', '1', 0.5, 0.5), text('instance', sharedText, 'Private Shared A'),
  ]);
  const terminalB = row('terminal', 'tm1', 'stable-terminal', [
    numeric('instance', sharedNumber, 'number', '1', 0.75, 0.75), text('instance', sharedText, 'Private Shared B'),
  ]);
  const a = revision('a', 'private-rev-a', [
    row('space', 's1', 'stable-room', [roomA.height, roomA.area, roomA.people, roomA.floor, roomA.wall, roomA.department, roomA.ceiling]),
    room2, slabA, terminalA,
  ]);
  const b = revision('b', 'private-rev-b', [
    row('space', 's1', 'stable-room', [roomB.height, roomB.area, roomB.people, roomB.floor, roomB.wall, roomB.department, roomB.ceiling]),
    room2Whitespace, slabB, terminalB,
  ]);
  return { a, b };
}

it('diffs typed numeric, boolean and normalized whitelisted text while omitting raw-only or unsafe text', () => {
  const { a, b } = revisions();
  const diff = buildChangePairs(a, b, 'private-group');
  expect(diff.manifest.byChangeKind).toEqual({ added: 0, deleted: 0, modified: 3, recreated: 0 });
  const room = diff.events.find(e => e.category === '房间')!;
  expect(room.changedFields).toEqual([
    { field: 'instance:ROOM_AREA', before: 100 * 0.09290304, after: 110 * 0.09290304 },
    { field: 'instance:ROOM_FINISH_FLOOR', before: 'Polished Concrete', after: 'Terrazzo' },
    { field: 'instance:ROOM_HEIGHT', before: 3.048, after: 3.5 },
    { field: 'instance:ROOM_NUMBER_OF_PEOPLE_PARAM', before: 0, after: 4 },
  ]);
  const slab = diff.events.find(e => e.category === '楼板')!;
  expect(slab.changedFields).toEqual([
    { field: 'instance:FLOOR_PARAM_IS_STRUCTURAL', before: true, after: false },
    { field: 'instance:HOST_VOLUME_COMPUTED', before: 10 * 0.028316846592, after: null },
  ]);
  const terminal = diff.events.find(e => e.category === '末端')!;
  expect(terminal.changedFields).toEqual([
    { field: 'shared:' + sha(sharedNumber).slice(0, 8), before: 0.5, after: 0.75 },
  ]);
  const fields = diff.candidates.filter(c => c.kind === 'change-field').map(c => [(c.evidence as any).delta.field, c.answer]);
  expect(fields).toContainEqual(['instance:ROOM_AREA', 110 * 0.09290304]);
  expect(fields).toContainEqual(['instance:ROOM_HEIGHT', 3.5]);
  expect(fields).toContainEqual(['instance:ROOM_FINISH_FLOOR', 'Terrazzo']);
  expect(fields).toContainEqual(['instance:ROOM_NUMBER_OF_PEOPLE_PARAM', 4]);
  expect(fields).toContainEqual(['instance:FLOOR_PARAM_IS_STRUCTURAL', false]);
  expect(fields).toContainEqual(['shared:' + sha(sharedNumber).slice(0, 8), 0.75]);
  // Removed value stays in the modified event but has no "new value" question.
  expect(fields.some(([field]) => field === 'instance:HOST_VOLUME_COMPUTED')).toBe(false);
  const json = JSON.stringify(diff);
  expect(json).not.toMatch(/private|stable-|Facilities|example\.com|Shared [AB]|aaaaaaaa-bbbb|ffffffff-1111/);
  expect(json).not.toContain('Polished   Concrete');
  expect(diff.candidates.some(c => c.kind === 'change-count' && c.answer === 3)).toBe(true);
});

it('keeps explicit zero distinct from missing and ignores normalized or raw-only text changes', () => {
  const zeroInput = revisions('zero-missing');
  const zero = buildChangePairs(zeroInput.a, zeroInput.b, 'group');
  const room = zero.events.find(e => e.category === '房间')!;
  expect(room.changedFields).toContainEqual({ field: 'instance:ROOM_NUMBER_OF_PEOPLE_PARAM', before: 0, after: null });
  expect(zero.candidates.filter(c => c.kind === 'change-field').map(c => (c.evidence as any).delta.field))
    .not.toContain('instance:ROOM_NUMBER_OF_PEOPLE_PARAM');
  // Whitespace-only raw difference normalizes to the same candidate text; the department change is raw-only.
  const rawOnly = revisions();
  const rawDiff = buildChangePairs(rawOnly.a, rawOnly.b, 'group');
  expect(rawDiff.events).toHaveLength(3); // room2 with "  Concrete  " vs "Concrete" remains unchanged after normalization.
  expect(rawDiff.events.find(e => e.category === '房间')!.changedFields.map(f => f.field)).not.toContain('instance:ROOM_DEPARTMENT');
  expect(JSON.stringify(rawDiff)).not.toContain('Facilities');
});

it('packages diff-revisions candidates (numeric, boolean, text, impact, count) through package -> curate -> check-curated', () => {
  const { a, b } = revisions();
  const diff = buildChangePairs(a, b, 'P-change-pkg');

  const root = mkdtempSync(join(tmpdir(), 'bimdown-change-pkg-'));
  roots.push(root);
  const reviewDir = join(root, 'diff-review');
  const pkgDir = join(root, 'frozen');
  const curatedDir = join(root, 'curated');
  mkdirSync(reviewDir);
  mkdirSync(pkgDir);

  // Include a synthetic change-impact candidate alongside real diff candidates to cover all 4 kinds
  const allCandidates = [
    ...diff.candidates,
    {
      kind: 'change-impact' as const,
      evidence: { object: 'E1', kind: 'modified', impactedChildren: ['E2', 'E3'] },
      question: '对象 E1 发生 modified 变更时，受影响的宿主子对象共有几个？',
      answer: 2,
    },
  ];
  writeFileSync(join(reviewDir, 'manifest.json'), JSON.stringify({ ...diff.manifest, candidates: allCandidates.length }, null, 2));
  writeFileSync(join(reviewDir, 'candidates.jsonl'), allCandidates.map(c => JSON.stringify(c)).join('\n') + '\n');

  // Legacy prompt stays unchanged; change kinds append change tool catalog
  expect(projectMessages({ kind: 'attribute', question: 'Q', evidence: { value: 1 } }, 'pal-qra')[0].content)
    .toBe(SYSTEM_PROMPTS['pal-qra']);
  const changePrompt = projectMessages(allCandidates[0], 'pal-qra')[0].content;
  expect(changePrompt).toContain('read_change_kind@1');
  expect(changePrompt.startsWith(SYSTEM_PROMPTS['pal-qra'])).toBe(true);

  const packaged = packageProjectDataset([reviewDir], { allowPending: true });
  expect(packaged.manifest.emitted).toBe(allCandidates.length);
  expect(packaged.manifest.byKind['change-kind']).toBeGreaterThan(0);
  expect(packaged.manifest.byKind['change-field']).toBeGreaterThan(0);
  expect(packaged.manifest.byKind['change-count']).toBeGreaterThan(0);
  expect(packaged.manifest.byKind['change-impact']).toBe(1);
  // Boolean change-field answer is preserved in RLVR reference
  expect(packaged.rlvr['dev-unapproved'].some(r => r.kind === 'change-field' && r.reference.answer === false)).toBe(true);

  const files: Record<string, string> = {};
  const emit = (name: string, rows: unknown[]) => {
    if (!rows.length) return;
    const text = rows.map(r => JSON.stringify(r)).join('\n') + '\n';
    writeFileSync(join(pkgDir, name), text);
    files[name] = sha(text);
  };
  for (const split of Object.keys(packaged.splits) as DatasetSplit[]) {
    for (const view of ['text-qa', 'text-qra', 'pal-qra'] as PackageView[]) {
      emit(`${split}.${view}.jsonl`, packaged.splits[split][view]);
    }
    emit(`${split}.preference.jsonl`, packaged.preference[split]);
    emit(`${split}.rlvr.jsonl`, packaged.rlvr[split]);
  }
  writeFileSync(join(pkgDir, 'manifest.json'), JSON.stringify({ ...packaged.manifest, files }, null, 2));

  curateProject(pkgDir, curatedDir, 'dev-unapproved', 100);
  const readiness = checkCuratedDataset(curatedDir, { maxTokens: 4096 });
  expect(readiness.ok).toBe(true);
  expect(readiness.issues).toEqual([]);
  expect(readiness.selectedTasks).toBe(allCandidates.length);
  expect(readiness.dpoPairs).toBeGreaterThan(0);
});
