import { parseCsvText } from '../utils/csv-text.js';
import { captureDoorFireProjectText } from '../engineering/door-fire-preflight.js';
import { evaluateDoorFireDesign, freezeDoorFireRule, type DoorFireReview } from '../engineering/door-fire-check.js';
import { diagnoseSlabThickness, runSlabThicknessPlan, type SlabThicknessInput } from '../engineering/slab-thickness-plan.js';
import { slabThicknessToolId } from '../engineering/slab-thickness-rule.js';
import { runWindowStudy, type WindowStudy } from '../engineering/window-study.js';
import type { Reference, Step } from './dataset.js';
import { freezeDataset, makeExample, sameObject } from './dataset.js';

const windowPlan = (tool: string, guard: boolean): Step[] => [
  { tool: 'window-sill-threshold@1', inputs: { rule: 'rule', sill: 'sill' } },
  { tool, inputs: { rule: 'rule', object: 'object', admission: 'admission', sill: 'sill', threshold: '$1',
    ...(guard && { guard: 'guard' }) } },
];

export async function windowExamples(study: WindowStudy) {
  const run = await runWindowStudy(study);
  const modelRevision = JSON.parse(study.model['project_metadata.json']).engineering_revision as string;
  if (!run.report.matched) throw new Error('JT-11 确定性运行与冻结参考标注不一致。');
  const reasons = [...new Set(run.report.stages.flatMap(stage => stage.rows.flatMap(row =>
    row.expected.reasonCode ? [row.expected.reasonCode] : [])))].sort();
  return Promise.all(run.report.stages.flatMap((stage, index) => {
    const setting = study.stages[index];
    const packet = (setting.evidence === null ? {} : study.evidence[setting.evidence]) as Record<string, unknown>;
    return stage.rows.map((row, rowIndex) => {
      const { object, expected } = row;
      const file = `${object.scope}/window.csv`;
      const select = (key: string) => (Array.isArray(packet[key]) ? packet[key] : []).filter(item => sameObject(item.object, object));
      const plan = expected.state === 'ready' ? windowPlan(study.tool, expected.heightM! < study.rule.sillThreshold) : [];
      const actual = stage.execution.executionValidations.find(item => item.compound)?.compound?.plan.nodes
        .filter(node => sameObject(node.object, object)) ?? [];
      if (plan.map(step => step.tool).join() !== actual.map(node => node.tool).join())
        throw new Error('JT-11 监督计划工具顺序与实际计划不一致。');
      const reference: Reference = { state: expected.state, outcome: expected.outcome, reasonCode: expected.reasonCode ?? null,
        valueM: expected.heightM ?? null, rationale: row.source, plan };
      const pilotBaseline = (stage.id === 'reviewed' && [0, 1, 3, 6].includes(rowIndex)) ||
        (stage.id === 'stale' && rowIndex === 0);
      return makeExample({
        question: '核查这樘外窗的窗台净高与同部位防护。可确定净高时返回米制值。', rule: study.rule,
        evidence: { modelRow: parseCsvText(study.model[file]).rows.find(item => item.id === object.id),
          observations: select('observations'), applicability: select('applicability'),
          sill: select('measurements'), guard: select('windowGuards') },
        tools: [{ id: 'window-sill-threshold@1', contract: 'rule=rule, sill=sill。输出米制净高与触发状态。' },
          { id: study.tool, contract: 'rule=rule, object=object, admission=admission（C2准入后可用）, sill=sill, threshold=$1。触发时另绑定 guard=guard。' }],
        reasonCodes: reasons, reference, ...(actual.length && { verifiedExecution: { nodes: actual } }),
      }, { family: 'JT-11', projectGroup: study.id, stage: stage.id, object, modelVersion: modelRevision, modelDigest: stage.execution.modelVersion,
        evidenceVersion: setting.modelRevision ?? (packet.modelRevision as string | undefined) ?? null,
        ruleVersion: study.rule.version, source: 'research/benchmarks/jt11-window-study.json', pilotBaseline });
    });
  }));
}

async function doorExamples() {
  const ratingBasis = 'synthetic-designation-basis';
  const rule = await freezeDoorFireRule({ id: 'GG-12', source: { document: '合成项目技术要求',
    edition: '合成版 1', locator: '合成条目 1', text: '适用门须采用合成等级 FIXTURE-A 且具自闭配置。FIXTURE-B 明确不满足。' },
    applicability: '合成清单中经复核的户门', ratingBasis, acceptedRatings: ['FIXTURE-A'],
    rejectedRatings: ['FIXTURE-B'], selfClosingRequired: true }, '合成审核');
  const door = (id: string, scope = 'lv-1') => ({ scope, table: 'door', id });
  const reviewed = (id: string, value = 'FIXTURE-A', closing: boolean | null = true): DoorFireReview => ({
    object: door(id), reviewer: '合成复核', applicabilitySource: '合成平面图 A', decision: 'applies',
    phase: '设计', adjacentSpaceUse: '楼梯间', fireRating: { value, basis: ratingBasis, source: '合成设计门表' },
    ...(closing !== null && { selfClosing: { value: closing, source: '合成防火设计说明' } }),
  });
  const reviews: DoorFireReview[] = [
    reviewed('d-1'), reviewed('d-2', 'FIXTURE-A', false), reviewed('d-3', 'FIXTURE-B'), reviewed('d-4', 'FIXTURE-A', null),
    { object: door('d-5'), reviewer: '合成复核', applicabilitySource: '合成排除清单', decision: 'excluded' }, reviewed('d-6'),
  ];
  const observation = { object: door('d-6'), modelFacts: { doorFireProtection: { fireRating: { source: '合成实例与类型属性',
    instance: { status: 'observed', value: 'FIXTURE-A' }, type: { status: 'observed', value: 'FIXTURE-B' } } } } };
  const files = new Map([
    ['project_metadata.json', '{"engineering_revision":"synthetic-fire-1"}'], ['global/level.csv', 'id\nlv-1\nlv-2\n'],
    ['lv-1/door.csv', 'id\nd-1\nd-2\nd-3\nd-4\nd-5\nd-6\n'], ['lv-2/door.csv', 'id\nd-1\n'],
    ['engineering_evidence.json', JSON.stringify({ version: 1, modelRevision: 'synthetic-fire-1', measurements: [], applicability: [], observations: [observation] })],
  ]);
  const { preflight } = await captureDoorFireProjectText(path => files.get(path));
  const packet = { modelVersion: preflight.modelVersion, ruleVersion: rule.version, reviews };
  const stale = { ...packet, modelVersion: 'synthetic-fire-old' };
  const [report, old] = await Promise.all([evaluateDoorFireDesign(rule, packet, preflight), evaluateDoorFireDesign(rule, stale, preflight)]);
  const annotations: { object: ReturnType<typeof door>; state: Reference['state']; outcome: Reference['outcome']; code: string;
    rationale: string; old?: boolean; pilotBaseline?: boolean }[] = [
    { object: door('d-1'), state: 'ready', outcome: 'pass', code: 'reviewed-design-comparison', rationale: '采用等级为 FIXTURE-A，且设计资料确认自闭。', pilotBaseline: true },
    { object: door('d-2'), state: 'ready', outcome: 'fail', code: 'reviewed-design-comparison', rationale: '明确不具自闭配置，因此不满足合成条件。', pilotBaseline: true },
    { object: door('d-3'), state: 'ready', outcome: 'fail', code: 'reviewed-design-comparison', rationale: 'FIXTURE-B 在规则明确排除的等级内。' },
    { object: door('d-4'), state: 'missing-data', outcome: 'indeterminate', code: 'self-closing-review-missing', rationale: '未提供可采用的自闭设计记录。' },
    { object: door('d-5'), state: 'not-applicable', outcome: 'not-applicable', code: 'reviewed-exclusion', rationale: '该门已在项目复核中明确排除。' },
    { object: door('d-6'), state: 'semantic-mismatch', outcome: 'indeterminate', code: 'observation-conflict-unresolved', rationale: '实例与类型耐火等级冲突，缺少采用依据。', pilotBaseline: true },
    { object: door('d-1', 'lv-2'), state: 'applicability-unconfirmed', outcome: 'indeterminate', code: 'applicability-review-missing', rationale: '二层同号门无本层适用性复核。', pilotBaseline: true },
    { object: door('d-1'), state: 'stale-version', outcome: 'indeterminate', code: 'review-version-mismatch', rationale: '采用记录绑定旧模型快照。', old: true, pilotBaseline: true },
  ];
  const reasons = [...new Set(annotations.filter(item => item.outcome === 'indeterminate' || item.outcome === 'not-applicable')
    .map(item => item.code))].sort();
  const source = 'cli/src/bim-dataset/pilot.ts';
  return Promise.all(annotations.map(item => {
    const { object, state, outcome, code, rationale } = item;
    const result = (item.old ? old : report).rows.find(row => sameObject(row.object, object));
    if (result?.status !== outcome || result.reason !== code) throw new Error(`GG-12 运行与手工参考标注不一致：${object.scope}/${object.id} ${result?.reason ?? '缺结果'}（参考 ${code}）。`);
    const bound = item.old ? stale : packet;
    const plan = state === 'ready' ? [{ tool: rule.tool, inputs: { rule: 'rule', object: 'object', review: 'review' } }] : [];
    return makeExample({ question: '核查这樘门的防火设计配置。任务没有米制量测，valueM 应为 null。', rule: rule.criteria,
      evidence: { review: bound.reviews.find(review => sameObject(review.object, object)) ?? null,
        observation: sameObject(observation.object, object) ? observation : null, reviewRuleVersion: bound.ruleVersion },
      tools: [{ id: rule.tool, contract: 'rule=rule, object=object, review=review。比较有来源的同版耐火等级及显式自闭配置。' }],
      reasonCodes: reasons, reference: { state, outcome, reasonCode: state === 'ready' ? null : code, valueM: null, rationale, plan },
      ...(state === 'ready' && { verifiedExecution: { tool: rule.tool, result } }),
    }, { family: 'GG-12', projectGroup: 'synthetic-fire-doors', stage: item.old ? 'stale-review' : 'reviewed', object,
      modelVersion: preflight.modelVersion, evidenceVersion: bound.modelVersion, ruleVersion: rule.version,
      source, pilotBaseline: item.pilotBaseline ?? false });
  }));
}

async function slabExamples(input: SlabThicknessInput) {
  const rows: SlabCase[] = [
    { stage: 'at-limit', data: input, state: 'derivable', outcome: 'pass', valueM: 0.1, rationale: '顶面 -0.100 m 减底面 -0.200 m 为 0.100 m，达到下限。', pilotBaseline: true },
    { stage: 'below-limit', data: { ...input, upper: { ...input.upper, value: -101 } }, state: 'derivable', outcome: 'fail',
      valueM: 0.099, rationale: '同测点顶底标高差 99 mm，小于 100 mm 下限。', pilotBaseline: true },
    { stage: 'missing-lower', data: { ...input, lower: undefined }, state: 'missing-data', outcome: 'indeterminate',
      code: 'incomplete-elevation', rationale: '底面高程缺失，无法推导结构层厚度。', pilotBaseline: true },
    { stage: 'datum-conflict', data: { ...input, lower: { ...input.lower, measurementGroup: 'S-02/B' } }, state: 'semantic-mismatch',
      outcome: 'indeterminate', code: 'datum-conflict', rationale: '顶底量测的测点与高程基准标识不同。', pilotBaseline: true },
    { stage: 'stale-applicability', data: { ...input, applicability: { ...input.applicability, ruleVersion: 'synthetic-old' } },
      state: 'stale-version', outcome: 'indeterminate', code: 'stale-applicability', rationale: '逐板适用性绑定旧规则版本。', pilotBaseline: true },
  ];
  return verifySlabCases(rows);
}

export type SlabCase = { stage: string; data: Parameters<typeof diagnoseSlabThickness>[0]; state: Reference['state'];
    outcome: Reference['outcome']; valueM?: number; code?: string; rationale: string; pilotBaseline: boolean };

export async function verifySlabCases(rows: SlabCase[]) {
  const reasonCodes = [...new Set(rows.flatMap(row => row.code ? [row.code] : []))];
  return Promise.all(rows.map(async ({ data, stage, state, outcome, valueM, code, rationale, pilotBaseline }) => {
    const diagnosis = await diagnoseSlabThickness(data);
    const result = data.upper && data.lower && data.applicability ?
      await runSlabThicknessPlan({ ...data, upper: data.upper, lower: data.lower, applicability: data.applicability }) : undefined;
    if (diagnosis.finding.state !== state || diagnosis.blockers[0]?.code !== code ||
        (result?.status ?? 'indeterminate') !== outcome || (result && 'value' in result ? result.value : undefined) !== valueM)
      throw new Error(`JG-03 运行与手工参考标注不一致：${stage}`);
    const plan: Step[] = outcome === 'pass' || outcome === 'fail' ? [
      { tool: slabThicknessToolId, inputs: { upper: 'upper', lower: 'lower' } },
      { tool: 'scalar-threshold@1', inputs: { thickness: '$1', rule: 'rule' } },
    ] : [];
    return makeExample({ question: '核查楼板有效结构层厚度，给出米制厚度及判定。高程对必须属于同一测点与高程基准。',
      rule: data.rule, evidence: { applicability: data.applicability, upper: data.upper ?? null, lower: data.lower ?? null },
      tools: [{ id: slabThicknessToolId, contract: 'upper=upper, lower=lower。先换算成米，再以顶减底。' },
        { id: 'scalar-threshold@1', contract: 'thickness=$1, rule=rule。按已审核的阈值和比较符判定。' }],
      reasonCodes,
      reference: { state, outcome, reasonCode: code ?? null, valueM: valueM ?? null, rationale, plan },
      ...(result?.execution && { verifiedExecution: { plan: result.execution.plan, checks: result.execution.checks } }),
    }, { family: 'JG-03', projectGroup: 'synthetic-structural-slabs', stage, object: data.object, modelVersion: data.modelVersion,
      evidenceVersion: data.modelVersion, ruleVersion: data.rule.version, source: 'research/benchmarks/jg03-slab-thickness.json', pilotBaseline });
  }));
}

export async function buildPilotDataset(window: WindowStudy, slab: SlabThicknessInput) {
  const groups = await Promise.all([windowExamples(window), doorExamples(), slabExamples(slab)]);
  return freezeDataset(groups.flat());
}
