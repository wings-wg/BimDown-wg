import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Point = [number, number];
type Room = Point[][];
type Member = { review: number; object: string; rooms: number };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

// One transform per layout preserves room positions and offsets of holes.
function signature(rooms: Room[], grid: number) {
  const variants: string[] = [];
  for (const swap of [false, true]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    let left = Infinity, bottom = Infinity;
    const transformed = rooms.map(room => room.map(ring => ring.map(([x, y]): Point => {
      const u = sx * (swap ? y : x), v = sy * (swap ? x : y);
      left = Math.min(left, u);
      bottom = Math.min(bottom, v);
      return [u, v];
    })));
    const polygons = transformed.map(room => {
      const rings = room.map(ring => {
        const points = ring.map(([x,y]) => [Math.round((x-left)/grid), Math.round((y-bottom)/grid)].join(','));
        const edges = points.slice(1).map((p,i) => [points[i], p].sort().join(':'));
        return sha(edges.sort().join(';'));
      });
      return sha(JSON.stringify([rings[0], rings.slice(1).sort()]));
    });
    variants.push(sha(polygons.sort().join(':')));
  }
  return variants.sort()[0];
}

export function auditGeometry(dirs: string[]) {
  if (!dirs.length) throw Error('需要审核目录');
  const buckets = new Map<string, { kind: 'room' | 'level'; gridM: number; digest: string; members: Member[] }>();
  function add(kind: 'room' | 'level', rooms: Room[], review: number, object: string) {
    for (const gridM of [0.001, 0.05]) {
      const digest = signature(rooms, gridM);
      const key = [kind, gridM, digest].join('/');
      if (!buckets.has(key)) buckets.set(key, { kind, gridM, digest, members: [] });
      buckets.get(key)!.members.push({ review, object, rooms: rooms.length });
    }
  }
  const reviews = dirs.map((dir, review) => {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    if (m.version !== 4 || !/^[a-f0-9]{64}$/.test(m.projectGroup) ||
        !['revit-host', 'ifc-import'].includes(m.source)) throw Error('审核清单无效');
    const raw = readFileSync(join(dir, 'geometry.jsonl'), 'utf8');
    const levels = new Map<string, Room[]>();
    const seen = new Set<string>();
    let unbound = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (row.kind !== 'footprint') continue;
      const { room, level, ringsM } = row.footprint;
      if (!/^E\d+$/.test(room) || seen.has(room) || (level !== null && !/^E\d+$/.test(level)) ||
          !Array.isArray(ringsM) || !ringsM.length || !ringsM.every(r => Array.isArray(r) && r.length >= 4 &&
            r.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) &&
            r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1])) throw Error('房间轮廓或局部编号无效');
      seen.add(room);
      add('room', [ringsM], review, room);
      if (level === null) { unbound++; continue; }
      if (!levels.has(level)) levels.set(level, []);
      levels.get(level)!.push(ringsM);
    }
    if (!seen.size || seen.size !== m.geometry?.footprints) throw Error('缺少可用轮廓或数量与清单不符');
    for (const [level, rooms] of levels) add('level', rooms, review, level);
    return { review, projectGroup: m.projectGroup, source: m.source, geometryDigest: sha(raw),
      footprints: seen.size, levels: levels.size, unbound };
  });
  const matches = [...buckets.values()].filter(b => b.members.length > 1).map(b => ({ ...b,
    crossGroup: new Set(b.members.map(item => reviews[item.review].projectGroup)).size > 1 }));
  return { version: 1, method: 'orthogonal-grid-edges@1', reviews, matches };
}
