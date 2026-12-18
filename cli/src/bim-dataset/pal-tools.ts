import { seriesResistance, validSolids } from './materials.js';
import { solveRoute, validNetwork } from './routes.js';
import { DEFAULT_VERTICAL_TOLERANCE_M, intersectVerticalIntervals } from './vertical-intervals.js';
import { createHash } from 'node:crypto';
import { polygonArea } from '../area/index.js';
import { readPropertyPolygon } from '../area/property-room-evidence.js';
import type { Candidate } from './project.js';

/**
 * C3 registered tools for project review candidates. Tools are pure functions over the
 * candidate's own local evidence. A plan may only reference evidence through JSON pointers
 * and literal arguments that pass the registered contract; nothing proposed by a model is
 * evaluated as code.
 */
export const PROJECT_TOOLSET = 'bim-project-tools@1';

type PortKind = 'solid-layers' | 'network' | 'metric-intervals' | 'change-kind' | 'change-delta' | 'change-events' |
  'number' | 'text' | 'vector3' | 'id' | 'id-list' | 'rings' | 'side' | 'node' | 'rows' | 'edges' | 'elevation-pair';
type ArgKind = 'id' | 'text';
type Value = string | number | boolean;
type Tool = {
  id: string;
  description: string;
  inputs: Readonly<Record<string, PortKind>>;
  args: Readonly<Record<string, ArgKind>>;
  run: (inputs: Record<string, any>, args: Record<string, string>) => Value;
};

export type PlanStep = { tool: string; inputs: Record<string, string>; args?: Record<string, string> };
export type Gate = 'C3-03' | 'C3-04' | 'C3-06' | 'C3-07';
export type PlanExecution =
  | { status: 'executed'; result: Value; steps: ExecutedStep[]; executionDigest: string }
  | { status: 'rejected' | 'execution-failed'; gate: Gate; code: string; step?: number };
export type ExecutedStep = {
  tool: string;
  inputs: Record<string, { path: string; digest: string }>;
  args: Record<string, string>;
  output: Value;
};

const ID = /^[A-Z]{1,2}\d+$/;
const round6 = (n: number) => Number(n.toFixed(6));
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isRing = (r: unknown) => Array.isArray(r) && r.length >= 4 &&
  r.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));

const CHANGE_KINDS = new Set(['added', 'deleted', 'modified', 'recreated']);
const kinds: Record<PortKind, (v: unknown) => boolean> = {
  'solid-layers': validSolids,
  network: validNetwork,
  'metric-intervals': v => Array.isArray(v) && v.length <= 64 && v.every(seg =>
    isObj(seg) && typeof seg.startM === 'number' && typeof seg.endM === 'number' &&
    Number.isFinite(seg.startM) && Number.isFinite(seg.endM) && seg.startM <= seg.endM),
  'change-kind': v => typeof v === 'string' && CHANGE_KINDS.has(v),
  'change-delta': v => isObj(v) && typeof v.field === 'string' && v.field.length > 0 &&
    ((typeof v.after === 'number' && Number.isFinite(v.after)) || typeof v.after === 'string' || typeof v.after === 'boolean'),
  'change-events': v => Array.isArray(v) && v.every(e =>
    isObj(e) && isId(e.object) && typeof e.kind === 'string' && CHANGE_KINDS.has(e.kind)),
  number: v => typeof v === 'number' && Number.isFinite(v),
  text: v => typeof v === 'string' && v.length > 0 && v.length <= 256,
  vector3: v => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n)),
  id: isId,
  'id-list': v => Array.isArray(v) && v.every(isId),
  rings: v => Array.isArray(v) && v.length > 0 && v.every(isRing),
  side: v => isObj(v) && typeof v.status === 'string' && (v.room === undefined || isId(v.room)),
  node: v => isObj(v) && isId(v.object) && isObj(v.edges),
  rows: v => Array.isArray(v) && v.every(r => isObj(r) && isId(r.object) && typeof r.category === 'string' && isId(r.level)),
  edges: v => Array.isArray(v) && v.every(e => isObj(e) && isId(e.door) && Array.isArray(e.rooms) &&
    e.rooms.length === 2 && e.rooms.every(isId)),
  'elevation-pair': v => Array.isArray(v) && v.length === 2 &&
    v.every(p => isObj(p) && isId(p.room) && typeof p.projectElevationM === 'number' && Number.isFinite(p.projectElevationM)),
};
const argKinds: Record<ArgKind, (v: unknown) => boolean> = {
  id: isId,
  text: v => typeof v === 'string' && v.length > 0 && v.length <= 32,
};

function polygon(rings: number[][][]) {
  return readPropertyPolygon({ type: 'Polygon', coordinates: rings }, 1).polygon;
}

const tools: Tool[] = [
  { id: 'read_change_kind@1',
    description: '读取跨版本变更记录中的受控变更类型枚举（added / deleted / modified / recreated）',
    inputs: { changeKind: 'change-kind' },
    args: {},
    run: ({ changeKind }) => changeKind },
  { id: 'read_change_after@1',
    description: '读取字段变更记录中的变更后新值（数值、布尔或规范化文本）',
    inputs: { delta: 'change-delta' },
    args: {},
    run: ({ delta }) => typeof delta.after === 'number' ? round6(delta.after) : delta.after },
  { id: 'count_change_kind@1',
    description: '统计所列跨版本变更记录中指定变更类型的对象数量',
    inputs: { changeEvents: 'change-events' },
    args: { kind: 'text' },
    run: ({ changeEvents }, { kind }) => {
      if (!CHANGE_KINDS.has(kind)) throw new Error('invalid-change-kind');
      return (changeEvents as { kind: string }[]).filter(e => e.kind === kind).length;
    } },
  { id: 'vertical_interval_overlap@1',
    description: '计算同轴两组米制竖向区间的交集总长度（m，六位小数），容差内不确定边界阻断确定值输出',
    inputs: { sourceIntervals: 'metric-intervals', targetIntervals: 'metric-intervals' },
    args: {},
    run: ({ sourceIntervals, targetIntervals }) => {
      const res = intersectVerticalIntervals(sourceIntervals, targetIntervals, DEFAULT_VERTICAL_TOLERANCE_M);
      if (res.status === 'indeterminate') throw new Error('indeterminate-vertical-boundary');
      return round6(res.totalOverlapM);
    } },
  { id: 'series_resistance@1', description: '将固定实体层厚度（m）除以导热系数（W/(m·K)）后求和，忽略表面热阻和热桥，保留六位小数',
    inputs: { layers: 'solid-layers' }, args: {}, run: ({ layers }) => seriesResistance(layers) },
  { id: 'read_length_m@1', description: '读取一个以米为单位的长度参数', inputs: { value: 'number' }, args: {},
    run: ({ value }) => value },
  { id: 'read_quantity@1', description: '读取一个已按证据单位换算的数值量（返回数值本身，单位见证据的 unit 字段）', inputs: { value: 'number' }, args: {},
    run: ({ value }) => value },
  { id: 'read_text@1', description: '读取一个经白名单和安全性过滤的规范化文本属性值（不做改写或解释）', inputs: { text: 'text' }, args: {},
    run: ({ text }) => text },
  { id: 'read_link_status@1', description: '读取宿主文档中链接实例的 Revit 链接文件状态枚举名', inputs: { status: 'text' }, args: {},
    run: ({ status }) => status },
  { id: 'vector_length_m@1', description: '计算三维平移向量（米）的长度，m，六位小数', inputs: { vector: 'vector3' }, args: {},
    run: ({ vector }) => round6(Math.hypot(vector[0], vector[1], vector[2])) },
  { id: 'metres_to_mm@1', description: '米换算毫米，保留六位小数', inputs: { value: 'number' }, args: {},
    run: ({ value }) => round6(value * 1000) },
  { id: 'feet_to_mm@1', description: '英尺换算毫米（1 ft = 304.8 mm），保留六位小数', inputs: { value: 'number' }, args: {},
    run: ({ value }) => round6(value * 304.8) },
  { id: 'read_edge@1', description: '读取一条原生关系边的目标标识', inputs: { target: 'id' }, args: {},
    run: ({ target }) => target },
  { id: 'mep_chain@1', description: '核对四端口同系统、两对双向连接及中间构件，返回另一端构件',
    inputs: { start: 'node', entry: 'node', exit: 'node', end: 'node' }, args: {},
    run: ({ start, entry, exit, end }) => {
      const ports = [start, entry, exit, end];
      if (new Set(ports.map(p => p.object)).size !== 4 ||
          !ports.every(p => isId(p.edges.portOwner) && isId(p.edges.portSystem) && p.edges.portSystem === start.edges.portSystem) ||
          entry.edges.portOwner !== exit.edges.portOwner || new Set(ports.map(p => p.edges.portOwner)).size !== 3 ||
          start.edges.connectedPort !== entry.object || entry.edges.connectedPort !== start.object ||
          exit.edges.connectedPort !== end.object || end.edges.connectedPort !== exit.object)
        throw new Error('invalid-mep-chain');
      return end.edges.portOwner;
    } },
  { id: 'peer_owner@1', description: '从物理对端标识定位对端节点，读取所属构件',
    inputs: { peer: 'id', port: 'node' }, args: {},
    run: ({ peer, port }) => {
      if (peer !== port.object || !isId(port.edges.portOwner)) throw new Error('peer-mismatch');
      return port.edges.portOwner;
    } },
  { id: 'two_hop_level@1', description: '沿 hostedBy 到宿主节点，再读取宿主的 belongsToLevel',
    inputs: { host: 'id', hostNode: 'node' }, args: {},
    run: ({ host, hostNode }) => {
      if (hostNode.object !== host || !isId(hostNode.edges.belongsToLevel)) throw new Error('host-mismatch');
      return hostNode.edges.belongsToLevel;
    } },
  { id: 'count_distinct@1', description: '统计标识列表中不同标识的数量', inputs: { items: 'id-list' }, args: {},
    run: ({ items }) => new Set(items).size },
  { id: 'filter_count@1', description: '按楼层和类别双条件统计对象', inputs: { rows: 'rows' },
    args: { level: 'id', category: 'text' },
    run: ({ rows }, { level, category }) =>
      new Set(rows.filter((r: any) => r.level === level && r.category === category).map((r: any) => r.object)).size },
  { id: 'read_room_side@1', description: '读取门窗一侧的房间绑定；未绑定时返回状态码', inputs: { side: 'side' }, args: {},
    run: ({ side }) => side.room ?? side.status },
  { id: 'neighbor_count@1', description: '按门邻接边统计某房间不同相邻房间数', inputs: { edges: 'edges' }, args: { room: 'id' },
    run: ({ edges }, { room }) => new Set(edges.filter((e: any) => e.rooms.includes(room))
      .flatMap((e: any) => e.rooms).filter((r: string) => r !== room)).size },
  { id: 'walk_rooms@1', description: '从起点房间依次沿两扇门对应的无向边行走，返回终点房间',
    inputs: { edges: 'edges' }, args: { start: 'id', door1: 'id', door2: 'id' },
    run: ({ edges }, { start, door1, door2 }) => {
      let at = start;
      for (const door of [door1, door2]) {
        const edge = edges.find((e: any) => e.door === door && e.rooms.includes(at));
        if (!edge || edge.rooms[0] === edge.rooms[1]) throw new Error('no-edge');
        at = edge.rooms[0] === at ? edge.rooms[1] : edge.rooms[0];
      }
      return at;
    } },
  { id: 'polygon_area@1', description: '计算多边形（首环外环、其余孔洞）水平面积，m²，六位小数',
    inputs: { rings: 'rings' }, args: {},
    run: ({ rings }) => {
      const area = polygonArea(rings);
      if (!Number.isFinite(area) || area <= 0) throw new Error('invalid-polygon');
      return round6(area);
    } },
  { id: 'polygon_intersection_area@1', description: '计算两个同坐标多边形的水平交集面积，m²，六位小数',
    inputs: { a: 'rings', b: 'rings' }, args: {},
    run: ({ a, b }) => round6(polygon(a).intersection(polygon(b)).getArea()) },
  { id: 'higher_room@1', description: '比较两房间项目标高，返回较高者；相等时失败',
    inputs: { pair: 'elevation-pair' }, args: {},
    run: ({ pair }) => {
      const [x, y] = pair;
      if (x.projectElevationM === y.projectElevationM) throw new Error('equal-elevations');
      return x.projectElevationM > y.projectElevationM ? x.room : y.room;
    } },
  { id: 'door_distance@1', description: '原图最少经过的门数', inputs: { graph: 'network', start: 'id', end: 'id' }, args: {},
    run: ({ graph, start, end }) => solveRoute('door-distance', { graph, start, end }).answer },
  { id: 'door_reachable@1', description: '移除指定门后是否可达，返回是或否',
    inputs: { graph: 'network', start: 'id', end: 'id', door: 'id' }, args: {},
    run: ({ graph, start, end, door }) => solveRoute('door-reachable', { graph, start, end, door }).answer },
  { id: 'mandatory_door@1', description: '指定门是否为所有路径必经，返回是或否',
    inputs: { graph: 'network', start: 'id', end: 'id', door: 'id' }, args: {},
    run: ({ graph, start, end, door }) => solveRoute('mandatory-door', { graph, start, end, door }).answer },
  { id: 'room_components@1', description: '移除指定门后含孤立房间的连通分量数',
    inputs: { graph: 'network', door: 'id' }, args: {},
    run: ({ graph, door }) => solveRoute('room-components', { graph, door }).answer },
];
export const projectTools: ReadonlyMap<string, Tool> = new Map(tools.map(t => [t.id, t]));

/** Contract text for prompts. Executors are intentionally not exposed. */
export function toolCatalog() {
  return tools.map(({ id, description, inputs, args }) => ({ id, description, inputs, args }));
}

/** Resolve an RFC 6901 JSON pointer against own properties only. */
export function resolvePointer(root: unknown, pointer: string): { found: boolean; value?: unknown } {
  if (pointer === '') return { found: true, value: root };
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) return { found: false };
  let current: unknown = root;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return { found: false };
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= current.length) return { found: false };
      current = current[Number(key)];
    } else if (isObj(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else return { found: false };
  }
  return { found: true, value: current };
}

/** Enumerate pointers (depth-limited) whose values satisfy a port kind. */
export function pointersOfKind(root: unknown, kind: PortKind, depth = 4): string[] {
  const out: string[] = [];
  const walk = (value: unknown, path: string, level: number) => {
    if (kinds[kind](value)) out.push(path);
    if (level >= depth) return;
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, path + '/' + i, level + 1));
    else if (isObj(value)) for (const [k, v] of Object.entries(value))
      walk(v, path + '/' + k.replace(/~/g, '~0').replace(/\//g, '~1'), level + 1);
  };
  walk(root, '', 0);
  return out;
}

/** Validate every step against the registered contracts, then execute deterministically. */
export function executePlan(evidence: unknown, plan: unknown): PlanExecution {
  if (!Array.isArray(plan) || plan.length < 1 || plan.length > 4)
    return { status: 'rejected', gate: 'C3-06', code: 'invalid-plan-shape' };
  const resolved: { tool: Tool; inputs: Record<string, unknown>; args: Record<string, string>; paths: Record<string, string> }[] = [];
  for (const [index, step] of plan.entries()) {
    if (!isObj(step) || typeof step.tool !== 'string' || !projectTools.has(step.tool))
      return { status: 'rejected', gate: 'C3-03', code: 'unregistered-tool-version', step: index };
    const tool = projectTools.get(step.tool)!;
    const inputs = step.inputs, args = step.args ?? {};
    if (!isObj(inputs) || !isObj(args) ||
        Object.keys(inputs).sort().join() !== Object.keys(tool.inputs).sort().join() ||
        Object.keys(args).sort().join() !== Object.keys(tool.args).sort().join())
      return { status: 'rejected', gate: 'C3-04', code: 'invalid-ports', step: index };
    const values: Record<string, unknown> = {};
    for (const [port, kind] of Object.entries(tool.inputs)) {
      const ref = resolvePointer(evidence, inputs[port]);
      if (!ref.found || !kinds[kind](ref.value))
        return { status: 'rejected', gate: 'C3-04', code: 'invalid-input-type-or-reference', step: index };
      values[port] = ref.value;
    }
    for (const [name, kind] of Object.entries(tool.args)) {
      if (!argKinds[kind](args[name])) return { status: 'rejected', gate: 'C3-04', code: 'invalid-argument', step: index };
    }
    resolved.push({ tool, inputs: values, args: args as Record<string, string>, paths: inputs as Record<string, string> });
  }
  const steps: ExecutedStep[] = [];
  for (const [index, { tool, inputs, args, paths }] of resolved.entries()) {
    let output: Value;
    try { output = tool.run(inputs, args); }
    catch (error) {
      return { status: 'execution-failed', gate: 'C3-07', code: error instanceof Error ? error.message : 'tool-error', step: index };
    }
    if (!(typeof output === 'string' || typeof output === 'boolean' || (typeof output === 'number' && Number.isFinite(output))))
      return { status: 'execution-failed', gate: 'C3-07', code: 'invalid-output', step: index };
    steps.push({ tool: tool.id, args: { ...args }, output,
      inputs: Object.fromEntries(Object.keys(tool.inputs).map(port => [port, { path: paths[port], digest: digest(inputs[port]) }])) });
  }
  const result = steps[steps.length - 1].output;
  return { status: 'executed', result, steps,
    executionDigest: digest({ toolset: PROJECT_TOOLSET, evidence: digest(evidence), steps }) };
}

const relationKeys: Record<string, string> = { 类型: 'instanceOf', 宿主: 'hostedBy', 所属楼层: 'belongsToLevel', 派生来源: 'derivedFrom',
  所属链接: 'inLink', 创建阶段: 'phaseCreated', 拆除阶段: 'phaseDemolished', 设计选项: 'designOption', 工作集: 'workset',
  分组: 'group', 装配: 'assembly', 所属族: 'belongsToFamily',
  所属房间: 'room', 起始房间: 'fromRoom', 终止房间: 'toRoom', 所属空间: 'space', 所属构件: 'portOwner', 所属系统: 'portSystem', 物理对端: 'connectedPort' };
function match(question: string, pattern: RegExp) {
  const m = question.match(pattern);
  if (!m) throw new Error('无法从题面模板解析参考计划参数');
  return m;
}

/** Deterministic reference plan per candidate kind. Verified by execution against the candidate answer. */
export function referencePlan(candidate: Candidate): PlanStep[] {
  const ev = candidate.evidence as Record<string, any>;
  const q = candidate.question;
  switch (candidate.kind) {
    case 'attribute':
      if (ev.quantity === 'seriesResistance') return [{ tool: 'series_resistance@1', inputs: { layers: '/layers' } }];
      return typeof ev.value === 'number'
      ? [{ tool: 'read_quantity@1', inputs: { value: '/value' } }]
      : [{ tool: 'read_length_m@1', inputs: { value: '/metres' } }];
    case 'text-attribute': return [{ tool: 'read_text@1', inputs: { text: '/value' } }];
    case 'link-status': return [{ tool: 'read_link_status@1', inputs: { status: '/status' } }];
    case 'link-offset': return [{ tool: 'vector_length_m@1', inputs: { vector: '/translationM' } }];
    case 'conversion': return typeof ev.feet === 'number'
      ? [{ tool: 'feet_to_mm@1', inputs: { value: '/feet' } }]
      : [{ tool: 'metres_to_mm@1', inputs: { value: '/metres' } }];
    case 'relation': {
      const ref = / (实例|类型)参数 (S[1-9][0-9]*) 的引用目标标识是什么/.exec(q);
      const key = ref ? (ref[1] === '类型' ? 'type' : 'instance') + ref[2] : relationKeys[match(q, /的(类型|宿主|所属楼层|派生来源|所属链接|创建阶段|拆除阶段|设计选项|工作集|分组|装配|所属族|所属房间|起始房间|终止房间|所属空间|所属构件|所属系统|物理对端)标识是什么/)[1]];
      return [{ tool: 'read_edge@1', inputs: { target: '/edges/' + key } }];
    }
    case 'two-hop':
      if (ev.nodes.length === 4) return [{ tool: 'mep_chain@1', inputs: {
        start: '/nodes/0', entry: '/nodes/1', exit: '/nodes/2', end: '/nodes/3',
      } }];
      if (ev.nodes[0].edges.connectedPort)
        return [{ tool: 'peer_owner@1', inputs: { peer: '/nodes/0/edges/connectedPort', port: '/nodes/1' } }];
      return [{ tool: 'two_hop_level@1', inputs: { host: '/nodes/0/edges/hostedBy', hostNode: '/nodes/1' } }];
    case 'count': return [{ tool: 'count_distinct@1', inputs: { items: '/objects' } }];
    case 'boundary-count': return [{ tool: 'count_distinct@1', inputs: { items: '/walls' } }];
    case 'filtered-count': {
      const [, level, category] = match(q, /所属楼层为 (\S+) 且类别为“([^”]+)”/);
      return [{ tool: 'filter_count@1', inputs: { rows: '/rows' }, args: { level, category } }];
    }
    case 'room-side':
    case 'missing-room': {
      if (ev.from !== undefined || ev.to !== undefined) {
        const label = match(q, /的 (FromRoom|ToRoom) 对应/)[1];
        return [{ tool: 'read_room_side@1', inputs: { side: label === 'FromRoom' ? '/from' : '/to' } }];
      }
      return [{ tool: 'read_room_side@1', inputs: { side: '' } }];
    }
    case 'door-distance':
    case 'door-reachable':
    case 'mandatory-door':
    case 'room-components': {
      const tool = candidate.kind.replace('-', '_') + '@1';
      const inputs = Object.fromEntries(Object.keys(projectTools.get(tool)!.inputs).map(k => [k, '/' + k]));
      return [{ tool, inputs }];
    }
    case 'neighbor-count': {
      const room = match(q, /两侧绑定，(E\d+) 与几个不同的房间直接相邻/)[1];
      return [{ tool: 'neighbor_count@1', inputs: { edges: '/edges' }, args: { room } }];
    }
    case 'room-chain': {
      const [, start, door1, door2] = match(q, /从 (\S+) 依次沿门 (\S+) 和 (\S+) 对应的边/);
      return [{ tool: 'walk_rooms@1', inputs: { edges: '/edges' }, args: { start, door1, door2 } }];
    }
    case 'footprint-area': return [{ tool: 'polygon_area@1', inputs: { rings: '/ringsM' } }];
    case 'projection-area':
      return [{ tool: 'polygon_intersection_area@1', inputs: { a: '/footprints/0/ringsM', b: '/footprints/1/ringsM' } }];
    case 'higher-level': return [{ tool: 'higher_room@1', inputs: { pair: '/pair' } }];
    case 'vertical-overlap':
      return [{ tool: 'vertical_interval_overlap@1', inputs: { sourceIntervals: '/sourceIntervals', targetIntervals: '/targetIntervals' } }];
    case 'change-kind':
      return [{ tool: 'read_change_kind@1', inputs: { changeKind: '/kind' } }];
    case 'change-field':
      return [{ tool: 'read_change_after@1', inputs: { delta: '/delta' } }];
    case 'change-impact':
      return [{ tool: 'count_distinct@1', inputs: { items: '/impactedChildren' } }];
    case 'change-count': {
      const kind = match(q, /类型为 (added|deleted|modified|recreated) 的对象有几个/)[1];
      return [{ tool: 'count_change_kind@1', inputs: { changeEvents: '/events' }, args: { kind } }];
    }
  }
}

const NUMERIC_TOLERANCE = 1e-6 + 1e-9;
export function sameAnswer(left: unknown, right: unknown) {
  if (typeof right === 'number') return typeof left === 'number' && Math.abs(left - right) <= NUMERIC_TOLERANCE;
  if (typeof right === 'boolean') return typeof left === 'boolean' && left === right;
  return typeof left === 'string' && typeof right === 'string' && left.trim() === right;
}

/** Build and verify the reference plan; fail closed if re-execution disagrees with the frozen answer. */
export function verifiedReferencePlan(candidate: Candidate) {
  const plan = referencePlan(candidate);
  const execution = executePlan(candidate.evidence, plan);
  if (execution.status !== 'executed' || !sameAnswer(execution.result, candidate.answer))
    throw new Error('参考计划复算与答案不一致：' + candidate.kind);
  return { plan, execution };
}

export { kinds as portKinds, type PortKind };
