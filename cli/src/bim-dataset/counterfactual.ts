import { fingerprint } from '../engineering/fingerprint.js';
import type { WindowStudy } from '../engineering/window-study.js';
import { evaluateDataset } from './evaluate.js';
import { freezeDataset, type Example, sameObject, supervisedRow } from './dataset.js';
import { buildPilotDataset, windowExamples } from './pilot.js';
import { changes } from './rsi.js';

type Measurement = { object: Example['task']['object']; value: number; unit: string; windowSillBasis: string };

async function prepare(study: WindowStudy, slab: Parameters<typeof buildPilotDataset>[1]) {
  const base = await buildPilotDataset(study, slab);
  function select(rows: Example[], id: string, stage: string) {
    const row = rows.find(e => e.task.stage === stage && e.task.object.scope === 'lv-1' && e.task.object.id === id);
    if (!row) throw Error('合成对象缺失：' + id);
    return row;
  }
  const original = (id: string, stage = 'reviewed') => select(base.examples, id, stage);
  async function variant(id: string, name: string, mm: number | null) {
    const copy = structuredClone(study);
    const source = original(id);
    const matches = (item: { object: Measurement['object'] }) => sameObject(item.object, source.task.object);
    const packet = copy.evidence.reviewed as { modelRevision: string; measurements: Measurement[]; observations?: unknown };
    const measurement = packet.measurements.find(matches);
    const annotation = copy.annotations.find(matches);
    if (!measurement || !annotation || measurement.unit !== 'mm') throw Error('缺少毫米制合成标注');
    if (id === 'w-1') packet.observations = original(id, 'observed').evidence.observations;
    if (id === 'w-4') measurement.windowSillBasis = 'walkable-surface';
    if (mm === null) {
      packet.measurements = packet.measurements.filter(m => !matches(m));
      annotation.expected = { state: 'missing-data', outcome: 'indeterminate', reasonCode: 'missing-sill' };
      annotation.source = '适用性已复核，原始窗台参数无法替代净高量测。';
    } else {
      measurement.value = mm;
      annotation.expected = mm < 900
        ? { state: 'missing-data', outcome: 'indeterminate', reasonCode: 'missing-guard', heightM: mm / 1000 }
        : { state: 'ready', outcome: 'pass', heightM: mm / 1000 };
      annotation.source = mm < 900 ? '净高低于 900 mm，缺少同部位防护证据。'
        : (id === 'w-4' ? '按可踏面' : '按完成地面') + '起算的净高为 ' + mm + ' mm，未触发防护要求。';
    }
    const result = select(await windowExamples(copy), id, 'reviewed');
    return { ...result, reasonCodes: source.reasonCodes, task: { ...result.task, taskId: source.task.taskId + '/cf-' + name, stage: name } };
  }
  const split = 'rsi-development';
  const project = (e: Example) => ({ ...supervisedRow(e, 'pal-qra'), split });
  const tasks = new Map<string, Example>();
  function pair(before: Example, after: Example, field: string) {
    const a = project(before), b = project(after);
    const diff = changes(JSON.parse(a.messages[1].content), JSON.parse(b.messages[1].content));
    if (diff.length !== 1 || diff[0] !== field || a.projectGroup !== b.projectGroup ||
        !sameObject(before.task.object, after.task.object)) throw Error('单字段校验失败：' + diff.join(','));
    for (const item of [before, after]) {
      tasks.set(item.task.taskId, item);
      if (item.reference.state === 'ready' ? !item.verifiedExecution || !item.reference.plan.length :
          item.reference.outcome !== 'indeterminate' || item.reference.plan.length) throw Error('执行证据不一致');
    }
    return { field, before: a, after: b };
  }
  const missing = await variant('w-1', 'missing-sill', null);
  const equal = await variant('w-1', 'equal', 900);
  const bay = await variant('w-4', 'walkable', 950);
  const pairs = [
    pair(original('w-1', 'observed'), missing, 'evidence.applicability'),
    pair(missing, equal, 'evidence.sill'),
    pair(equal, await variant('w-1', 'below', 899), 'evidence.sill.0.value'),
    pair(equal, await variant('w-1', 'above', 901), 'evidence.sill.0.value'),
    pair(original('w-4', 'stale'), original('w-4'), 'evidenceVersion'),
    pair(original('w-4'), bay, 'evidence.sill.0.windowSillBasis'),
    pair(original('d-1', 'stale-review'), original('d-1'), 'evidenceVersion'),
  ];
  return { tasks, pack: { version: 1, split, sourceDigest: base.digest, pairs, pairsDigest: await fingerprint(pairs) } };
}

export async function buildCounterfactuals(...args: Parameters<typeof prepare>) {
  return (await prepare(...args)).pack;
}

export async function evaluateCounterfactuals(study: WindowStudy, slab: Parameters<typeof prepare>[1],
  complete: Parameters<typeof evaluateDataset>[1], model: object) {
  const { tasks, pack } = await prepare(study, slab);
  const data = await freezeDataset([...tasks.values()]);
  const { rows, byView } = await evaluateDataset(data, complete, { model, selectedViews: ['pal-qra'] });
  const scored = new Map(rows.map(row => [row.taskId, row]));
  const pairs = pack.pairs.map(({ field, before, after }) => {
    const a = scored.get(before.taskId)!, b = scored.get(after.taskId)!;
    const valid = a.status === 'answered' && b.status === 'answered' && a.objectCorrect && b.objectCorrect;
    const expectedChange = a.expectedOutcome !== b.expectedOutcome;
    const observedChange = valid ? a.answer!.outcome !== b.answer!.outcome : null;
    const outcomeCorrect = a.outcomeCorrect && b.outcomeCorrect;
    const completeCorrect = outcomeCorrect && [a,b].every(r =>
      r.stateCorrect && r.reasonCorrect && r.exactPlan &&
      (r.numericalApplicable ? r.numericalCorrect : r.answer?.valueM === null));
    return { field, before: a.taskId, after: b.taskId, expectedChange, observedChange, outcomeCorrect, completeCorrect };
  });
  const summary = { requests: rows.length, total: pairs.length,
    correctlyChanged: pairs.filter(p => p.expectedChange && p.outcomeCorrect).length,
    changeRequired: pairs.filter(p => p.expectedChange).length,
    correctlyStable: pairs.filter(p => !p.expectedChange && p.outcomeCorrect).length,
    stableRequired: pairs.filter(p => !p.expectedChange).length,
    completeCorrect: pairs.filter(p => p.completeCorrect).length };
  return { protocol: 'bimdown-counterfactual-v1', split: pack.split, sourceDigest: pack.sourceDigest,
    pairsDigest: pack.pairsDigest, model, summary, byView, pairs, rows };
}
