import { createHash } from 'node:crypto';
import { objectId, type ObjectRef } from '../engineering/model-catalog.js';
import { IFC_GEOMETRY_PROFILE, geometryEvidence } from './geometry.js';
import { buildSpatialGraphCandidates, type SourceNode, type SpatialRecord } from './spatial.js';
import type { Candidate, GraphNode } from './project.js';
import profiles from './revit-profile.json';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const isExpressId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const relations = { instanceOf: '类型', hostedBy: '宿主', belongsToLevel: '所属楼层' };
type Table = keyof typeof profiles;

type IfcSourceObj = { expressId: number; globalId?: string; ifcClass?: string };
type IfcObservation = {
  object: ObjectRef;
  ifcSourceObjects?: IfcSourceObj[];
  qto?: {
    synthetic?: boolean;
    finishHeightM?: unknown;
    adjacentSpaces?: Array<{ status: string; object?: ObjectRef | null }>;
  };
  modelFacts?: {
    exportedElevationM?: unknown;
    buildingIfcObject?: IfcSourceObj | null;
    buildingAmbiguous?: unknown;
    nominalThicknessM?: unknown;
    nominalWidthM?: unknown;
    nominalHeightM?: unknown;
    footprintPath?: unknown;
    boundaryIfcExpressIds?: unknown;
    typeIfcObject?: IfcSourceObj | null;
    hostIfcObject?: IfcSourceObj | null;
    ifcOpeningPlacement?: { hostBaseOffsetM?: unknown };
    doorRoomRelation?: { status?: string; adjacentSpaces?: Array<{ status: string; object?: ObjectRef | null }> };
  };
};

type ParamSpec = { key: string; read: (obs: IfcObservation) => unknown };
const ifcParams: Partial<Record<Table, ParamSpec[]>> = {
  level: [{ key: 'IFC_EXPORTED_ELEVATION', read: obs => obs.modelFacts?.exportedElevationM }],
  wall: [{ key: 'IFC_NOMINAL_THICKNESS', read: obs => obs.modelFacts?.nominalThicknessM }],
  curtain_wall: [{ key: 'IFC_NOMINAL_THICKNESS', read: obs => obs.modelFacts?.nominalThicknessM }],
  structure_wall: [{ key: 'IFC_NOMINAL_THICKNESS', read: obs => obs.modelFacts?.nominalThicknessM }],
  slab: [{ key: 'IFC_NOMINAL_THICKNESS', read: obs => obs.modelFacts?.nominalThicknessM }],
  structure_slab: [{ key: 'IFC_NOMINAL_THICKNESS', read: obs => obs.modelFacts?.nominalThicknessM }],
  roof: [{ key: 'IFC_NOMINAL_THICKNESS', read: obs => obs.modelFacts?.nominalThicknessM }],
  door: [
    { key: 'IFC_NOMINAL_WIDTH', read: obs => obs.modelFacts?.nominalWidthM },
    { key: 'IFC_NOMINAL_HEIGHT', read: obs => obs.modelFacts?.nominalHeightM },
  ],
  window: [
    { key: 'IFC_NOMINAL_WIDTH', read: obs => obs.modelFacts?.nominalWidthM },
    { key: 'IFC_NOMINAL_HEIGHT', read: obs => obs.modelFacts?.nominalHeightM },
    { key: 'IFC_HOST_BASE_OFFSET', read: obs => obs.modelFacts?.ifcOpeningPlacement?.hostBaseOffsetM },
  ],
  space: [{ key: 'IFC_ROOM_FINISH_HEIGHT', read: obs => obs.qto?.finishHeightM }],
};

export type ProjectHelpers = {
  csvIds: (csv: string) => Set<string>;
  filteredCounts: (graph: GraphNode[]) => Candidate[];
};

/** Map an IFC-imported BimDown project into the shared graph, spatial, geometry and review candidate format. */
export function buildIfcProjectCandidates(
  read: (name: string) => string | undefined,
  meta: Record<string, unknown>,
  rawEvidence: string,
  projectGroup: string,
  helpers: ProjectHelpers,
) {
  const revision = meta.engineering_revision;
  const evidence = JSON.parse(rawEvidence);
  if (evidence?.version !== 1 || !valid(revision) || evidence.modelRevision !== revision ||
      evidence.planarFrame !== 'ifc-import-xy' || !valid(evidence.ifcSource?.schema) ||
      !Array.isArray(evidence.observations))
    throw new Error('IFC 工程证据版本、坐标系或结构不一致');

  const required = (name: string) => {
    const text = read(name);
    if (text === undefined) throw new Error('缺少项目文件 ' + name);
    return text;
  };

  const files = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const aliases = new Map<string, string>();
  const alias = (key: string) => {
    if (!aliases.has(key)) aliases.set(key, 'E' + (aliases.size + 1));
    return aliases.get(key)!;
  };

  const included: { key: string; obs: IfcObservation; table: Table; alias: string }[] = [];
  const expressToKey = new Map<number, string | 'ambiguous'>();
  const levelByScope = new Map<string, string>();
  const byTable: Record<string, number> = {};
  let skippedSynthetic = 0;

  for (const obs of evidence.observations as IfcObservation[]) {
    const ref = obs?.object;
    if (!ref || !valid(ref.scope) || !valid(ref.id) || !valid(ref.table) || !Object.hasOwn(profiles, ref.table))
      throw new Error('IFC 观测对象引用无效');
    const key = objectId(ref);
    if (seen.has(key)) throw new Error('IFC 观测对象重复');
    seen.add(key);

    if (obs.qto?.synthetic === true || (ref.table !== 'level' && Array.isArray(obs.ifcSourceObjects) && !obs.ifcSourceObjects.length)) {
      skippedSynthetic++;
      continue;
    }
    if (!Array.isArray(obs.ifcSourceObjects) || (ref.table !== 'level' && !obs.ifcSourceObjects.length) ||
        !obs.ifcSourceObjects.every(item => isExpressId(item?.expressId)))
      throw new Error('IFC 来源对象标识无效');

    const file = ref.scope + '/' + ref.table + '.csv';
    if (!files.has(file)) files.set(file, helpers.csvIds(required(file)));
    if (!files.get(file)!.delete(ref.id)) throw new Error('IFC 观测缺少对应 CSV 记录');

    const table = ref.table as Table;
    byTable[table] = (byTable[table] ?? 0) + 1;
    const id = alias(key);
    included.push({ key, obs, table, alias: id });
    if (table === 'level' && ref.scope === 'global') levelByScope.set(ref.id, id);
    if (table !== 'level') {
      for (const src of obs.ifcSourceObjects) {
        const prev = expressToKey.get(src.expressId);
        if (prev === undefined) expressToKey.set(src.expressId, key);
        else if (prev !== key) expressToKey.set(src.expressId, 'ambiguous');
      }
    }
  }

  if (!included.length) throw new Error('没有支持的 IFC 对象记录');

  const resolveExpress = (expressId: unknown, selfKey: string): string | null => {
    if (expressId === undefined || expressId === null) return null;
    if (!isExpressId(expressId)) throw new Error('无效的 IFC 关系目标');
    const mapped = expressToKey.get(expressId);
    if (mapped === 'ambiguous') return null;
    if (mapped === selfKey) throw new Error('无效的 IFC 自引用关系');
    return alias(mapped ?? ('ifc-ext:' + expressId));
  };

  const candidates: Candidate[] = [];
  const graph: GraphNode[] = [];
  const sources = new Map<string, SourceNode>();
  const groups = new Map<string, string[]>();
  const counts: Record<string, number> = {};
  let missingRelations = 0;

  for (const { key, obs, table, alias: object } of included) {
    const category = profiles[table].label;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(object);

    const edges: Record<string, string> = {};
    const instanceOf = resolveExpress(obs.modelFacts?.typeIfcObject?.expressId, key);
    if (instanceOf) edges.instanceOf = instanceOf; else missingRelations++;

    const hostedBy = resolveExpress(obs.modelFacts?.hostIfcObject?.expressId, key);
    if (hostedBy) edges.hostedBy = hostedBy; else missingRelations++;

    const belongsToLevel = table !== 'level' && obs.object.scope !== 'global'
      ? (levelByScope.get(obs.object.scope) ?? null) : null;
    if (belongsToLevel) edges.belongsToLevel = belongsToLevel; else missingRelations++;

    sources.set(key, { ref: obs.object, alias: object, level: edges.belongsToLevel });
    graph.push({ object, category, edges });

    for (const [relKey, label] of Object.entries(relations)) {
      if (edges[relKey]) candidates.push({ kind: 'relation', evidence: { object, category, edges },
        question: object + ' 的' + label + '标识是什么？', answer: edges[relKey] });
    }

    for (const spec of ifcParams[table] ?? []) {
      const raw = spec.read(obs);
      if (raw === null || raw === undefined) {
        counts.absent = (counts.absent ?? 0) + 1;
        continue;
      }
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error('IFC 参数数值无效');
      counts.present = (counts.present ?? 0) + 1;
      const source = { object, category, owner: 'instance', key: spec.key };
      const label = object + ' 实例参数 ' + spec.key;
      candidates.push(
        { kind: 'attribute', evidence: { ...source, metres: raw },
          question: label + ' 的值是多少米？', answer: raw },
        { kind: 'conversion', evidence: { ...source, metres: raw },
          question: label + ' 换算为毫米是多少？', answer: Number((raw * 1000).toFixed(6)) },
      );
    }
  }

  const nodes = new Map(graph.map(node => [node.object, node]));
  let edgeCount = 0, resolvedEdges = 0;
  for (const node of graph) {
    for (const target of Object.values(node.edges)) {
      edgeCount++;
      if (nodes.has(target)) resolvedEdges++;
    }
    const host = nodes.get(node.edges.hostedBy);
    if (host?.edges.belongsToLevel) candidates.push({
      kind: 'two-hop', evidence: { nodes: [{ ...node, edges: { hostedBy: host.object } }, host] },
      question: node.object + ' 的宿主所属楼层标识是什么？', answer: host.edges.belongsToLevel,
    });
  }

  for (const [category, objects] of groups) {
    for (let i = 0; i < objects.length; i += 32) {
      const block = objects.slice(i, i + 32);
      candidates.push({ kind: 'count', evidence: { category, objects: block },
        question: '本清单列出了多少个不同的' + category + '实例？', answer: block.length });
    }
  }

  // Spatial topology & geometry inputs from IFC observations
  const spatialRecords: SpatialRecord[] = [];
  const spatialCandidates: Candidate[] = [];
  const geometryInputs = {
    hostXY: true,
    footprints: new Set<string>(),
    elevations: new Map<string, number>(),
    buildings: new Map<string, string | 'ambiguous'>(),
    phases: new Map<string, string>(),
  };
  const buildings = new Map<number, string>();
  const diagnostics = {
    missingOpeningEvidence: 0, unavailableBoundaries: 0, unresolvedBoundaryTargets: 0,
    unboundSides: 0, sameRoomDoors: 0,
  };

  for (const { obs, table, alias: object } of included) {
    if (table === 'level') {
      const z = obs.modelFacts?.exportedElevationM;
      if (obs.object.scope === 'global' && typeof z === 'number' && Number.isFinite(z))
        geometryInputs.elevations.set(object, z);
      if (obs.object.scope === 'global') {
        if (obs.modelFacts?.buildingAmbiguous === true) {
          geometryInputs.buildings.set(object, 'ambiguous');
        } else if (isExpressId(obs.modelFacts?.buildingIfcObject?.expressId)) {
          const bId = obs.modelFacts!.buildingIfcObject!.expressId;
          if (!buildings.has(bId)) buildings.set(bId, 'B' + (buildings.size + 1));
          geometryInputs.buildings.set(object, buildings.get(bId)!);
        }
      }
      continue;
    }
    if (table === 'space') {
      const facts = obs.modelFacts;
      if (obs.object.scope !== 'global' && facts?.footprintPath === 'underlays/ifc/' + obs.object.scope + '/space.geojson')
        geometryInputs.footprints.add(object);
      if (Array.isArray(facts?.boundaryIfcExpressIds)) {
        for (const id of new Set<unknown>(facts.boundaryIfcExpressIds)) {
          if (!isExpressId(id)) throw new Error('无效的 IFC 房间边界标识');
          const mapped = expressToKey.get(id);
          const target = mapped && mapped !== 'ambiguous' ? sources.get(mapped) : undefined;
          if (!target) { diagnostics.unresolvedBoundaryTargets++; continue; }
          if (['wall', 'structure_wall', 'curtain_wall'].includes(target.ref.table))
            spatialRecords.push({ kind: 'boundary', room: object, wall: target.alias });
        }
      }
      continue;
    }
    if (table !== 'door' && table !== 'window') continue;
    const adjacent = obs.qto?.adjacentSpaces ?? obs.modelFacts?.doorRoomRelation?.adjacentSpaces;
    if (!Array.isArray(adjacent) || !adjacent.length) {
      diagnostics.missingOpeningEvidence++;
      if (table === 'door' && obs.modelFacts?.doorRoomRelation?.status === 'no-space-boundary') {
        diagnostics.unboundSides++;
        spatialCandidates.push({
          kind: 'missing-room',
          evidence: { object, category: '门', status: 'no-space-boundary' },
          question: object + ' 的相邻房间空间边界绑定状态是什么？',
          answer: 'no-space-boundary',
        });
      }
      continue;
    }
    const boundRooms = new Set<string>();
    for (const entry of adjacent) {
      if (entry?.status === 'not-exported') {
        diagnostics.unboundSides++;
        spatialCandidates.push({
          kind: 'missing-room',
          evidence: { object, category: table === 'door' ? '门' : '窗', status: 'not-exported' },
          question: object + ' 存在未导出的相邻房间端点，其状态码是什么？',
          answer: 'not-exported',
        });
        continue;
      }
      if (entry?.status !== 'bound' || entry.object?.table !== 'space' ||
          !valid(entry.object.scope) || !valid(entry.object.id) || entry.object.scope === 'global')
        throw new Error('无效的 IFC 门窗房间端点');
      const room = sources.get(objectId(entry.object));
      if (!room) {
        diagnostics.unboundSides++;
        spatialCandidates.push({
          kind: 'missing-room',
          evidence: { object, category: table === 'door' ? '门' : '窗', status: 'outside-context' },
          question: object + ' 存在超出当前上下文的相邻房间端点，其状态码是什么？',
          answer: 'outside-context',
        });
        continue;
      }
      boundRooms.add(room.alias);
    }
    if (table !== 'door') continue;
    const rooms = [...boundRooms];
    if (rooms.length === 1) { diagnostics.sameRoomDoors++; continue; }
    if (rooms.length > 2) { diagnostics.unboundSides++; continue; }
    if (rooms.length === 2)
      spatialRecords.push({ kind: 'adjacency', phase: 'unphased', door: object, rooms: [rooms[0], rooms[1]] });
  }

  diagnostics.unavailableBoundaries = buildSpatialGraphCandidates(spatialRecords, sources, spatialCandidates);
  const geometry = geometryEvidence(read, meta.units, sources, geometryInputs, IFC_GEOMETRY_PROFILE);

  for (const candidate of geometry.candidates) candidates.push(candidate);
  for (const candidate of spatialCandidates) candidates.push(candidate);
  for (const candidate of helpers.filteredCounts(graph)) candidates.push(candidate);

  const byKind: Record<string, number> = {};
  for (const { kind } of candidates) byKind[kind] = (byKind[kind] ?? 0) + 1;

  return {
    manifest: {
      version: 4,
      source: 'ifc-import' as const,
      contextVersion: null,
      ifcSchema: evidence.ifcSource.schema as string,
      byTable,
      edgeCount,
      resolvedEdges,
      geometry: geometry.summary,
      spatial: {
        status: 'observations',
        phases: 0,
        openings: 0,
        doorPairs: spatialRecords.filter(r => r.kind === 'adjacency').length,
        boundaryWalls: spatialRecords.filter(r => r.kind === 'boundary').length,
        ...diagnostics,
      },
      evidenceSha256: hash(rawEvidence),
      byKind,
      sharedKeys: 0,
      split: 'review-only',
      trainingPermission: 'pending',
      projectGroup: hash(projectGroup.trim()),
      revisionDigest: hash(revision),
      objectsSha256: null,
      count: included.length,
      failed: 0,
      skippedSynthetic,
      missingRelations,
      statuses: counts,
      priorWarnings: 0,
      candidates: candidates.length,
    },
    candidates,
    graph,
    spatial: spatialRecords,
    geometry: geometry.records,
  };
}
