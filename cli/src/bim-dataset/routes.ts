import type { Candidate } from './project.js';

export const routeKinds = ['door-distance', 'door-reachable', 'mandatory-door', 'room-components'] as const;
export type RouteKind = typeof routeKinds[number];
type Edge = { door: string; rooms: [string, string] };
export type Network = { rooms: string[]; doors: string[]; edges: Edge[] };
type Query = { graph: Network; start?: string; end?: string; door?: string };

export function validNetwork(value: unknown): value is Network {
  const g = value as Network;
  const id = (s: unknown) => typeof s === 'string' && /^E\d+$/.test(s);
  if (!Array.isArray(g?.rooms) || !g.rooms.length || !g.rooms.every(id) ||
      !Array.isArray(g.doors) || !g.doors.every(id) || !Array.isArray(g.edges) ||
      g.edges.length !== g.doors.length) return false;
  const ids = new Set([...g.rooms, ...g.doors]);
  if (ids.size !== g.rooms.length + g.doors.length) return false;
  const rooms = new Set(g.rooms), pending = new Set(g.doors);
  return g.edges.every(e => e && pending.delete(e.door) && Array.isArray(e.rooms) &&
    e.rooms.length === 2 && e.rooms[0] !== e.rooms[1] && e.rooms.every(r => rooms.has(r)));
}

// Runtime tool: breadth-first traversal preserves parallel doors and isolated vertices.
export function solveRoute(kind: RouteKind, q: Query) {
  const { graph, start, end, door } = q;
  if (!validNetwork(graph) || (kind !== 'door-distance' && (!door || !graph.doors.includes(door))))
    throw Error('invalid-network-or-door');
  const walk = (from: string, omit?: string) => {
    const distance = new Map([[from, 0]]);
    const queue = [from];
    for (const room of queue) for (const edge of graph.edges) {
      if (edge.door === omit || !edge.rooms.includes(room)) continue;
      const next = edge.rooms[0] === room ? edge.rooms[1] : edge.rooms[0];
      if (distance.has(next)) continue;
      distance.set(next, distance.get(room)! + 1);
      queue.push(next);
    }
    return distance;
  };
  if (kind === 'room-components') {
    const remaining = new Set(graph.rooms);
    const groups: string[] = [];
    for (const room of remaining) {
      const group = [...walk(room, door).keys()];
      groups.push(group.join('、'));
      for (const member of group) remaining.delete(member);
    }
    return { answer: groups.length, trace: [`移除门 ${door}，保留全部房间`, ...groups.map(g => '连通分量：' + g)] };
  }
  if (!start || !end || start === end || !graph.rooms.includes(start) || !graph.rooms.includes(end))
    throw Error('invalid-room-pair');
  const base = walk(start);
  const distance = base.get(end);
  if (kind === 'door-distance') {
    if (distance === undefined) throw Error('no-path');
    const trace = Array.from({ length: distance + 1 }, (_,i) =>
      `从 ${start} 最少经过 ${i} 扇门到达：` + [...base].filter(([,d]) => d === i).map(([r]) => r).join('、'));
    return { answer: distance, trace };
  }
  if (kind === 'mandatory-door' && distance === undefined) throw Error('no-original-path');
  const reached = walk(start, door);
  const trace = [`原图从 ${start} 可达：${[...base.keys()].join('、')}`,
    `移除 ${door} 后可达：${[...reached.keys()].join('、')}`];
  const yes = kind === 'mandatory-door' ? !reached.has(end) : reached.has(end);
  return { answer: yes ? '是' : '否', trace };
}

// Reference labels use all-pairs minimum distances, independently of the execution tool.
export function routeCandidates(graph: Network, seed: number): Candidate[] {
  if (!validNetwork(graph) || graph.rooms.length > 32 || !graph.doors.length) throw Error('布局图无效');
  const { rooms, doors, edges } = graph;
  function distances(omit?: string) {
    const d = rooms.map(a => rooms.map(b => a === b ? 0 : Infinity));
    for (const edge of edges) if (edge.door !== omit) {
      const [a,b] = edge.rooms.map(r => rooms.indexOf(r));
      d[a][b] = d[b][a] = 1;
    }
    for (let k = 0; k < rooms.length; k++) for (const row of d)
      for (let j = 0; j < rooms.length; j++) row[j] = Math.min(row[j], row[k] + d[k][j]);
    return d;
  }
  const out: Candidate[] = [];
  const base = distances();
  const prefix = '仅按所列无向门邻接图，';
  for (const [i,door] of doors.entries()) {
    const cut = distances(door);
    const components = cut.filter((row,k) => row.findIndex(Number.isFinite) === k).length;
    out.push({ kind: 'room-components', evidence: { graph, door },
      question: prefix + `移除 ${door} 后有几个连通分量？孤立房间单独计数。`, answer: components });
    const a = (seed + i) % rooms.length;
    const b = (a + 1 + (seed + 2*i) % (rooms.length - 1)) % rooms.length;
    if (!Number.isFinite(base[a][b])) throw Error('布局初始图不连通');
    const start = rooms[a], end = rooms[b];
    const reachable = Number.isFinite(cut[a][b]);
    out.push({ kind: 'door-distance', evidence: { graph, start, end },
      question: prefix + `从 ${start} 到 ${end} 最少经过几扇门？`, answer: base[a][b] },
    { kind: 'door-reachable', evidence: { graph, start, end, door },
      question: prefix + `移除 ${door} 后，${start} 到 ${end} 是否仍有路径？回答是或否。`, answer: reachable ? '是' : '否' },
    { kind: 'mandatory-door', evidence: { graph, start, end, door },
      question: prefix + `从 ${start} 到 ${end} 的所有路径是否都经过 ${door}？回答是或否。`, answer: reachable ? '否' : '是' });
  }
  return out;
}
