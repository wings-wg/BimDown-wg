import { applyQuantityEvidence } from './quantity-evidence.js';
import { parseCsvText } from '../utils/csv-text.js';
import type {
  Polygon2D,
  QtoElementRecord,
  QtoElementTable,
  QtoLengthUnit,
  QtoModelSnapshot,
  QtoOpeningRecord,
  QtoOpeningTable,
  QtoTypeLayer,
  SourcedNumber,
} from './types.js';

export const QTO_ELEMENT_TABLES: readonly QtoElementTable[] = [
  'wall',
  'structure_wall',
  'slab',
  'structure_slab',
  'structure_column',
  'beam',
  'space',
  'pipe',
  'duct',
  'cable_tray',
  'conduit',
  'equipment',
  'terminal',
  'mep_node',
  'foundation',
  'column',
];

export const QTO_OPENING_TABLES: readonly QtoOpeningTable[] = ['door', 'window', 'opening'];

const TYPE_PATHS = [
  'types/wall_type.csv',
  'types/slab_type.csv',
  'types/beam_type.csv',
  'types/column_type.csv',
  'types/door_type.csv',
  'types/window_type.csv',
  'types/type_layer.csv',
] as const;

export const QTO_TYPE_FILES = TYPE_PATHS.flatMap(path => [path, path.replace('types/', 'global/')]);

function parseNum(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function makeSourced(
  raw: unknown,
  unit: QtoLengthUnit,
  provenance: 'observed' | 'derived' | 'confirmed',
  sourceRef: string,
): SourcedNumber | undefined {
  const value = parseNum(raw);
  if (value === undefined) return undefined;
  return { value, unit, provenance, sourceRef };
}

function lineLength(coords: readonly number[][]): number {
  let sum = 0;
  for (let i = 1; i < coords.length; i++) {
    const dx = coords[i][0] - coords[i - 1][0];
    const dy = coords[i][1] - coords[i - 1][1];
    const dz = (coords[i][2] ?? 0) - (coords[i - 1][2] ?? 0);
    sum += Math.hypot(dx, dy, dz);
  }
  return sum;
}

interface GeoFeatureLite {
  id?: string | number;
  properties?: Record<string, unknown>;
  geometry?: { type?: string; coordinates?: unknown };
}

function parseGeoJsonMap(text: string | undefined): Map<string, GeoFeatureLite> {
  const map = new Map<string, GeoFeatureLite>();
  if (!text) return map;
  try {
    const fc = JSON.parse(text) as { features?: GeoFeatureLite[] };
    for (const f of fc.features ?? []) {
      const id =
        typeof f.properties?.id === 'string'
          ? f.properties.id
          : f.id !== undefined
            ? String(f.id)
            : undefined;
      if (id) map.set(id, f);
    }
  } catch {
    // Malformed geojson surfaces as missing geometry in C2
  }
  return map;
}

function extractPolygon(
  feature: GeoFeatureLite | undefined,
  unit: QtoLengthUnit,
  sourceRef: string,
): Polygon2D | undefined {
  if (!feature?.geometry || feature.geometry.type !== 'Polygon') return undefined;
  const rings = feature.geometry.coordinates as [number, number][][];
  if (!Array.isArray(rings) || !rings.length || !Array.isArray(rings[0])) return undefined;
  return {
    outer: rings[0].map(([x, y]) => [Number(x), Number(y)] as [number, number]),
    holes: rings.slice(1).map(ring => ring.map(([x, y]) => [Number(x), Number(y)] as [number, number])),
    unit,
    provenance: 'observed',
    sourceRef,
  };
}

function extractLineCoords(feature: GeoFeatureLite | undefined): number[][] | undefined {
  if (!feature?.geometry || feature.geometry.type !== 'LineString') return undefined;
  const coords = feature.geometry.coordinates as number[][];
  if (!Array.isArray(coords) || coords.length < 2) return undefined;
  return coords;
}

function extractPointCoords(feature: GeoFeatureLite | undefined): [number, number] | undefined {
  if (!feature?.geometry || feature.geometry.type !== 'Point') return undefined;
  const c = feature.geometry.coordinates as number[];
  if (!Array.isArray(c) || c.length < 2) return undefined;
  const x = Number(c[0]);
  const y = Number(c[1]);
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : undefined;
}

function parseProjectUnit(raw: unknown): QtoLengthUnit {
  if (raw === 'mm' || raw === 'ft' || raw === 'in' || raw === 'm') return raw;
  return 'm';
}

// ─── Pure 2D beam cut-length trimming (mirrors cli/src/duckdb/cut-length.ts without DuckDB) ───

type P2 = { x: number; y: number };
interface ColFootprint { center: P2; rot: number; hw: number; hh: number; round: boolean }
interface BeamSeg { id: string; start: P2; end: P2; hw: number }

function toLocal(fp: ColFootprint, p: P2): P2 {
  const dx = p.x - fp.center.x;
  const dy = p.y - fp.center.y;
  const c = Math.cos(-fp.rot);
  const s = Math.sin(-fp.rot);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

function lineInterval(fp: ColFootprint, a: P2, b: P2): [number, number] | null {
  const la = toLocal(fp, a);
  const lb = toLocal(fp, b);
  const dx = lb.x - la.x;
  const dy = lb.y - la.y;
  if (fp.round) {
    const r = fp.hw;
    const A = dx * dx + dy * dy;
    if (A < 1e-12) return null;
    const B = 2 * (la.x * dx + la.y * dy);
    const C = la.x * la.x + la.y * la.y - r * r;
    const disc = B * B - 4 * A * C;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    return [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  }
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [p, d, h] of [
    [la.x, dx, fp.hw],
    [la.y, dy, fp.hh],
  ] as const) {
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(p) > h) return null;
      continue;
    }
    let ta = (-h - p) / d;
    let tb = (h - p) / d;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

function trimAtColumns(start: P2, end: P2, columns: readonly ColFootprint[]): [number, number] {
  let t0 = 0;
  let t1 = 1;
  for (const fp of columns) {
    const reach = Math.max(fp.hw, fp.hh) * 1.5 + 0.01;
    const nearStart = Math.hypot(start.x - fp.center.x, start.y - fp.center.y) <= reach;
    const nearEnd = Math.hypot(end.x - fp.center.x, end.y - fp.center.y) <= reach;
    if (!nearStart && !nearEnd) continue;
    const iv = lineInterval(fp, start, end);
    if (!iv) continue;
    if (nearStart && iv[0] <= 1e-9 && iv[1] >= 0) t0 = Math.max(t0, iv[1]);
    if (nearEnd && iv[1] >= 1 - 1e-9 && iv[0] <= 1) t1 = Math.min(t1, iv[0]);
  }
  return t1 - t0 < 1e-3 ? [0, 1] : [t0, t1];
}

function trimAtBeams(id: string, start: P2, end: P2, beams: readonly BeamSeg[]): [number, number] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [0, 1];
  let t0 = 0;
  let t1 = 1;
  for (const other of beams) {
    if (other.id === id) continue;
    const odx = other.end.x - other.start.x;
    const ody = other.end.y - other.start.y;
    const olen = Math.hypot(odx, ody);
    if (olen < 1e-6) continue;
    const cross = dx * ody - dy * odx;
    const sinTheta = Math.abs(cross) / (len * olen);
    if (sinTheta < 1e-3) continue; // parallel
    const trimFrac = other.hw / (len * sinTheta);
    for (const [isStart, pt] of [
      [true, start],
      [false, end],
    ] as const) {
      const px = pt.x - other.start.x;
      const py = pt.y - other.start.y;
      const u = (px * odx + py * ody) / (olen * olen);
      if (u < -0.02 || u > 1.02) continue;
      const perpDist = Math.abs(px * ody - py * odx) / olen;
      if (perpDist <= other.hw + 0.02) {
        if (isStart) t0 = Math.max(t0, trimFrac);
        else t1 = Math.min(t1, 1 - trimFrac);
      }
    }
  }
  return t1 - t0 < 1e-3 ? [0, 1] : [t0, t1];
}

/**
 * Pure, platform-agnostic S1 snapshot builder shared by CLI and Web.
 * Supports:
 * - GeoJSON Feature properties `base_offset` / `top_offset` + next-level height derivation
 * - Full `types/*_type.csv` inheritance (wall, slab, beam, column, door, window)
 * - Compound `types/type_layer.csv` layer resolution and thickness summation
 * - In-memory `beam.cut_length` trimming against same-level columns and girders
 * Never silently substitutes default dimensions for missing fields.
 */
export function buildQtoSnapshotFromFiles(
  files: ReadonlyMap<string, string>,
  modelDigest: string,
): QtoModelSnapshot {
  const read = (path: string) => files.get(path);

  const metadataText = read('project_metadata.json');
  const metadata = metadataText ? (JSON.parse(metadataText) as Record<string, unknown>) : {};
  const projectUnit = parseProjectUnit(metadata.units);
  const modelVersion =
    typeof metadata.engineering_revision === 'string' && metadata.engineering_revision.trim()
      ? metadata.engineering_revision.trim()
      : typeof metadata.version === 'string' && metadata.version.trim()
        ? metadata.version.trim()
        : 'unversioned';

  const levelText = read('global/level.csv');
  const levels = levelText ? parseCsvText(levelText).rows : [];
  const levelElevations = new Map<string, number>();
  const sortedLevels = [...levels].sort((a, b) => (parseNum(a.elevation) ?? 0) - (parseNum(b.elevation) ?? 0));
  for (const lv of sortedLevels) {
    const elev = parseNum(lv.elevation);
    if (lv.id && elev !== undefined) levelElevations.set(lv.id, elev);
  }
  const scopes = sortedLevels.map(lv => lv.id).filter((id): id is string => Boolean(id?.trim()));
  const nextScopeMap = new Map<string, string>();
  for (let i = 0; i < scopes.length - 1; i++) {
    nextScopeMap.set(scopes[i], scopes[i + 1]);
  }

  const typePath = (path: string) => files.has(path) ? path : path.replace('types/', 'global/');
  const loadTypeMap = (path: string): Map<string, Record<string, string>> => {
    const map = new Map<string, Record<string, string>>();
    const text = read(path);
    if (!text) return map;
    for (const row of parseCsvText(text).rows) {
      if (row.id?.trim()) map.set(row.id.trim(), row);
    }
    return map;
  };

  const wallTypes = loadTypeMap(typePath('types/wall_type.csv'));
  const slabTypes = loadTypeMap(typePath('types/slab_type.csv'));
  const beamTypes = loadTypeMap(typePath('types/beam_type.csv'));
  const columnTypes = loadTypeMap(typePath('types/column_type.csv'));
  const doorTypes = loadTypeMap(typePath('types/door_type.csv'));
  const windowTypes = loadTypeMap(typePath('types/window_type.csv'));

  // Parse types/type_layer.csv grouped by type_id
  const layersByTypeId = new Map<string, QtoTypeLayer[]>();
  const typeLayerText = read(typePath('types/type_layer.csv'));
  if (typeLayerText) {
    const rows = parseCsvText(typeLayerText).rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const tid = r.type_id?.trim();
      const th = makeSourced(r.thickness, projectUnit, 'observed', `${typePath('types/type_layer.csv')}#row=${i + 2}:thickness`);
      if (!tid || !th || th.value <= 0) continue;
      const layer: QtoTypeLayer = {
        seq: parseNum(r.seq) ?? i + 1,
        function: r.function?.trim() || 'core',
        thickness: th,
        material: r.material?.trim() || undefined,
        name: r.name?.trim() || undefined,
      };
      const list = layersByTypeId.get(tid);
      if (list) list.push(layer);
      else layersByTypeId.set(tid, [layer]);
    }
    for (const list of layersByTypeId.values()) {
      list.sort((a, b) => a.seq - b.seq);
    }
  }

  const elements: QtoElementRecord[] = [];
  const openings: QtoOpeningRecord[] = [];
  const seenRefs = new Set<string>();
  const duplicateRefs: string[] = [];
  const hostIndex = new Map<string, string[]>();

  const registerRef = (ref: string) => {
    if (seenRefs.has(ref)) duplicateRefs.push(ref);
    else seenRefs.add(ref);
  };
  const addHost = (scope: string, id: string, ref: string) => {
    const key = `${scope}::${id}`;
    const list = hostIndex.get(key);
    if (list) list.push(ref);
    else hostIndex.set(key, [ref]);
  };

  // Track per-level column footprints and beam geometries for in-memory cut_length derivation
  const colFootprintsByScope = new Map<string, ColFootprint[]>();
  const beamGeomsByScope = new Map<string, { record: QtoElementRecord; seg: BeamSeg; fullLen: number; sourceRef: string }[]>();

  for (const scope of new Set([...scopes, 'global'])) {
    for (const table of QTO_ELEMENT_TABLES) {
      const csvPath = `${scope}/${table}.csv`;
      const csvText = read(csvPath);
      if (!csvText) continue;
      const geoPath = `${scope}/${table}.geojson`;
      const geoMap = parseGeoJsonMap(read(geoPath));
      const rows = parseCsvText(csvText).rows;

      for (let idx = 0; idx < rows.length; idx++) {
        const row = rows[idx];
        const id = row.id?.trim();
        if (!id) continue;
        const ref = `${scope}/${table}/${id}`;
        registerRef(ref);
        const baseScope = scope === 'global' ? row.base_level_id?.trim() : scope;
        const baseElev = baseScope ? levelElevations.get(baseScope) : undefined;
        const defaultTopScope = scope === 'global' ? undefined : nextScopeMap.get(scope);
        if (['wall', 'structure_wall', 'structure_slab', 'slab'].includes(table)) addHost(scope, id, ref);

        const typeId = row.type_id?.trim() || undefined;
        const typeRec =
          table === 'wall' || table === 'structure_wall'
            ? typeId ? wallTypes.get(typeId) : undefined
            : table === 'slab' || table === 'structure_slab'
              ? typeId ? slabTypes.get(typeId) : undefined
              : table === 'beam'
                ? typeId ? beamTypes.get(typeId) : undefined
                : table === 'structure_column' || table === 'column'
                  ? typeId ? columnTypes.get(typeId) : undefined
                  : undefined;

        const typeFile =
          table === 'wall' || table === 'structure_wall'
            ? 'types/wall_type.csv'
            : table === 'slab' || table === 'structure_slab'
              ? 'types/slab_type.csv'
              : table === 'beam'
                ? 'types/beam_type.csv'
                : 'types/column_type.csv';

        const rowRef = `${csvPath}#row=${idx + 2}`;
        const feature = geoMap.get(id);
        const lineCoords = extractLineCoords(feature);

        // Length: CSV observed first, else derived from GeoJSON LineString
        const lineLenVal = lineCoords ? lineLength(lineCoords) : undefined;
        const length =
          makeSourced(row.length, projectUnit, 'observed', `${rowRef}:length`) ??
          (lineLenVal && lineLenVal > 0
            ? { value: lineLenVal, unit: projectUnit, provenance: 'derived' as const, sourceRef: `${geoPath}#${id}` }
            : undefined);

        const cutLength = makeSourced(row.cut_length, projectUnit, 'derived', `${rowRef}:cut_length`);

        // Height: CSV observed first, else vertical_span derivation using top_level_id (or next level) + CSV/GeoJSON offsets
        let height = makeSourced(row.height, projectUnit, 'observed', `${rowRef}:height`);
        const isVerticalSpan = table === 'wall' || table === 'structure_wall' || table === 'structure_column' || table === 'column';
        if (!height && isVerticalSpan && baseElev !== undefined) {
          const explicitTop = row.top_level_id?.trim();
          const topScope = explicitTop || defaultTopScope;
          if (topScope && levelElevations.has(topScope)) {
            const baseOff = parseNum(row.base_offset) ?? parseNum(feature?.properties?.base_offset) ?? 0;
            const topOff = parseNum(row.top_offset) ?? parseNum(feature?.properties?.top_offset) ?? 0;
            const derivedH = levelElevations.get(topScope)! + topOff - (baseElev + baseOff);
            if (derivedH > 0) {
              height = {
                value: derivedH,
                unit: projectUnit,
                provenance: 'derived',
                sourceRef: `${rowRef}:vertical_span(${baseScope}..${topScope})`,
              };
            }
          }
        }

        // Layers & Thickness inheritance (element -> type -> sum of type_layer.csv)
        const layers = typeId ? layersByTypeId.get(typeId) : undefined;
        let thickness =
          makeSourced(row.thickness, projectUnit, 'observed', `${rowRef}:thickness`) ??
          (typeRec?.thickness
            ? makeSourced(typeRec.thickness, projectUnit, 'derived', `${typePath(typeFile)}#${typeId}:thickness`)
            : undefined);
        if (!thickness && layers?.length && (table === 'wall' || table === 'structure_wall' || table === 'slab' || table === 'structure_slab')) {
          const sumThick = layers.reduce((acc, l) => acc + l.thickness.value, 0);
          if (sumThick > 0) {
            thickness = {
              value: sumThick,
              unit: projectUnit,
              provenance: 'derived',
              sourceRef: `${typePath('types/type_layer.csv')}#${typeId}:sum(thickness)`,
            };
          }
        }

        // Structural section profile inheritance (element -> beam_type / column_type)
        const inheritNum = (field: string) =>
          makeSourced(row[field], projectUnit, 'observed', `${rowRef}:${field}`) ??
          (typeRec?.[field]
            ? makeSourced(typeRec[field], projectUnit, 'derived', `${typePath(typeFile)}#${typeId}:${field}`)
            : undefined);

        const sizeX = inheritNum('size_x');
        const sizeY = inheritNum('size_y');
        const flange = inheritNum('flange');
        const web = inheritNum('web');
        const sectionThickness =
          makeSourced(row.section_thickness, projectUnit, 'observed', `${rowRef}:section_thickness`) ??
          (table === 'beam' || table === 'structure_column'
            ? inheritNum('thickness')
            : undefined);
        const rootRadius = inheritNum('root_radius');
        const sectionShape = row.shape?.trim() || typeRec?.shape?.trim() || undefined;

        const record: QtoElementRecord = {
          ref,
          scope,
          table,
          id,
          typeId,
          baseScope,
          material: row.material?.trim() || typeRec?.material?.trim() || undefined,
          materialGrade: row.material_grade?.trim() || typeRec?.material_grade?.trim() || undefined,
          function: row.function?.trim() || typeRec?.function?.trim() || undefined,
          densityKgPerM3: row.density_kg_m3
            ? {
                value: Number(row.density_kg_m3),
                unit: 'kg',
                provenance: 'observed',
                sourceRef: `${rowRef}:density_kg_m3`,
              }
            : undefined,
          length,
          cutLength,
          height,
          thickness,
          sectionShape,
          sizeX,
          sizeY,
          flange,
          web,
          sectionThickness,
          rootRadius,
          polygon: extractPolygon(feature, projectUnit, `${geoPath}#${id}`),
          levelElevation:
            baseElev !== undefined
              ? {
                  value: baseElev + (parseNum(row.elevation_offset) ?? parseNum(feature?.properties?.elevation_offset) ?? 0),
                  unit: projectUnit,
                  provenance: 'observed',
                  sourceRef: `global/level.csv#${baseScope}:elevation`,
                }
              : undefined,
          topAttachId: row.top_attach_id?.trim() || undefined,
          name: row.name?.trim() || undefined,
          redundant:
            row.redundant?.trim().toLowerCase() === 'true' ||
            feature?.properties?.redundant === true ||
            undefined,
          skirtingDeductLength: makeSourced(
            row.skirting_deduct_length,
            projectUnit,
            'confirmed',
            `${rowRef}:skirting_deduct_length`,
          ),
          openingDeductAreaM2:
            parseNum(row.opening_deduct_area) !== undefined
              ? {
                  value: parseNum(row.opening_deduct_area)!,
                  unit: 'm2',
                  provenance: 'confirmed',
                  sourceRef: `${rowRef}:opening_deduct_area`,
                }
              : undefined,
          systemType: row.system_type?.trim() || row.system_id?.trim() || undefined,
          subType: row.kind?.trim() || row.fitting?.trim() || row.equipment_type?.trim() || row.terminal_type?.trim() || undefined,
          insulationThickness: makeSourced(
            row.insulation_thickness,
            projectUnit,
            'observed',
            `${rowRef}:insulation_thickness`,
          ),
          isFlexible: row.flexible?.trim().toLowerCase() === 'true' || undefined,
          layers,
        };

        elements.push(record);

        // Collect column footprint for beam cut-length trimming
        if (table === 'structure_column' && sizeX) {
          const pt = extractPointCoords(feature);
          if (pt) {
            const shape = (sectionShape ?? 'rect').toLowerCase();
            const round = shape === 'round' || shape === 'round_hollow';
            const hw = sizeX.value / 2;
            const hh = round ? hw : (sizeY?.value ?? sizeX.value) / 2;
            const rotDeg = parseNum(row.rotation) ?? parseNum(feature?.properties?.rotation) ?? 0;
            const fp: ColFootprint = {
              center: { x: pt[0], y: pt[1] },
              rot: (rotDeg * Math.PI) / 180,
              hw,
              hh,
              round,
            };
            const list = colFootprintsByScope.get(baseScope ?? scope);
            if (list) list.push(fp);
            else colFootprintsByScope.set(baseScope ?? scope, [fp]);
          }
        }

        // Collect beam segment for in-memory cut_length derivation
        if (table === 'beam' && lineCoords && lineCoords.length >= 2 && sizeX && lineLenVal && lineLenVal > 0) {
          const start = { x: lineCoords[0][0], y: lineCoords[0][1] };
          const end = { x: lineCoords[lineCoords.length - 1][0], y: lineCoords[lineCoords.length - 1][1] };
          const list = beamGeomsByScope.get(scope);
          const entry = {
            record,
            seg: { id, start, end, hw: sizeX.value / 2 },
            fullLen: lineLenVal,
            sourceRef: `${geoPath}#${id}:cut-length`,
          };
          if (list) list.push(entry);
          else beamGeomsByScope.set(scope, [entry]);
        }
      }
    }
  }

  // Derive in-memory beam cut_length when CSV cut_length is absent
  for (const [scope, beamEntries] of beamGeomsByScope) {
    const cols = colFootprintsByScope.get(scope) ?? [];
    const segs = beamEntries.map(b => b.seg);
    for (const b of beamEntries) {
      if (b.record.cutLength) continue;
      const [c0, c1] = trimAtColumns(b.seg.start, b.seg.end, cols);
      const [b0, b1] = trimAtBeams(b.seg.id, b.seg.start, b.seg.end, segs);
      const t0 = Math.max(c0, b0);
      const t1 = Math.min(c1, b1);
      if (t1 > t0 && (t0 > 1e-6 || t1 < 1 - 1e-6)) {
        b.record.cutLength = {
          value: b.fullLen * (t1 - t0),
          unit: projectUnit,
          provenance: 'derived',
          sourceRef: b.sourceRef,
        };
      }
    }
  }

  // Second pass: load openings (door, window, opening) with door_type / window_type inheritance
  for (const scope of new Set([...scopes, 'global'])) {
    const baseElev = levelElevations.get(scope);
    for (const table of QTO_OPENING_TABLES) {
      const csvPath = `${scope}/${table}.csv`;
      const csvText = read(csvPath);
      if (!csvText) continue;
      const geoPath = `${scope}/${table}.geojson`;
      const geoMap = parseGeoJsonMap(read(geoPath));
      const rows = parseCsvText(csvText).rows;

      for (let idx = 0; idx < rows.length; idx++) {
        const row = rows[idx];
        const id = row.id?.trim();
        if (!id) continue;
        const ref = `${scope}/${table}/${id}`;
        registerRef(ref);
        const rowRef = `${csvPath}#row=${idx + 2}`;

        const typeId = row.type_id?.trim() || undefined;
        const typeRec =
          table === 'door'
            ? typeId ? doorTypes.get(typeId) : undefined
            : table === 'window'
              ? typeId ? windowTypes.get(typeId) : undefined
              : undefined;
        const typeFile = table === 'door' ? 'types/door_type.csv' : 'types/window_type.csv';

        const rawHostId = row.host_id?.trim() || undefined;
        let hostRef: string | undefined;
        if (rawHostId) {
          if (rawHostId.includes('/')) hostRef = rawHostId;
          else {
            const candidates = [...(hostIndex.get(`${scope}::${rawHostId}`) ?? []),
              ...(scope === 'global' ? [] : hostIndex.get(`global::${rawHostId}`) ?? [])];
            if (candidates.length === 1) hostRef = candidates[0];
          }
        }

        const topLevelScope = row.top_level_id?.trim() || undefined;
        const feature = geoMap.get(id);
        const polygon = extractPolygon(feature, projectUnit, `${geoPath}#${id}`);
        const kind: QtoOpeningRecord['kind'] =
          table === 'opening' && topLevelScope
            ? 'shaft'
            : table === 'opening' && polygon
              ? 'slab-opening'
              : 'wall-opening';
        const shapeRaw = (row.shape?.trim() || typeRec?.shape?.trim() || '').toLowerCase();
        const shape: QtoOpeningRecord['shape'] =
          shapeRaw === 'round' || shapeRaw === 'arch' ? shapeRaw : 'rect';
        const baseOff =
          parseNum(row.base_offset) ??
          parseNum(row.sill_height) ??
          parseNum(feature?.properties?.base_offset);
        const topOff = parseNum(row.top_offset) ?? parseNum(feature?.properties?.top_offset) ?? 0;

        openings.push({
          ref,
          scope,
          table,
          id,
          hostRef,
          rawHostId,
          kind,
          shape,
          position: makeSourced(row.position, projectUnit, 'observed', `${rowRef}:position`),
          baseOffset:
            baseOff !== undefined
              ? { value: baseOff, unit: projectUnit, provenance: 'observed', sourceRef: `${rowRef}:base_offset` }
              : undefined,
          width:
            makeSourced(row.width, projectUnit, 'observed', `${rowRef}:width`) ??
            (typeRec?.width
              ? makeSourced(typeRec.width, projectUnit, 'derived', `${typePath(typeFile)}#${typeId}:width`)
              : undefined),
          height:
            makeSourced(row.height, projectUnit, 'observed', `${rowRef}:height`) ??
            (typeRec?.height
              ? makeSourced(typeRec.height, projectUnit, 'derived', `${typePath(typeFile)}#${typeId}:height`)
              : undefined),
          polygon,
          topLevelScope,
          bottomElevation:
            kind === 'shaft' && baseElev !== undefined
              ? {
                  value: baseElev + (baseOff ?? 0),
                  unit: projectUnit,
                  provenance: 'derived',
                  sourceRef: `global/level.csv#${scope}:elevation`,
                }
              : undefined,
          topElevation:
            kind === 'shaft' && topLevelScope && levelElevations.has(topLevelScope)
              ? {
                  value: levelElevations.get(topLevelScope)! + topOff,
                  unit: projectUnit,
                  provenance: 'derived',
                  sourceRef: `global/level.csv#${topLevelScope}:elevation`,
                }
              : undefined,
        });
      }
    }
  }

  applyQuantityEvidence(read('engineering_evidence.json'), metadata.engineering_revision, elements, openings);
  return {
    modelVersion,
    modelDigest,
    projectUnit,
    elements,
    openings,
    duplicateRefs: duplicateRefs.length ? duplicateRefs : undefined,
  };
}
