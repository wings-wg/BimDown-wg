import { polygonArea } from '../area/index.js';
import { executePlan, pointersOfKind, projectTools, sameAnswer, verifiedReferencePlan, type PlanStep } from './pal-tools.js';
import { scoreProjectResponse, type ProjectView } from './project-reward.js';
import type { Candidate } from './project.js';

export type Perturbation =
  | 'reversed-connectivity' | 'off-by-one' | 'unit-confusion' | 'holes-not-subtracted' | 'lower-area-as-intersection' | 'single-filter' | 'double-count'
  | 'parallel-doors-not-deduplicated' | 'wrong-edge' | 'stopped-after-one-hop' | 'stopped-at-middle-room'
  | 'other-side' | 'inferred-exterior' | 'reversed-elevation' | 'wrong-evidence-pointer' | 'unregistered-tool-version'
  | 'wrong-link-status' | 'wrong-vector-length' | 'source-length-as-overlap'
  | 'wrong-change-kind' | 'before-instead-of-after';

export type PreferencePair = {
  view: ProjectView;
  perturbation: Perturbation;
  chosen: string;
  rejected: string;
  chosenReward: number;
  rejectedReward: number;
};

const round6 = (n: number) => Number(n.toFixed(6));

/** Single controlled error per candidate. Returns undefined when no realistic distinct error exists. */
function perturbAnswer(candidate: Candidate): { answer: string | number | boolean; perturbation: Perturbation; note: string } | undefined {
  const ev = candidate.evidence as Record<string, any>;
  const answer = candidate.answer;
  switch (candidate.kind) {
    case 'door-distance':
    case 'room-components':
      return { answer: Number(answer) + 1, perturbation: 'off-by-one', note: '计数时多计一个' };
    case 'door-reachable':
    case 'mandatory-door':
      return { answer: answer === '是' ? '否' : '是', perturbation: 'reversed-connectivity', note: '将连通判断反转' };
    case 'attribute': {
      if (typeof ev.metres === 'number')
        return { answer: round6(ev.metres * 1000), perturbation: 'unit-confusion', note: '把毫米数值当作米输出' };
      if (typeof ev.value !== 'number') return undefined;
      // Canonical SI = internal raw * factor for the Revit quantities below.
      const internalFactors: Record<string, number> = {
        flow: 0.028316846592, velocity: 0.3048, pressure: 1 / 0.3048,
        friction: 1 / 0.09290304, roughness: 0.3048, power: 0.09290304,
        airflowDensity: 0.3048,
      };
      const factor = internalFactors[ev.quantity];
      const wrong = ev.quantity === 'area' ? round6(ev.value / 0.09290304)
        : ev.quantity === 'volume' ? round6(ev.value / 0.028316846592)
        : ev.quantity === 'angle' ? round6(ev.value * 180 / Math.PI)
        : factor !== undefined ? round6(ev.value / factor) : ev.value + 1;
      if (!Number.isFinite(wrong) || wrong === ev.value) return undefined;
      const note = ev.quantity === 'area' || ev.quantity === 'volume' ? '误把平方英尺或立方英尺的数值当作公制值输出'
        : ev.quantity === 'angle' ? '把弧度值当作角度值输出'
        : factor !== undefined ? '把英制内部单位的数值当作已换算的公制值输出' : '读取了错误的数值量';
      return { answer: wrong, perturbation: 'unit-confusion', note };
    }
    case 'text-attribute':
      // No safe single-token perturbation exists for arbitrary normalized text; PAL pairs still use a wrong pointer.
      return undefined;
    case 'link-status':
      return { answer: ev.status === 'Loaded' ? 'Unloaded' : 'Loaded', perturbation: 'wrong-link-status',
        note: '把链接实例的文件加载状态判为另一种状态' };
    case 'link-offset':
      return { answer: round6((answer as number) + 1), perturbation: 'wrong-vector-length',
        note: '把平移向量的长度多计 1 米' };
    case 'conversion':
      return typeof ev.feet === 'number'
        ? { answer: round6(ev.feet * 1000), perturbation: 'unit-confusion', note: '把英尺当作米换算' }
        : { answer: round6(ev.metres * 100), perturbation: 'unit-confusion', note: '按厘米换算' };
    case 'footprint-area': {
      if ((ev.ringsM as unknown[]).length < 2) return undefined;
      return { answer: round6(polygonArea([ev.ringsM[0]])), perturbation: 'holes-not-subtracted', note: '未扣减孔洞' };
    }
    case 'projection-area':
      return { answer: round6(polygonArea(ev.footprints[0].ringsM)), perturbation: 'lower-area-as-intersection',
        note: '把较低房间面积当作交集' };
    case 'filtered-count': {
      const level = candidate.question.match(/所属楼层为 (\S+) 且/)?.[1];
      return { answer: (ev.rows as any[]).filter(r => r.level === level).length, perturbation: 'single-filter',
        note: '只按楼层筛选，遗漏类别条件' };
    }
    case 'count':
    case 'boundary-count':
      return { answer: (answer as number) + 1, perturbation: 'double-count', note: '重复计入一个对象' };
    case 'neighbor-count': {
      const room = candidate.question.match(/两侧绑定，(E\d+) 与/)?.[1];
      const edges = (ev.edges as any[]).filter(e => e.rooms.includes(room)).length;
      return { answer: edges !== answer ? edges : (answer as number) + 1, perturbation: 'parallel-doors-not-deduplicated',
        note: '按门数而非不同房间计数' };
    }
    case 'relation': {
      const other = Object.values(ev.edges as Record<string, string>).find(v => v !== answer);
      return other ? { answer: other, perturbation: 'wrong-edge', note: '读取了另一条关系边' } : undefined;
    }
    case 'two-hop':
      if (ev.nodes.length === 4)
        return { answer: ev.nodes[1].edges.portOwner, perturbation: 'stopped-after-one-hop', note: '仅返回中间构件' };
      if (ev.nodes[0].edges.connectedPort)
        return { answer: ev.nodes[0].edges.connectedPort, perturbation: 'stopped-after-one-hop', note: '仅返回对端端口' };
      return { answer: ev.nodes[0].edges.hostedBy, perturbation: 'stopped-after-one-hop', note: '只走了一跳，返回宿主' };
    case 'room-chain': {
      const [a, b] = ev.edges as { rooms: string[] }[];
      const middle = a.rooms.find(r => b.rooms.includes(r));
      return middle && middle !== answer ? { answer: middle, perturbation: 'stopped-at-middle-room', note: '停在中间房间' } : undefined;
    }
    case 'room-side': {
      const label = candidate.question.match(/的 (FromRoom|ToRoom) 对应/)?.[1];
      const other = label === 'FromRoom' ? ev.to : ev.from;
      const value = other?.room ?? other?.status;
      return value && value !== answer ? { answer: value, perturbation: 'other-side', note: '读取了门的另一侧' } : undefined;
    }
    case 'missing-room': {
      const label = candidate.question.match(/的 (FromRoom|ToRoom) 对应/)?.[1];
      const other = label === 'FromRoom' ? ev.to : label === 'ToRoom' ? ev.from : undefined;
      if (other?.room) return { answer: other.room, perturbation: 'other-side', note: '用另一侧房间填补缺失绑定' };
      return { answer: 'exterior', perturbation: 'inferred-exterior', note: '把未绑定一侧推断为室外' };
    }
    case 'higher-level': {
      const other = (ev.pair as { room: string }[]).find(p => p.room !== answer)?.room;
      return other ? { answer: other, perturbation: 'reversed-elevation', note: '比较方向颠倒' } : undefined;
    }
    case 'vertical-overlap': {
      const srcLen = round6((ev.sourceIntervals as { startM: number; endM: number }[])
        .reduce((sum, seg) => sum + (seg.endM - seg.startM), 0));
      const wrong = Math.abs(srcLen - (answer as number)) > 1e-6 ? srcLen : round6((answer as number) + 1);
      return {
        answer: wrong,
        perturbation: 'source-length-as-overlap',
        note: Math.abs(srcLen - (answer as number)) > 1e-6
          ? '把源对象自身竖向总长误当作双方交集长度'
          : '把竖向交集总长多计 1 米',
      };
    }
    case 'change-kind': {
      const alt: Record<string, string> = { recreated: 'modified', modified: 'recreated', added: 'deleted', deleted: 'added' };
      const wrong = alt[String(answer)] ?? 'modified';
      return { answer: wrong, perturbation: 'wrong-change-kind', note: '混淆了跨版本变更类型（例如修改与复制重建）' };
    }
    case 'change-field': {
      const delta = ev.delta as { before: string | number | boolean | null; after: string | number | boolean };
      if (delta.before !== null && delta.before !== delta.after) {
        return { answer: delta.before, perturbation: 'before-instead-of-after', note: '误把变更前的旧值当作变更后的新值输出' };
      }
      if (typeof answer === 'boolean') {
        return { answer: !answer, perturbation: 'before-instead-of-after', note: '把变更后的布尔值取反' };
      }
      if (typeof answer === 'number') {
        return { answer: round6(answer + 1), perturbation: 'off-by-one', note: '把变更后的数值多计 1' };
      }
      return undefined;
    }
    case 'change-impact':
      return { answer: (answer as number) + 1, perturbation: 'double-count', note: '多计了一个受影响的宿主子对象' };
    case 'change-count': {
      const total = (ev.events as unknown[]).length;
      if (total !== answer) {
        return { answer: total, perturbation: 'single-filter', note: '统计了全部变更事件，未按指定变更类型筛选' };
      }
      return { answer: (answer as number) + 1, perturbation: 'double-count', note: '多计了一个变更对象' };
    }
  }
}

/** Prefer a kind-valid wrong pointer whose execution yields a wrong answer; else downgrade the tool version. */
function perturbPlan(candidate: Candidate, plan: PlanStep[]): { plan: PlanStep[]; perturbation: Perturbation } {
  const step = plan[0];
  const tool = projectTools.get(step.tool)!;
  for (const [port, kind] of Object.entries(tool.inputs)) {
    for (const pointer of pointersOfKind(candidate.evidence, kind)) {
      if (pointer === step.inputs[port]) continue;
      const altered = [{ ...step, inputs: { ...step.inputs, [port]: pointer } }];
      const run = executePlan(candidate.evidence, altered);
      if (run.status === 'executed' && !sameAnswer(run.result, candidate.answer))
        return { plan: altered, perturbation: 'wrong-evidence-pointer' };
    }
  }
  return { plan: [{ ...step, tool: step.tool.replace(/@\d+$/, '@0') }], perturbation: 'unregistered-tool-version' };
}

/** Build verified text-QRA and PAL-QRA preference pairs. Every pair is re-scored with the reward function. */
export function buildPreferencePairs(candidate: Candidate, chosenQra: { trace: string[]; rationale: string }): PreferencePair[] {
  const pairs: PreferencePair[] = [];
  const text = perturbAnswer(candidate);
  if (text) {
    const chosen = JSON.stringify({ answer: candidate.answer, ...chosenQra });
    const rejected = JSON.stringify({ answer: text.answer, trace: [text.note], rationale: text.note + '，得到 ' + text.answer + '。' });
    const c = scoreProjectResponse(candidate, chosen, 'text-qra');
    const r = scoreProjectResponse(candidate, rejected, 'text-qra');
    if (c.correct && !r.correct)
      pairs.push({ view: 'text-qra', perturbation: text.perturbation, chosen, rejected, chosenReward: c.reward, rejectedReward: r.reward });
  }
  const { plan } = verifiedReferencePlan(candidate);
  const wrong = perturbPlan(candidate, plan);
  const rationale = '按注册工具契约引用证据。';
  const chosen = JSON.stringify({ plan, rationale });
  const rejected = JSON.stringify({ plan: wrong.plan, rationale });
  const c = scoreProjectResponse(candidate, chosen, 'pal-qra');
  const r = scoreProjectResponse(candidate, rejected, 'pal-qra');
  if (!c.correct || r.correct) throw new Error('PAL 偏好对未通过奖励复核：' + candidate.kind);
  pairs.push({ view: 'pal-qra', perturbation: wrong.perturbation, chosen, rejected, chosenReward: c.reward, rejectedReward: r.reward });
  return pairs;
}
