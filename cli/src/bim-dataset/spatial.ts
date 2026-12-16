import { objectId, type ObjectRef } from '../engineering/model-catalog.js';
import type { Candidate } from './project.js';

export type SourceNode = { ref: ObjectRef; alias: string; level?: string };
type Side = { status: string; room?: string };
type Opening = { kind: 'opening'; object: string; category: '门' | '窗'; phase: string; from: Side; to: Side };
export type Boundary = { kind: 'boundary'; room: string; wall: string };
export type Adjacency = { kind: 'adjacency'; phase: string; door: string; rooms: [string, string] };
export type SpatialRecord = Opening | Boundary | Adjacency;

export function buildSpatialGraphCandidates(
  records: SpatialRecord[],
  sources: Map<string, SourceNode>,
  candidates: Candidate[],
) {
  const rooms = new Map<string, string[]>();
  const neighbors = new Map<string, Adjacency[]>();
  for (const row of records) {
    if (row.kind === 'boundary') {
      if (!rooms.has(row.room)) rooms.set(row.room, []);
      rooms.get(row.room)!.push(row.wall);
    }
    if (row.kind !== 'adjacency') continue;
    for (const room of row.rooms) {
      const key = row.phase + '/' + room;
      if (!neighbors.has(key)) neighbors.set(key, []);
      neighbors.get(key)!.push(row);
    }
  }
  const unavailableBoundaries = [...sources.values()].filter(n => n.ref.table === 'space' && !rooms.has(n.alias)).length;
  for (const [room, walls] of rooms) candidates.push({ kind: 'boundary-count', evidence: { room, walls },
    question: '所列记录中，房间 ' + room + ' 的边界引用了几个不同的墙对象？', answer: walls.length });
  for (const [key, edges] of neighbors) {
    const [phase, room] = key.split('/');
    const prefix = phase === 'unphased' ? '' : phase + ' 阶段，';
    const others = new Set(edges.flatMap(edge => edge.rooms).filter(id => id !== room));
    candidates.push({ kind: 'neighbor-count', evidence: { edges },
      question: prefix + '按所列门的两侧绑定，' + room + ' 与几个不同的房间直接相邻？', answer: others.size });
    // One simple two-edge walk per middle room. Parallel doors alone cannot supply a third room.
    if (others.size < 2) continue;
    const [start, end] = others;
    const first = edges.find(e => e.rooms.includes(start))!;
    const second = edges.find(e => e.rooms.includes(end))!;
    candidates.push({ kind: 'room-chain', evidence: { edges: [second, first] },
      question: prefix + '在所列无向邻接图中，从 ' + start + ' 依次沿门 ' +
        first.door + ' 和 ' + second.door + ' 对应的边，终点房间标识是什么？', answer: end });
  }
  return unavailableBoundaries;
}

const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const unbound = ['no-room', 'not-exported', 'missing-level-scope', 'ambiguous'];

function resolveSide(side: { status: string; object?: ObjectRef; revitUniqueId?: string },
  sources: Map<string, SourceNode>, byRef: Map<string, string>): Side {
  if (unbound.includes(side?.status) && !side.object) return { status: side.status };
  if (side?.status !== 'bound' || !nonempty(side.revitUniqueId) || side.object?.table !== 'space' ||
      !nonempty(side.object.scope) || !nonempty(side.object.id) || side.object.scope === 'global')
    throw new Error('无效的门窗房间端点');
  const room = sources.get(side.revitUniqueId);
  const expectedUid = byRef.get(objectId(side.object));
  if (expectedUid && expectedUid !== side.revitUniqueId) throw new Error('房间端点与作用域不一致');
  if (!room) return { status: 'outside-context' };
  if (objectId(room.ref) !== objectId(side.object)) throw new Error('房间端点与作用域不一致');
  return { status: 'bound', room: room.alias };
}

/** Keep phase-local room topology separate from unphased finish boundary observations. */
export function spatialEvidence(raw: string | undefined, revision: string, sources: Map<string, SourceNode>) {
  const records: SpatialRecord[] = [];
  const geometryInputs = {
    hostXY: false,
    footprints: new Set<string>(),
    elevations: new Map<string, number>(),
    buildings: new Map<string, string | 'ambiguous'>(),
    phases: new Map<string, string>(),
  };
  const candidates: Candidate[] = [];
  const phases = new Map<string, string>();
  const buildings = new Map<string, string>();
  const byRef = new Map([...sources].map(([uid, node]) => [objectId(node.ref), uid]));
  const seen = new Set<string>();
  const diagnostics = { missingOpeningEvidence: 0, unavailableBoundaries: 0, unresolvedBoundaryTargets: 0,
    unboundSides: 0, sameRoomDoors: 0 };
  const expected = [...sources.values()].filter(n => ['door', 'window'].includes(n.ref.table));
  const withPhases = new Set<string>();
  if (raw !== undefined) {
    const data = JSON.parse(raw);
    if (data?.version !== 1 || data.modelRevision !== revision || !Array.isArray(data.observations))
      throw new Error('空间证据版本或结构不一致');
    geometryInputs.hostXY = data.planarFrame === 'revit-host-internal-xy';
    for (const observation of data.observations) {
      const ref = observation?.object;
      if (!['door', 'window', 'space', 'level'].includes(ref?.table)) continue;
      const uid = observation.revitUniqueId;
      const node = sources.get(uid);
      const expectedUid = byRef.get(objectId(ref));
      if (!node && !expectedUid) continue;
      if (!node || expectedUid !== uid || seen.has(uid)) throw new Error('空间观测重复或来源绑定不一致');
      seen.add(uid);
      if (ref.table === 'level') {
        const z = observation.modelFacts?.projectElevationM;
        if (ref.scope === 'global' && Number.isFinite(z)) geometryInputs.elevations.set(node.alias, z);
        if (ref.scope === 'global') {
          if (observation.modelFacts?.buildingAmbiguous === true) {
            geometryInputs.buildings.set(node.alias, 'ambiguous');
          } else if (nonempty(observation.modelFacts?.buildingId)) {
            const bKey = observation.modelFacts.buildingId;
            if (!buildings.has(bKey)) buildings.set(bKey, 'B' + (buildings.size + 1));
            geometryInputs.buildings.set(node.alias, buildings.get(bKey)!);
          }
        }
        continue;
      }
      if (ref.table === 'space') {
        const facts = observation.modelFacts;
        if (ref.scope === 'global' || facts?.footprintPath !== ref.scope + '/space.geojson') continue;
        geometryInputs.footprints.add(node.alias);
        if (nonempty(facts.phaseRevitUniqueId)) {
          if (!phases.has(facts.phaseRevitUniqueId)) phases.set(facts.phaseRevitUniqueId, 'P' + (phases.size + 1));
          geometryInputs.phases.set(node.alias, phases.get(facts.phaseRevitUniqueId)!);
        }
        if (!Array.isArray(facts.boundaryRevitUniqueIds)) continue;
        for (const id of new Set<unknown>(facts.boundaryRevitUniqueIds)) {
          if (!nonempty(id)) throw new Error('无效的房间边界标识');
          const target = sources.get(id);
          if (!target) { diagnostics.unresolvedBoundaryTargets++; continue; }
          if (['wall', 'structure_wall', 'curtain_wall'].includes(target.ref.table))
            records.push({ kind: 'boundary', room: node.alias, wall: target.alias });
        }
        continue;
      }
      const relation = observation.qto?.roomRelation;
      if (!relation || (relation.status === 'no-applicable-phase' && Array.isArray(relation.phases) &&
          !relation.phases.length)) continue;
      if (relation.status !== 'unreviewed' || !Array.isArray(relation.phases))
        throw new Error('门窗房间观测格式无效');
      const local = new Set<string>();
      for (const item of relation.phases) {
        const key = item.phaseRevitUniqueId;
        if (!nonempty(key) || local.has(key) || !['New', 'Existing', 'Temporary'].includes(item.doorPhaseStatus))
          throw new Error('门窗阶段重复或无效');
        local.add(key);
        withPhases.add(uid);
        if (!phases.has(key)) phases.set(key, 'P' + (phases.size + 1));
        const phase = phases.get(key)!;
        const from = resolveSide(item.from, sources, byRef), to = resolveSide(item.to, sources, byRef);
        const opening: Opening = { kind: 'opening', phase, object: node.alias,
          category: ref.table === 'door' ? '门' : '窗', from, to };
        records.push(opening);
        for (const [label, side] of [['FromRoom', from], ['ToRoom', to]] as const) {
          if (!side.room) diagnostics.unboundSides++;
          candidates.push({ kind: side.room ? 'room-side' : 'missing-room', evidence: opening,
            question: phase + ' 阶段，' + node.alias + ' 的 ' + label + ' 对应哪个房间？无法绑定时回答状态码。',
            answer: side.room ?? side.status });
        }
        if (ref.table !== 'door' || !from.room || !to.room) continue;
        if (from.room === to.room) { diagnostics.sameRoomDoors++; continue; }
        records.push({ kind: 'adjacency', phase, door: node.alias, rooms: [from.room, to.room] });
      }
    }
  }
  diagnostics.missingOpeningEvidence = expected.length - withPhases.size;
  diagnostics.unavailableBoundaries = buildSpatialGraphCandidates(records, sources, candidates);
  return { records, candidates, geometryInputs, summary: { status: raw === undefined ? 'missing' : 'observations',
    phases: phases.size, openings: records.filter(r => r.kind === 'opening').length,
    doorPairs: records.filter(r => r.kind === 'adjacency').length,
    boundaryWalls: records.filter(r => r.kind === 'boundary').length, ...diagnostics } };
}
