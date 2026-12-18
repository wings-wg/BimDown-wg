import { routeCandidates, type Network } from './routes.js';
import { syntheticLayout } from './layout.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixtureIfc } from '../ifc-import/fixture.test-util.js';
import { buildProjectCandidates } from './project.js';
import { auditProjectReview } from './audit.js';

export function syntheticRoom(index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= 512) throw Error('房间索引超出范围');
  const x = 4200 + (index % 32) * 125;
  const y = 3200 + ((index * 7) % 16) * 150 + Math.floor(index / 32) * 25;
  const width = 800 + (index % 7) * 50;
  const thickness = 160 + (index % 5) * 20;
  const inset = thickness / 2;
  const text = fixtureIfc({
    walls: [
      { from: [0,0], to: [x,0], thickness },
      { from: [x,0], to: [x,y], thickness },
      { from: [x,y], to: [0,y], thickness },
      { from: [0,y], to: [0,0], thickness },
    ],
    doors: [{ wall: 0, at: x / 2, width, height: 2100 }],
    spaces: [{ footprintOnly: true, name: 'Room', number: '101', x0: inset, y0: inset, x1: x-inset, y1: y-inset }],
    slab: { x0: -inset, y0: -inset, x1: x+inset, y1: y+inset, thickness: 180 },
  });
  return { text, reference: { index, axisWidthMm: x, axisDepthMm: y, wallThicknessMm: thickness,
    nominalDoorWidthMm: width, footprintM2: (x-thickness)*(y-thickness)/1e6 } };
}

export async function generateSyntheticIfc(output: string, count: number, layout = false) {
  if (!Number.isInteger(count) || count < 1 || count > 512) throw Error('模型数量须为 1–512');
  const W = await import('web-ifc');
  const { importIfc } = await import('../ifc-import/index.js');
  const api = new W.IfcAPI();
  await api.Init();
  api.SetLogLevel(W.LogLevel.LOG_LEVEL_OFF);
  mkdirSync(output);
  const group = layout ? 'synthetic-layout-v1' : 'synthetic-rectangular-room-v1';
  const models = [];
  for (let i = 0; i < count; i++) {
    const { text, reference } = layout ? syntheticLayout(i) : syntheticRoom(i);
    const id = 'case-' + String(i).padStart(3, '0');
    const dir = join(output, id);
    mkdirSync(dir);
    writeFileSync(join(dir, 'source.ifc'), text);
    const { files } = importIfc(api, new TextEncoder().encode(text), { fileName: 'source.ifc' });
    const project = join(dir, 'project');
    for (const [path, content] of Object.entries(files)) {
      const file = join(project, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    const result = buildProjectCandidates(project, group);
    const areas = result.candidates.filter(c => c.kind === 'footprint-area');
    const widths = result.candidates.filter(c => c.kind === 'conversion' &&
      (c.evidence as { key?: string }).key === 'IFC_NOMINAL_WIDTH');
    function check(label: string, actual: unknown[], expected: number[]) {
      const sorted = actual.map(v => typeof v === 'number' ? v : NaN).sort((a,b) => a-b);
      if (sorted.length !== expected.length || [...expected].sort((a,b) => a-b).some((v,k) =>
          !Number.isFinite(sorted[k]) || Math.abs(v-sorted[k]) > 1e-6))
        throw Error(id + ' ' + label + ' 与生成参数不一致 ' + JSON.stringify({ sorted, expected }));
    }
    check('面积', areas.map(c => c.answer), 'footprintsM2' in reference ? reference.footprintsM2 : [reference.footprintM2]);
    check('门名义宽度', widths.map(c => c.answer), 'doorWidthsMm' in reference ? reference.doorWidthsMm : [reference.nominalDoorWidthMm]);
    if ('neighbors' in reference) {
      // Bind by position in the generated local frame, never by importer row order.
      const rooms = new Map<string, number>();
      for (const record of result.geometry) {
        if (record.kind !== 'footprint') continue;
        const { room, ringsM, elevationM } = record.footprint;
        const corner = [Math.min(...ringsM[0].map(p => p[0])), Math.min(...ringsM[0].map(p => p[1])), elevationM];
        const k = reference.originsMm.findIndex(origin => origin.every((v, axis) => {
          const actual = corner[axis];
          return actual !== null && Math.abs(v - actual * 1000) < 0.001;
        }));
        if (k < 0 || rooms.has(room)) throw Error(id + ' 房间位置无法匹配');
        rooms.set(room, k);
        check('逐房间面积', [record.areaM2], [reference.footprintsM2[k]]);
      }
      if (new Set(rooms.values()).size !== reference.neighbors.length) throw Error(id + ' 房间位置不唯一');
      const expected = new Map(reference.doorRooms.map((pair,k) => [pair.join('/'), reference.doorWidthsMm[k]]));
      const ground = new Set([...rooms].filter(([,k]) => reference.originsMm[k][2] === 0).map(([room]) => room));
      const graph: Network = { rooms: [...ground], doors: [], edges: [] };
      const visited = new Set<string>();
      for (const edge of result.spatial) {
        if (edge.kind !== 'adjacency') continue;
        const pair = edge.rooms.map(r => rooms.get(r)).sort((a,b) => a! - b!).join('/');
        const width = expected.get(pair);
        if (width === undefined || visited.has(edge.door)) throw Error(id + ' 门邻接对象不一致');
        check('逐门宽度', widths.filter(c => (c.evidence as { object: string }).object === edge.door)
          .map(c => c.answer), [width]);
        expected.delete(pair);
        visited.add(edge.door);
        if (edge.rooms.every(r => ground.has(r))) {
          graph.doors.push(edge.door);
          graph.edges.push({ door: edge.door, rooms: edge.rooms });
        }
      }
      if (expected.size) throw Error(id + ' 门邻接缺失');
      // Only the synthetic generator has verified all expected endpoints.
      for (const candidate of routeCandidates(graph, i)) {
        result.candidates.push(candidate);
        const counts = result.manifest.byKind;
        counts[candidate.kind] = (counts[candidate.kind] ?? 0) + 1;
      }
      result.manifest.candidates = result.candidates.length;
      const values = (kind: string) => result.candidates.filter(c => c.kind === kind).map(c => c.answer);
      check('邻接房间数', values('neighbor-count'), reference.neighbors.map(ns => ns.length));
      check('投影', values('projection-area'), reference.projectionsM2);
      check('边界墙数', values('boundary-count'), reference.neighbors.map(() => 4));
    }
    const review = join(dir, 'review');
    mkdirSync(review);
    writeFileSync(join(review, 'manifest.json'), JSON.stringify(result.manifest, null, 2));
    for (const key of ['graph', 'spatial', 'geometry', 'candidates'] as const)
      writeFileSync(join(review, key + '.jsonl'), result[key].map(row => JSON.stringify(row) + '\n').join(''));
    const audit = auditProjectReview(review);
    if (!audit.ok) throw Error(id + ' 候选审核失败');
    models.push({ id, ...reference, candidates: audit.candidates, digest: audit.candidatesDigest });
  }
  const summary = { version: 1, group, models, candidates: models.reduce((n,m) => n + m.candidates, 0) };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}
