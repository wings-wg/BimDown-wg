import { createHash } from 'node:crypto';
import { openProjectText } from '../utils/project-package.js';
import { parseCsvText } from '../utils/csv-text.js';
import { spatialEvidence, type SourceNode } from './spatial.js';
import { geometryEvidence } from './geometry.js';
import { buildIfcProjectCandidates } from './ifc-project.js';
import profiles from './revit-profile.json';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const statuses = ['present', 'absent', 'unset', 'unsupported', 'owner-unavailable', 'extraction-failed'];
const relations = { instanceOf: '类型', hostedBy: '宿主', belongsToLevel: '所属楼层' };
type Table = keyof typeof profiles;
export type GraphNode = { object: string; category: string; edges: Record<string, string> };
type Node = GraphNode;
export type Candidate = {
  kind: 'attribute' | 'conversion' | 'relation' | 'count' | 'two-hop' | 'filtered-count' |
    'room-side' | 'missing-room' | 'neighbor-count' | 'boundary-count' | 'room-chain' |
    'footprint-area' | 'projection-area' | 'higher-level';
  evidence: object;
  question: string;
  answer: string | number;
};

// Require both same-category and same-level distractors, so neither filter alone is sufficient.
function filteredCounts(graph: Node[]): Candidate[] {
  const items = graph.filter(n => n.edges.belongsToLevel).map(n => ({
    object: n.object, category: n.category, level: n.edges.belongsToLevel,
  }));
  const result: Candidate[] = [];
  // Mix the source's table-ordered rows deterministically.
  const mixed = items.map(item => ({ item, key: hash(item.object) })).sort((a, b) => a.key.localeCompare(b.key));
  for (let i = 0; i < mixed.length; i += 24) {
    const rows = mixed.slice(i, i + 24).map(entry => entry.item);
    const target = rows.find(t => rows.some(r => r.category === t.category && r.level !== t.level) &&
      rows.some(r => r.level === t.level && r.category !== t.category));
    if (!target) continue;
    result.push({ kind: 'filtered-count', evidence: { rows },
      question: '在所列对象中，所属楼层为 ' + target.level + ' 且类别为“' + target.category + '”的对象有几个？',
      answer: rows.filter(r => r.level === target.level && r.category === target.category).length });
  }
  return result;
}

function ids(csv: string) {
  const data = parseCsvText(csv);
  const result = new Set(data.rows.map(row => row.id));
  if (data.duplicateHeaders?.includes('id') || result.size !== data.rows.length || ![...result].every(valid))
    throw new Error('CSV 对象 ID 缺失或重复');
  return result;
}

/** Build review candidates only. No raw labels, identifiers or source text in output. */
export function buildProjectCandidates(path: string, projectGroup: string) {
  if (!valid(projectGroup)) throw new Error('需要同源项目组');
  const read = openProjectText(path);
  function required(name: string) {
    const text = read(name);
    if (text === undefined) throw new Error('缺少项目文件 ' + name);
    return text;
  }
  const meta = JSON.parse(required('project_metadata.json'));
  const rawContextManifest = read('dataset_context/manifest.json');
  if (rawContextManifest === undefined) {
    const rawEvidence = read('engineering_evidence.json');
    if (rawEvidence !== undefined) {
      return buildIfcProjectCandidates(read, meta, rawEvidence, projectGroup, { csvIds: ids, filteredCounts });
    }
    throw new Error('缺少项目文件 dataset_context/manifest.json');
  }
  const manifest = JSON.parse(rawContextManifest);
  const text = required('dataset_context/objects.jsonl');
  if (![1, 2].includes(manifest.version) || manifest.source !== 'revit-host' || !valid(meta.engineering_revision) ||
      manifest.modelRevision !== meta.engineering_revision || manifest.objectsSha256 !== hash(text) ||
      !Array.isArray(manifest.tables) || !manifest.tables.every((t: unknown) => valid(t) &&
        (manifest.version === 1 ? t === 'door' || t === 'window' : Object.hasOwn(profiles, t))) ||
      !Number.isSafeInteger(manifest.priorWarnings) || manifest.priorWarnings < 0)
    throw new Error('增强导出版本、清单或摘要不一致');
  const bindings = new Set(parseCsvText(required('_IdMap.csv')).rows.map(r => JSON.stringify([r.directory, r.id, r.uuid])));
  const files = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const aliases = new Map<string, string>();
  function alias(uid: string) {
    if (!aliases.has(uid)) aliases.set(uid, 'E' + (aliases.size + 1));
    return aliases.get(uid)!;
  }
  const candidates: Candidate[] = [];
  const graph: Node[] = [];
  const sources = new Map<string, SourceNode>();
  const sharedKeys = new Map<string, string>();
  const byTable: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const groups = new Map<string, string[]>();
  let failed = 0, missingRelations = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const { scope, table, id } = row.object;
    const uid = row.revitUniqueId;
    if (!valid(scope) || !valid(id) || !valid(uid) || !manifest.tables.includes(table) ||
        !bindings.has(JSON.stringify([scope, id, uid]))) throw new Error('对象来源绑定无效');
    const file = scope + '/' + table + '.csv';
    if (!files.has(file)) files.set(file, ids(required(file)));
    if (seen.has(uid) || !files.get(file)!.delete(id)) throw new Error('对象重复或缺少 CSV 记录');
    seen.add(uid);
    byTable[table] = (byTable[table] ?? 0) + 1;
    if (row.status === 'extraction-failed') { failed++; continue; }
    if (row.status !== 'observed' || !Array.isArray(row.parameters)) throw new Error('无效的对象状态');
    const object = alias(uid);
    const profile = profiles[table as Table];
    const category = profile.label;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(object);
    const edges: Record<string, string> = {};
    for (const key of Object.keys(relations)) {
      const target = row.relations[key];
      if (target === null) { missingRelations++; continue; }
      if (!valid(target) || target === uid) throw new Error('无效的关系目标');
      edges[key] = alias(target);
    }
    sources.set(uid, { ref: row.object, alias: object, level: edges.belongsToLevel });
    graph.push({ object, category, edges });
    for (const [key, label] of Object.entries(relations)) {
      if (edges[key]) candidates.push({ kind: 'relation', evidence: { object, category, edges },
        question: object + ' 的' + label + '标识是什么？', answer: edges[key] });
    }
    const expected = new Set((['instance', 'type'] as const).flatMap(owner =>
      profile[owner].map(key => owner + '/' + key)));
    const shared = new Set<string>();
    for (const p of row.parameters) {
      if (!['instance', 'type'].includes(p.owner) || !valid(p.key) || !statuses.includes(p.status))
        throw new Error('参数格式无效');
      const binding = p.owner + '/' + p.key;
      let key = p.key;
      if (manifest.version === 2 && /^shared:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)) {
        if (shared.has(binding)) throw new Error('重复共享参数');
        shared.add(binding);
        if (!sharedKeys.has(key)) sharedKeys.set(key, 'S' + (sharedKeys.size + 1));
        key = sharedKeys.get(key)!;
      } else if (!expected.delete(binding)) {
        throw new Error('意外或重复的参数');
      }
      counts[p.status] = (counts[p.status] ?? 0) + 1;
      if (p.status !== 'present') {
        if (p.feet !== null || p.metres !== null) throw new Error('缺失参数携带数值');
        continue;
      }
      if (!Number.isFinite(p.feet) || !Number.isFinite(p.metres) || Math.abs(p.feet * 0.3048 - p.metres) > 1e-9 ||
          (p.owner === 'type' && !edges.instanceOf)) throw new Error('参数单位、数值或类型绑定无效');
      const source = { object, category, owner: p.owner, key };
      const label = object + (p.owner === 'type' ? ' 类型' : ' 实例') + '参数 ' + key;
      candidates.push({ kind: 'attribute', evidence: { ...source, metres: p.metres },
        question: label + ' 的值是多少米？', answer: p.metres },
      { kind: 'conversion', evidence: { ...source, feet: p.feet },
        question: label + ' 换算为毫米是多少？', answer: Number((p.metres * 1000).toFixed(6)) });
    }
    if (expected.size) throw new Error('参数状态不完整');
  }
  if (!seen.size || seen.size !== manifest.count || failed !== manifest.failed ||
      [...files.values()].some(set => set.size) || !manifest.statuses ||
      Object.keys(manifest.statuses).length !== Object.keys(counts).length ||
      Object.entries(counts).some(([k, n]) => manifest.statuses[k] !== n))
    throw new Error('对象或参数统计不一致，或没有支持的对象记录');
  // Only follow actual observed hosts, never infer level from the child's CSV directory.
  const nodes = new Map(graph.map(node => [node.object, node]));
  let edgeCount = 0, resolvedEdges = 0;
  for (const node of graph) {
    for (const target of Object.values(node.edges)) {
      edgeCount++;
      if (nodes.has(target)) resolvedEdges++;
    }
    const host = nodes.get(node.edges.hostedBy);
    if (host?.edges.belongsToLevel) candidates.push({
      kind: 'two-hop', evidence: { nodes: [
        { ...node, edges: { hostedBy: host.object } }, host,
      ] },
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
  const raw = read('engineering_evidence.json');
  const spatial = spatialEvidence(raw, meta.engineering_revision, sources);
  const geometry = geometryEvidence(read, meta.units, sources, spatial.geometryInputs);
  for (const candidate of geometry.candidates) candidates.push(candidate);
  for (const candidate of spatial.candidates) candidates.push(candidate);
  for (const candidate of filteredCounts(graph)) candidates.push(candidate);
  const byKind: Record<string, number> = {};
  for (const { kind } of candidates) byKind[kind] = (byKind[kind] ?? 0) + 1;
  return {
    manifest: { version: 4, source: 'revit-host' as const, contextVersion: manifest.version, byTable, edgeCount, resolvedEdges, geometry: geometry.summary,
      spatial: spatial.summary, evidenceSha256: raw === undefined ? null : hash(raw), byKind,
      sharedKeys: sharedKeys.size, split: 'review-only', trainingPermission: 'pending', projectGroup: hash(projectGroup.trim()),
      revisionDigest: hash(meta.engineering_revision), objectsSha256: hash(text), count: seen.size, failed, missingRelations,
      statuses: counts, priorWarnings: manifest.priorWarnings, candidates: candidates.length },
    candidates, graph, spatial: spatial.records, geometry: geometry.records,
  };
}
