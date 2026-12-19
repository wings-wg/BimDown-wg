import { solveRoute } from './routes.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { polygonArea } from '../area/index.js';
import type { Candidate } from './project.js';
import type { Message } from './dataset.js';
import { PROJECT_TOOLSET, verifiedReferencePlan, type PlanStep } from './pal-tools.js';
import { buildPreferencePairs, type PreferencePair } from './preference.js';
import { REWARD_VERSION, SYSTEM_PROMPTS, projectMessages, type ProjectView } from './project-reward.js';

export type DatasetSplit = 'train' | 'val' | 'test' | 'dev-unapproved';
export type PackageView = ProjectView;

export interface PackageOptions {
  /** Authorized project group codes (raw codes or 64-char SHA-256 digests). */
  approvedGroups?: string[];
  /** Explicit group -> split mapping (keys can be raw group codes or 64-char SHA-256 digests). */
  groupSplits?: Record<string, 'train' | 'val' | 'test'>;
  /** Allow packaging pending (unapproved) review dirs into a non-training `dev-unapproved` split only. */
  allowPending?: boolean;
  /** Additional literal substrings forbidden in any emitted row. */
  forbidPatterns?: string[];
  /** Optional deterministic per-review-dir cap for each candidate kind (SHA-256 content-key order). */
  maxPerKindPerReview?: number;
}

export interface PackagedRow {
  id: string;
  split: DatasetSplit;
  source: 'revit-host' | 'ifc-import';
  projectGroup: string;
  kind: Candidate['kind'];
  messages: [
    { role: 'system'; content: string },
    { role: 'user'; content: string },
    { role: 'assistant'; content: string },
  ];
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const round6 = (n: number) => Number(n.toFixed(6));
const isSha256 = (value: string) => /^[a-f0-9]{64}$/.test(value);
const normalizeGroup = (value: string) => (isSha256(value.trim()) ? value.trim() : hash(value.trim()));

const BUILTIN_LEAK_PATTERNS: { name: string; regex: RegExp }[] = [
  { name: 'host-path', regex: /(?:\/Users\/|\/home\/|[A-Za-z]:\\\\)/ },
  { name: 'source-extension', regex: /\.(?:rvt|ifc|dwg)\b/i },
  { name: 'raw-uuid', regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
];

const SYSTEM_QA = SYSTEM_PROMPTS['text-qa'];
const SYSTEM_QRA = SYSTEM_PROMPTS['text-qra'];

/** One verifiable-reward item: prompt inputs plus frozen reference, scored by REWARD_VERSION. */
export interface RlvrRow {
  id: string;
  split: DatasetSplit;
  source: 'revit-host' | 'ifc-import';
  projectGroup: string;
  kind: Candidate['kind'];
  question: string;
  evidence: object;
  reference: { answer: string | number | boolean; plan: PlanStep[]; executionDigest: string };
  scorer: typeof REWARD_VERSION;
  toolset: typeof PROJECT_TOOLSET;
}

export interface PreferenceRow extends PreferencePair {
  id: string;
  split: DatasetSplit;
  projectGroup: string;
  kind: Candidate['kind'];
  prompt: Message[];
}

/** Build a deterministic, verifiable computation trace for any project candidate. */
export function buildCandidateTrace(candidate: Candidate): { trace: string[]; rationale: string } {
  const ev = candidate.evidence as Record<string, any>;
  switch (candidate.kind) {
    case 'attribute':
      if (ev.quantity === 'seriesResistance') {
        const terms = ev.layers.map((layer: { widthM: number; conductivityWmK: number }) =>
          layer.widthM + ' / ' + layer.conductivityWmK);
        return {
          trace: [terms.join(' + ') + ' ≈ ' + candidate.answer + ' m²K/W'],
          rationale: '逐层用厚度（m）除以导热系数（W/(m·K)），求和后保留六位小数。忽略表面热阻和热桥。',
        };
      }
      if (ev.materialObservation) {
        const observation = ev.object + ' 的' + ev.materialObservation + '为 ' + ev.value + ' ' + ev.unit;
        return { trace: [observation], rationale: '按 Revit 材料与构造记录，' + observation + '。' };
      }
      if (typeof ev.value === 'number') {
        return {
          trace: [`读取 ${ev.object} 的 ${ev.owner === 'type' ? '类型' : '实例'}参数 ${ev.key} = ${ev.value} ${ev.unit}（${ev.quantity}）`],
          rationale: `证据直接记录 ${ev.object} 的参数 ${ev.key}，按 ${ev.unit} 计为 ${ev.value}。`,
        };
      }
      return {
        trace: [`读取 ${ev.object} 的 ${ev.owner === 'type' ? '类型' : '实例'}参数 ${ev.key} = ${ev.metres} m`],
        rationale: `证据直接记录 ${ev.object} 的参数 ${ev.key} 为 ${ev.metres} 米。`,
      };
    case 'text-attribute':
      return {
        trace: [`读取 ${ev.object} 的 ${ev.owner === 'type' ? '类型' : '实例'}文本属性 ${ev.key} 的规范化值 = ${ev.value}`],
        rationale: `证据记录规范化后的文本属性 ${ev.key} 为“${ev.value}”。该值是模型原文观测，不是工程判定。`,
      };
    case 'link-status':
      return {
        trace: [`读取 ${ev.object}（${ev.category}）的 Revit 链接文件状态 = ${candidate.answer}`],
        rationale: `证据记录链接实例 ${ev.object} 的文件状态为 ${candidate.answer}；该状态只说明宿主导出时的链接加载情况。`,
      };
    case 'link-offset':
      return {
        trace: [`读取 ${ev.object}（${ev.category}）的平移向量 [${(ev.translationM as number[]).join(', ')}] m`,
          `计算向量长度 = ${candidate.answer} m`],
        rationale: `按三维欧氏距离计算链接实例平移向量的长度并保留六位小数，得到 ${candidate.answer} 米；不等同于到某个构件的距离或碰撞结论。`,
      };
    case 'conversion':
      if (typeof ev.feet === 'number') {
        return {
          trace: [
            `读取 ${ev.object} 参数 ${ev.key} = ${ev.feet} ft`,
            `换算为毫米：${ev.feet} × 304.8 = ${candidate.answer} mm`,
          ],
          rationale: `按 1 ft = 304.8 mm 换算得到 ${candidate.answer} 毫米。`,
        };
      }
      return {
        trace: [
          `读取 ${ev.object} 参数 ${ev.key} = ${ev.metres} m`,
          `换算为毫米：${ev.metres} × 1000 = ${candidate.answer} mm`,
        ],
        rationale: `按 1 m = 1000 mm 换算得到 ${candidate.answer} 毫米。`,
      };
    case 'relation':
      return {
        trace: [`读取 ${ev.object}（${ev.category}）的原生关系边集合，对应目标标识为 ${candidate.answer}`],
        rationale: `证据中 ${ev.object} 的关系边指向 ${candidate.answer}。`,
      };
    case 'two-hop': {
      const [child, host] = ev.nodes as [{ object: string; edges: Record<string, string> }, { object: string; edges: Record<string, string> }];
      if (ev.nodes.length === 4) return {
        trace: [child.edges.portOwner + ' → ' + host.edges.portOwner + ' → ' + candidate.answer],
        rationale: '四个端口属于同一系统，两对端口分别互相连接，中间两个端口属于同一构件。',
      };
      if (child.edges.connectedPort) return {
        trace: [child.object + ' → ' + host.object + ' → ' + candidate.answer],
        rationale: '由双向确认的物理连接找到对端，再读取该端口所属构件。',
      };
      return {
        trace: [
          `第一跳：${child.object} --hostedBy--> ${host.object}`,
          `第二跳：${host.object} --belongsToLevel--> ${candidate.answer}`,
        ],
        rationale: `${child.object} 宿主为 ${host.object}，该宿主所属楼层为 ${candidate.answer}。`,
      };
    }
    case 'count':
      return {
        trace: [`统计清单中不同 ${ev.category} 实例集合（共 ${(ev.objects as string[]).length} 项）`],
        rationale: `清单共列出 ${candidate.answer} 个不同的${ev.category}实例。`,
      };
    case 'filtered-count': {
      const rows = ev.rows as { object: string; category: string; level: string }[];
      return {
        trace: [
          `遍历所列 ${rows.length} 条对象记录，按目标楼层与类别同时筛选`,
          `满足双条件的对象数量为 ${candidate.answer}`,
        ],
        rationale: `在所列 ${rows.length} 个对象中同时满足指定楼层与类别条件的有 ${candidate.answer} 个。`,
      };
    }
    case 'room-side':
      return {
        trace: [`读取 ${ev.object} 的房间端点绑定记录，对应房间标识为 ${candidate.answer}`],
        rationale: `证据中该侧端点已绑定到房间 ${candidate.answer}。`,
      };
    case 'missing-room':
      return {
        trace: [`读取 ${ev.object} 的房间端点记录，未形成有效绑定，状态码为 ${candidate.answer}`],
        rationale: `证据未绑定有效房间，按显式状态码返回 ${candidate.answer}，不推断室外或邻接关系。`,
      };
    case 'boundary-count': {
      const walls = ev.walls as string[];
      return {
        trace: [`统计房间 ${ev.room} 的不同边界墙引用：[${walls.join(', ')}]（共 ${walls.length} 个）`],
        rationale: `房间 ${ev.room} 在所列记录中共引用 ${candidate.answer} 个不同的墙对象。`,
      };
    }
    case 'door-distance':
    case 'door-reachable':
    case 'mandatory-door':
    case 'room-components': {
      const { answer, trace } = solveRoute(candidate.kind, candidate.evidence as Parameters<typeof solveRoute>[1]);
      if (answer !== candidate.answer) throw Error('门网络复算不一致');
      return { trace, rationale: trace.join('。') + '。据此答案为' + answer + '。' };
    }
    case 'neighbor-count': {
      const edges = ev.edges as { door: string; rooms: [string, string] }[];
      return {
        trace: [
          `遍历 ${edges.length} 条门邻接边并对相邻房间去重`,
          `得到 ${candidate.answer} 个不同的直接相邻房间`,
        ],
        rationale: `按所列门的两侧绑定去重后共有 ${candidate.answer} 个直接相邻房间。`,
      };
    }
    case 'room-chain': {
      const edges = ev.edges as { door: string; rooms: [string, string] }[];
      return {
        trace: [
          `在所列 ${edges.length} 条无向门邻接边中按门序执行两跳遍历`,
          `最终到达房间 ${candidate.answer}`,
        ],
        rationale: `沿指定两扇门对应的无向边依次跳转，终点房间为 ${candidate.answer}。`,
      };
    }
    case 'footprint-area': {
      const rings = ev.ringsM as [number, number][][];
      const outerArea = round6(polygonArea([rings[0]]));
      const holeAreas = rings.slice(1).map(ring => round6(polygonArea([ring])));
      const net = round6(outerArea - holeAreas.reduce((s, a) => s + a, 0));
      if (typeof candidate.answer !== 'number' || Math.abs(net - candidate.answer) > 1e-5)
        throw new Error('轮廓面积计算轨迹与答案不一致');
      const trace = [`计算 ${ev.room} 外环面积 = ${outerArea} m²`];
      if (holeAreas.length) trace.push(`扣减 ${holeAreas.length} 个孔洞面积 [${holeAreas.join(', ')}] m²`);
      trace.push(`净水平投影面积 = ${candidate.answer} m²`);
      return {
        trace,
        rationale: holeAreas.length
          ? `${ev.room} 外环面积 ${outerArea} m² 扣减孔洞后净面积为 ${candidate.answer} m²。`
          : `${ev.room} 无孔洞，水平投影面积为 ${candidate.answer} m²。`,
      };
    }
    case 'projection-area': {
      const [low, high] = ev.footprints as [{ room: string; elevationM: number }, { room: string; elevationM: number }];
      const dz = round6(high.elevationM - low.elevationM);
      return {
        trace: [
          `对齐同一局部米制坐标系下的 ${low.room}（标高 ${low.elevationM} m）与 ${high.room}（标高 ${high.elevationM} m），高差 ${dz} m`,
          `计算两多边形水平投影交集面积 = ${candidate.answer} m²`,
        ],
        rationale: `${low.room} 与 ${high.room} 的水平投影交集面积为 ${candidate.answer} m²。`,
      };
    }
    case 'higher-level': {
      const [a, b] = ev.pair as [{ room: string; projectElevationM: number }, { room: string; projectElevationM: number }];
      return {
        trace: [
          `比较 ${a.room}（${a.projectElevationM} m）与 ${b.room}（${b.projectElevationM} m）的项目标高`,
          `较高标高对应房间为 ${candidate.answer}`,
        ],
        rationale: `${candidate.answer} 所属项目标高更高。`,
      };
    }
    case 'vertical-overlap': {
      const src = ev.sourceIntervals as { startM: number; endM: number }[];
      const tgt = ev.targetIntervals as { startM: number; endM: number }[];
      return {
        trace: [
          `规范化并对齐同轴竖向区间：源 ${src.length} 段、目标 ${tgt.length} 段（相对局部起点，单位 m）`,
          `求两组区间的交集并累加总长度 = ${candidate.answer} m`,
        ],
        rationale: `在给定竖向直线上，源对象与目标对象的同轴区间交集总长度为 ${candidate.answer} 米；该长度仅描述一维交段，不代表三维交叠体积。`,
      };
    }
    case 'change-kind':
      return {
        trace: [`读取对象 ${ev.object}（${ev.category}）的跨版本变更记录，变更类型为 ${candidate.answer}`],
        rationale: `证据记录 ${ev.object} 在前后版本中的受控变更类型为 ${candidate.answer}。`,
      };
    case 'change-field':
      return {
        trace: [
          `读取对象 ${ev.object} 的字段 ${ev.delta.field} 变更记录：旧值 ${ev.delta.before} -> 新值 ${ev.delta.after}`,
        ],
        rationale: `证据记录字段 ${ev.delta.field} 变更后的新值为 ${candidate.answer}。`,
      };
    case 'change-impact':
      return {
        trace: [
          `统计对象 ${ev.object}（${ev.kind}）的受影响宿主子对象列表（共 ${(ev.impactedChildren as string[]).length} 项）`,
        ],
        rationale: `证据中受 ${ev.object} 变更波及的宿主子对象共有 ${candidate.answer} 个。`,
      };
    case 'change-count': {
      const events = ev.events as { kind: string }[];
      const matchKind = candidate.question.match(/类型为 (added|deleted|modified|recreated) 的对象有几个/)?.[1] ?? '';
      return {
        trace: [
          `在所列 ${events.length} 条跨版本变更记录中筛选类型为 ${matchKind} 的条目`,
          `匹配对象共 ${candidate.answer} 个`,
        ],
        rationale: `按变更类型 ${matchKind} 筛选后共有 ${candidate.answer} 个对象。`,
      };
    }
  }
}

function assignSplit(groupHash: string, pinned: Map<string, 'train' | 'val' | 'test'>): 'train' | 'val' | 'test' {
  const fixed = pinned.get(groupHash);
  if (fixed) return fixed;
  const bucket = parseInt(groupHash.slice(0, 8), 16) % 100;
  if (bucket < 70) return 'train';
  if (bucket < 85) return 'val';
  return 'test';
}

function auditRow(serialized: string, forbidPatterns: string[]) {
  for (const { name, regex } of BUILTIN_LEAK_PATTERNS) {
    if (regex.test(serialized)) throw new Error('脱敏审计未通过：检测到 ' + name);
  }
  for (const token of forbidPatterns) {
    if (token && serialized.includes(token)) throw new Error('脱敏审计未通过：命中禁用词');
  }
}

/**
 * Package one or more `bim-dataset project` review directories into frozen,
 * project-group-isolated, de-identification-audited Text-QA & Text-QRA datasets.
 */
export function packageProjectDataset(reviewDirs: string[], options: PackageOptions = {}) {
  if (!reviewDirs.length) throw new Error('至少需要一个审核输出目录');
  const approved = new Set((options.approvedGroups ?? []).map(normalizeGroup));
  const pinned = new Map<string, 'train' | 'val' | 'test'>(
    Object.entries(options.groupSplits ?? {}).map(([k, v]) => [normalizeGroup(k), v]),
  );
  const forbid = options.forbidPatterns ?? [];
  const capPerKind = options.maxPerKindPerReview;
  if (capPerKind !== undefined && (!Number.isSafeInteger(capPerKind) || capPerKind < 1)) {
    throw new Error('maxPerKindPerReview 必须为正整数');
  }

  const empty = () => ({ 'text-qa': [] as PackagedRow[], 'text-qra': [] as PackagedRow[], 'pal-qra': [] as PackagedRow[] });
  const splits: Record<DatasetSplit, Record<PackageView, PackagedRow[]>> = {
    train: empty(), val: empty(), test: empty(), 'dev-unapproved': empty(),
  };
  const preference: Record<DatasetSplit, PreferenceRow[]> = { train: [], val: [], test: [], 'dev-unapproved': [] };
  const rlvr: Record<DatasetSplit, RlvrRow[]> = { train: [], val: [], test: [], 'dev-unapproved': [] };
  const byPerturbation: Record<string, number> = {};
  const seenByGroup = new Map<string, Set<string>>();
  const groupToSplit = new Map<string, DatasetSplit>();
  const bySource: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  let totalRead = 0;
  let deduplicated = 0;
  let cappedOut = 0;
  let emitted = 0;

  for (const dir of reviewDirs) {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const isProjectReview = manifest?.version === 4;
    const isChangeReview = manifest?.version === 1 && manifest?.byChangeKind &&
      typeof manifest.beforeRevisionDigest === 'string' && typeof manifest.afterRevisionDigest === 'string';
    if ((!isProjectReview && !isChangeReview) || typeof manifest.projectGroup !== 'string' || !isSha256(manifest.projectGroup))
      throw new Error('无效的项目审核清单：' + dir);
    const source: 'revit-host' | 'ifc-import' = manifest.source === 'ifc-import' ? 'ifc-import' : 'revit-host';
    const group: string = manifest.projectGroup;
    const isApproved = manifest.trainingPermission === 'approved' || approved.has(group);
    if (!isApproved && !options.allowPending)
      throw new Error('项目组未获训练授权，拒绝冻结打包：' + group.slice(0, 12));

    const split: DatasetSplit = isApproved ? assignSplit(group, pinned) : 'dev-unapproved';
    const prevSplit = groupToSplit.get(group);
    if (prevSplit && prevSplit !== split)
      throw new Error('同一项目组被分配到不同集合：' + group.slice(0, 12));
    groupToSplit.set(group, split);

    let groupSeen = seenByGroup.get(group);
    if (!groupSeen) { groupSeen = new Set<string>(); seenByGroup.set(group, groupSeen); }

    const raw = readFileSync(join(dir, 'candidates.jsonl'), 'utf8');
    let selectedItems: Array<{ candidate: Candidate; contentKey: string }>;
    if (capPerKind === undefined) {
      selectedItems = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        totalRead++;
        const candidate = JSON.parse(line) as Candidate;
        const contentKey = hash(JSON.stringify([candidate.kind, candidate.question, candidate.evidence, candidate.answer]));
        if (groupSeen.has(contentKey)) { deduplicated++; continue; }
        groupSeen.add(contentKey);
        selectedItems.push({ candidate, contentKey });
      }
    } else {
      const byKindLocal = new Map<string, Array<{ candidate: Candidate; contentKey: string }>>();
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        totalRead++;
        const candidate = JSON.parse(line) as Candidate;
        const contentKey = hash(JSON.stringify([candidate.kind, candidate.question, candidate.evidence, candidate.answer]));
        if (groupSeen.has(contentKey)) { deduplicated++; continue; }
        groupSeen.add(contentKey);
        let bucket = byKindLocal.get(candidate.kind);
        if (!bucket) { bucket = []; byKindLocal.set(candidate.kind, bucket); }
        bucket.push({ candidate, contentKey });
      }
      selectedItems = [];
      for (const bucket of byKindLocal.values()) {
        if (bucket.length > capPerKind) {
          bucket.sort((a, b) => a.contentKey.localeCompare(b.contentKey));
          cappedOut += bucket.length - capPerKind;
          selectedItems.push(...bucket.slice(0, capPerKind));
        } else {
          selectedItems.push(...bucket);
        }
      }
    }
    for (const { candidate, contentKey } of selectedItems) {
      emitted++;

      const { trace, rationale } = buildCandidateTrace(candidate);
      const user = JSON.stringify({ kind: candidate.kind, question: candidate.question, evidence: candidate.evidence });
      const id = 'bim-' + contentKey.slice(0, 16);

      const qaRow: PackagedRow = {
        id, split, source, projectGroup: group, kind: candidate.kind,
        messages: [
          { role: 'system', content: SYSTEM_QA },
          { role: 'user', content: user },
          { role: 'assistant', content: JSON.stringify({ answer: candidate.answer }) },
        ],
      };
      const qraRow: PackagedRow = {
        id, split, source, projectGroup: group, kind: candidate.kind,
        messages: [
          { role: 'system', content: SYSTEM_QRA },
          { role: 'user', content: user },
          { role: 'assistant', content: JSON.stringify({ answer: candidate.answer, trace, rationale }) },
        ],
      };
      auditRow(JSON.stringify(qaRow), forbid);
      auditRow(JSON.stringify(qraRow), forbid);

      const { plan, execution } = verifiedReferencePlan(candidate);
      if (execution.status !== 'executed') throw new Error('参考计划未执行');
      const palRow: PackagedRow = {
        id, split, source, projectGroup: group, kind: candidate.kind,
        messages: [
          ...projectMessages(candidate, 'pal-qra') as [PackagedRow['messages'][0], PackagedRow['messages'][1]],
          { role: 'assistant', content: JSON.stringify({ plan, rationale }) },
        ],
      };
      const rlvrRow: RlvrRow = {
        id, split, source, projectGroup: group, kind: candidate.kind, question: candidate.question,
        evidence: candidate.evidence,
        reference: { answer: candidate.answer, plan, executionDigest: execution.executionDigest },
        scorer: REWARD_VERSION, toolset: PROJECT_TOOLSET,
      };
      const pairs: PreferenceRow[] = buildPreferencePairs(candidate, { trace, rationale }).map(pair => ({
        ...pair, id: id + '-' + pair.view, split, projectGroup: group, kind: candidate.kind,
        prompt: projectMessages(candidate, pair.view),
      }));
      auditRow(JSON.stringify(palRow), forbid);
      auditRow(JSON.stringify(rlvrRow), forbid);
      for (const pair of pairs) auditRow(JSON.stringify(pair), forbid);

      splits[split]['text-qa'].push(qaRow);
      splits[split]['text-qra'].push(qraRow);
      splits[split]['pal-qra'].push(palRow);
      rlvr[split].push(rlvrRow);
      for (const pair of pairs) {
        preference[split].push(pair);
        byPerturbation[pair.perturbation] = (byPerturbation[pair.perturbation] ?? 0) + 1;
      }
      bySource[source] = (bySource[source] ?? 0) + 1;
      byKind[candidate.kind] = (byKind[candidate.kind] ?? 0) + 1;
    }
  }

  const splitCounts: Record<string, number> = {};
  const splitGroups: Record<string, string[]> = {};
  for (const [group, split] of groupToSplit) {
    if (!splitGroups[split]) splitGroups[split] = [];
    splitGroups[split].push(group);
  }
  for (const split of Object.keys(splits) as DatasetSplit[]) {
    const count = splits[split]['text-qa'].length;
    if (count > 0) splitCounts[split] = count;
  }

  return {
    manifest: {
      version: 2,
      auditPassed: true,
      rewardVersion: REWARD_VERSION,
      toolset: PROJECT_TOOLSET,
      totalRead,
      deduplicated,
      ...(capPerKind !== undefined ? { maxPerKindPerReview: capPerKind, cappedOut } : {}),
      emitted,
      bySource,
      byKind,
      byPerturbation,
      splitCounts,
      splitGroups,
    },
    splits,
    preference,
    rlvr,
  };
}
