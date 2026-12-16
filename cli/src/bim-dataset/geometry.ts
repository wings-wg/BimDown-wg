import { createHash } from 'node:crypto';
import { polygonArea } from '../area/index.js';
import { readPropertyPolygon, type ModelFeature } from '../area/property-room-evidence.js';
import { safeScopeSegment } from '../engineering/model-catalog.js';
import type { Candidate } from './project.js';
import type { SourceNode, spatialEvidence } from './spatial.js';

type Inputs = ReturnType<typeof spatialEvidence>['geometryInputs'];
type Point = [number, number];
type Footprint = { room: string; level: string | null; elevationM: number | null; approximation: string; ringsM: Point[][] };
type Measurement = { kind: 'footprint'; footprint: Footprint; areaM2: number } |
  { kind: 'projection'; lower: string; upper: string; areaM2: number; elevationDifferenceM: number } |
  { kind: 'diagnostic'; room: string; other?: string; reason: string };

const round = (n: number) => Number(n.toFixed(6));
const frame = 'revit-host-internal-xy';
const tolerance = 1e-6;

function features(text: string | undefined) {
  const index = new Map<string, ModelFeature>();
  if (text === undefined) return index;
  const collection = JSON.parse(text);
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features))
    throw new Error('房间轮廓文件格式无效');
  for (const feature of collection.features) {
    const id = feature?.properties?.id;
    if (feature?.type !== 'Feature' || typeof id !== 'string' || !id.trim() || index.has(id))
      throw new Error('房间轮廓标识缺失或重复');
    index.set(id, feature);
  }
  return index;
}

/** Recompute from the same translated coordinates that the candidate receives. */
function measure(ringsM: Point[][]) {
  const area = polygonArea(ringsM);
  const { polygon } = readPropertyPolygon({ type: 'Polygon', coordinates: ringsM }, 1);
  if (!Number.isFinite(area) || area < tolerance || Math.abs(polygon.getArea() - area) > tolerance)
    throw new Error('轮廓面积低于精度或复算不一致');
  return { polygon, area, box: polygon.getEnvelopeInternal() };
}

export function geometryEvidence(read: (name: string) => string | undefined, units: unknown,
  sources: Map<string, SourceNode>, input: Inputs) {
  const records: Measurement[] = [];
  const candidates: Candidate[] = [];
  const files = new Map<string, ReturnType<typeof features>>();
  const levels = new Map<string, string>();
  const digest = createHash('sha256');
  const scale = units === 'm' ? 1 : units === 'mm' ? 0.001 : null;
  const rooms: (ReturnType<typeof measure> & { footprint: Footprint & { elevationM: number } })[] = [];
  const diagnostics: Record<string, number> = {};
  const skip = (room: string, reason: string, other?: string) => {
    diagnostics[reason] = (diagnostics[reason] ?? 0) + 1;
    records.push({ kind: 'diagnostic', room, reason, other });
  };
  for (const { ref, alias } of sources.values()) {
    if (ref.table === 'level' && ref.scope === 'global') levels.set(ref.id, alias);
  }
  let origin: Point | undefined;
  let spaces = 0, footprints = 0, positive = 0, zero = 0;
  for (const { ref, alias: room, level } of sources.values()) {
    if (ref.table !== 'space') continue;
    spaces++;
    if (!input.footprints.has(room)) { skip(room, 'missing-footprint-reference'); continue; }
    if (!scale || !input.hostXY) { skip(room, 'unsupported-unit-or-frame'); continue; }
    if (!safeScopeSegment(ref.scope)) throw new Error('房间目录无效');
    if (!files.has(ref.scope)) {
      const raw = read(ref.scope + '/space.geojson');
      digest.update(JSON.stringify([ref.scope, raw ?? null]));
      files.set(ref.scope, features(raw));
    }
    const feature = files.get(ref.scope)!.get(ref.id);
    if (!feature) { skip(room, 'missing-feature'); continue; }
    const props = feature.properties;
    const approximation = props?.boundary_approximation;
    if (props?.frame !== frame || props.boundary_basis !== 'revit-room-finish' ||
        (approximation !== 'linear' && approximation !== 'revit-curve-tessellation')) {
      skip(room, 'incompatible-boundary'); continue;
    }
    const levelBound = level && levels.get(ref.scope) === level ? level : null;
    const elevationM = levelBound ? input.elevations.get(levelBound) ?? null : null;
    try {
      const geometry = feature.geometry as { type: string; coordinates: Point[][] };
      if (geometry?.type !== 'Polygon') throw new Error('Expected Polygon');
      polygonArea(geometry.coordinates); // Reject open rings or non-XY inputs before conversion.
      const base = origin ?? geometry.coordinates[0][0];
      const ringsM = geometry.coordinates.map(ring => ring.map(([x, y]): Point =>
        [Number(((x - base[0]) * scale).toFixed(9)), Number(((y - base[1]) * scale).toFixed(9))]));
      const result = measure(ringsM);
      origin ??= base;
      const footprint = { room, level: levelBound, elevationM, approximation, ringsM };
      const areaM2 = round(result.area);
      footprints++;
      records.push({ kind: 'footprint', footprint, areaM2 });
      candidates.push({ kind: 'footprint-area', evidence: { room, approximation, ringsM },
        question: room + ' 的完成面轮廓以米为单位，第一环为外环，其余为孔洞。水平投影面积是多少平方米？保留六位小数。',
        answer: areaM2 });
      if (elevationM === null) skip(room, 'missing-level-datum');
      else rooms.push({ ...result, footprint: { ...footprint, elevationM } });
    } catch { skip(room, 'invalid-polygon'); }
  }

  // Sweep overlapping XY envelopes only. No inference about adjacent storeys or construction phases.
  rooms.sort((a, b) => a.box.getMinX() - b.box.getMinX());
  const zeroExamples = new Set<string>();
  for (let i = 0; i < rooms.length; i++) {
    const a = rooms[i];
    for (let j = i + 1; j < rooms.length; j++) {
      const b = rooms[j];
      if (b.box.getMinX() > a.box.getMaxX()) break;
      if (a.box.getMaxY() < b.box.getMinY() || b.box.getMaxY() < a.box.getMinY() ||
          a.footprint.level === b.footprint.level) continue;
      const [low, high] = a.footprint.elevationM < b.footprint.elevationM ? [a, b] : [b, a];
      const lower = low.footprint.room, upper = high.footprint.room;
      const dz = high.footprint.elevationM - low.footprint.elevationM;
      if (dz <= tolerance) { skip(lower, 'indistinguishable-elevations', upper); continue; }
      let area: number;
      try { area = low.polygon.intersection(high.polygon).getArea(); }
      catch { skip(lower, 'intersection-failed', upper); continue; }
      if (!Number.isFinite(area) || area < 0 || area > Math.min(low.area, high.area) + tolerance ||
          (area > 0 && area < tolerance)) {
        skip(lower, 'intersection-out-of-range', upper); continue;
      }
      const areaM2 = round(area);
      records.push({ kind: 'projection', lower, upper, areaM2, elevationDifferenceM: round(dz) });
      if (area === 0) {
        zero++;
        if (zeroExamples.has(upper)) continue;
        zeroExamples.add(upper);
      } else positive++;
      candidates.push({ kind: 'projection-area', evidence: { footprints: [low.footprint, high.footprint] },
        question: lower + ' 与 ' + upper + ' 的完成面轮廓使用同一局部米制坐标，首环外其余为孔洞。水平投影交集面积是多少平方米？保留六位小数。',
        answer: areaM2 });
      if (area > 0) {
        const pair = [low, high].map(({ footprint: f }) => ({ room: f.room, projectElevationM: f.elevationM }));
        if (i % 2 === 0) pair.reverse();
        candidates.push({ kind: 'higher-level', evidence: { pair, projectedIntersectionM2: areaM2 },
          question: '这两个投影重叠的房间中，哪个房间的所属标高更高？回答房间标识。', answer: upper });
      }
    }
  }
  return { records, candidates, summary: { method: 'revit-room-finish-xy@1', spaces, footprints,
    withElevation: rooms.length, positive, zero, diagnostics, geoJsonSha256: files.size ? digest.digest('hex') : null } };
}
