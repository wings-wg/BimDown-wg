import { expect, it } from 'vitest';
import { spatialEvidence, type SourceNode } from './spatial.js';

const sources = new Map<string, SourceNode>([
  ['private-a', { alias: 'A', ref: { scope: 'lv1', table: 'space', id: 'same' } }],
  ['private-b', { alias: 'B', ref: { scope: 'lv2', table: 'space', id: 'same' } }],
  ['private-c', { alias: 'C', ref: { scope: 'lv3', table: 'space', id: 'same' } }],
  ['private-door', { alias: 'D', ref: { scope: 'lv1', table: 'door', id: '1' } }],
  ['private-door2', { alias: 'D2', ref: { scope: 'lv1', table: 'door', id: '2' } }],
  ['private-window', { alias: 'W', ref: { scope: 'lv1', table: 'window', id: '1' } }],
  ['private-wall', { alias: 'T', ref: { scope: 'lv1', table: 'wall', id: '1' } }],
]);
const source = (key: string) => ({ revitUniqueId: 'private-' + key, object: sources.get('private-' + key)!.ref });
const side = (key: string) => key ? { status: 'bound', ...source(key), name: 'private-room' } : { status: 'no-room' };
const phase = (id: string, from: string, to: string) => ({
  phaseRevitUniqueId: 'private-' + id, doorPhaseStatus: 'Existing', from: side(from), to: side(to),
});
const opening = (key: string, ...phases: object[]) =>
  ({ ...source(key), qto: { roomRelation: { status: 'unreviewed', phases } } });
const build = (...observations: object[]) => spatialEvidence(
  JSON.stringify({ version: 1, modelRevision: 'r', observations }), 'r', sources);

it('keeps phase-specific room pairs, parallel doors and scoped IDs without leaking source identities', () => {
  const result = build(opening('door', phase('x', 'a', 'b'), phase('y', 'a', 'c')),
    opening('door2', phase('x', 'b', 'a')), opening('window', phase('x', 'a', 'c')));
  expect(result.summary).toMatchObject({ phases: 2, openings: 4, doorPairs: 3, missingOpeningEvidence: 0 });
  expect(result.records.filter(r => r.kind === 'adjacency')).toEqual([
    { kind: 'adjacency', phase: 'P1', door: 'D', rooms: ['A', 'B'] },
    { kind: 'adjacency', phase: 'P2', door: 'D', rooms: ['A', 'C'] },
    { kind: 'adjacency', phase: 'P1', door: 'D2', rooms: ['B', 'A'] },
  ]);
  expect(result.candidates.filter(c => c.kind === 'neighbor-count').map(c => c.answer)).toEqual([1, 1, 1, 1]);
  expect(result.candidates.some(c => c.kind === 'room-chain')).toBe(false);
  expect(JSON.stringify(result)).not.toContain('private');
});

it('follows two same-phase door edges even when both FromRoom endpoints are the middle room', () => {
  const result = build(opening('door', phase('x', 'b', 'a')), opening('door2', phase('x', 'b', 'c')));
  expect(result.candidates.filter(c => c.kind === 'room-chain').map(c => c.answer)).toEqual(['C']);
});

it('does not connect same-room, one-sided, ambiguous or outside-context endpoints', () => {
  const absent = { ...side('b'), revitUniqueId: 'private-unknown', object: { scope: 'lv4', table: 'space', id: '4' } };
  const result = build(opening('door', phase('x', 'a', 'a'), phase('y', 'a', ''),
    { ...phase('z', 'a', 'b'), from: { status: 'ambiguous' }, to: absent }));
  expect(result.summary).toMatchObject({ sameRoomDoors: 1, unboundSides: 3, doorPairs: 0 });
  expect(result.candidates.filter(c => c.kind === 'missing-room').map(c => c.answer))
    .toEqual(['no-room', 'ambiguous', 'outside-context']);
  expect(result.candidates.some(c => c.kind === 'neighbor-count')).toBe(false);
});

it('deduplicates observed finish walls and ignores incomplete footprint extraction', () => {
  const modelFacts = { boundaryRevitUniqueIds: ['private-wall', 'private-wall', 'private-door', 'unresolved'] };
  const result = build({ ...source('a'), modelFacts: { ...modelFacts, footprintPath: 'lv1/space.geojson' } },
    { ...source('b'), modelFacts });
  expect(result.records).toEqual([{ kind: 'boundary', room: 'A', wall: 'T' }]);
  expect(result.summary).toMatchObject({ unavailableBoundaries: 2, unresolvedBoundaryTargets: 1 });
  expect(result.candidates.map(c => c.answer)).toEqual([1]);
});

it('rejects stale, duplicate and mismatched observations', () => {
  const p = phase('x', 'a', 'b');
  const d = opening('door', p);
  expect(() => spatialEvidence('{"version":1,"modelRevision":"old","observations":[]}', 'r', sources)).toThrow('版本');
  expect(() => build(d, d)).toThrow('重复');
  expect(() => build(opening('door', p, p))).toThrow('阶段');
  expect(() => build({ ...d, revitUniqueId: 'private-window' })).toThrow('来源');
  expect(() => build(opening('door', { ...p, to: { ...p.to, object: source('a').object } }))).toThrow('作用域');
  expect(spatialEvidence(undefined, 'r', sources).summary).toMatchObject({ status: 'missing', missingOpeningEvidence: 3 });
});
