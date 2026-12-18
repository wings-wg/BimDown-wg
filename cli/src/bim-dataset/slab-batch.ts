import type { SlabThicknessInput } from '../engineering/slab-thickness-plan.js';
import { fingerprint } from '../engineering/fingerprint.js';
import { promptMessages, supervisedRow, type Example } from './dataset.js';
import { verifySlabCases, type SlabCase } from './pilot.js';
import { changes } from './rsi.js';

const units = ['m', 'mm'] as const;
const thicknesses = [100, 101, 110, 150, 99, 98, 90, 75];
const encode = (mm: number, unit: 'm' | 'mm') => unit === 'm' ? mm / 1000 : mm;
const inputOf = (e: Example) => JSON.parse(promptMessages(e, 'pal-qra')[1].content);

export async function buildSlabBatch(input: SlabThicknessInput) {
  if (input.rule.id !== 'JG-03' || input.rule.threshold !== 0.1 || input.rule.operator !== '>=' ||
      input.rule.unit !== 'm' || !input.rule.reviewed || !input.lower.measurementGroup ||
      input.lower.measurementGroup !== input.upper.measurementGroup) throw Error('预期 JG-03 合成 100 mm 下限与同组量测');
  const examples: Example[] = [];
  const pairs: { before: string; after: string; field: string }[] = [];
  const seen = new Set<string>();
  const equivalence = new Map<string, { ids: string[]; answer: string }>();
  function pair(a: Example, b: Example, field: string) {
    const diff = changes(inputOf(a), inputOf(b));
    if (diff.length !== 1 || diff[0] !== field) throw Error('对照字段不一致：' + diff.join(','));
    pairs.push({ before: a.task.taskId, after: b.task.taskId, field });
  }
  for (const bottom of [-3200, -1100, -150, -100, 0, 900, 3000, 6300]) {
    for (const lowerUnit of units) for (const upperUnit of units) {
      const prefix = [bottom, lowerUnit, upperUnit].join('_');
      const lower = { ...input.lower, unit: lowerUnit, value: encode(bottom, lowerUnit) };
      const rows: SlabCase[] = thicknesses.map(mm => {
        const upper = { ...input.upper, unit: upperUnit, value: encode(bottom + mm, upperUnit) };
        return { stage: prefix + '_' + mm, data: { ...input, upper, lower }, pilotBaseline: false,
          state: 'derivable', outcome: mm >= 100 ? 'pass' : 'fail', valueM: mm / 1000,
          rationale: `统一为毫米，顶面高程 ${bottom+mm} mm 减去底面高程（${bottom} mm）得到 ${mm} mm，${mm >= 100 ? '达到' : '低于'} 100 mm 下限。` };
      });
      const anchor = rows[0].data;
      const fields = ['evidence.lower.confirmed', 'evidence.lower.measurementGroup',
        'evidence.applicability.ruleVersion', 'evidence.lower.measurementGroup'];
      const blocked: Pick<SlabCase,'data'|'state'|'code'|'rationale'>[] = [
        { data: { ...anchor, lower: { ...lower, confirmed: false } }, state: 'missing-data',
          code: 'incomplete-elevation', rationale: '底面高程未经确认，不能采用。' },
        { data: { ...anchor, lower: { ...lower, measurementGroup: 'S-02/B' } }, state: 'semantic-mismatch',
          code: 'datum-conflict', rationale: '顶底面量测组冲突，不能直接相减。' },
        { data: { ...anchor, applicability: { ...input.applicability, ruleVersion: 'synthetic-old' } },
          state: 'stale-version', code: 'stale-applicability', rationale: '适用性复核绑定旧规则版本。' },
        { data: { ...anchor, lower: { ...lower, measurementGroup: undefined } }, state: 'missing-data',
          code: 'missing-measurement-group', rationale: '缺少底面量测组，无法确认同一测点与基准。' },
      ];
      for (const item of blocked) rows.push({ ...item, stage: prefix + '_' + item.code,
        outcome: 'indeterminate', pilotBaseline: false });
      const checked = await verifySlabCases(rows);
      for (const [i, e] of checked.entries()) {
        const key = await fingerprint(inputOf(e));
        if (seen.has(key)) throw Error('重复输入');
        seen.add(key);
        e.task.taskId = 'slab-' + key;
        // Four equivalent encodings per physical scenario, with identical PAL targets.
        const scenario = bottom + '/' + i;
        const answer = await fingerprint(e.reference);
        const group = equivalence.get(scenario) ?? { ids: [], answer };
        if (group.answer !== answer) throw Error('单位等价组参考答案不一致');
        group.ids.push(e.task.taskId);
        equivalence.set(scenario, group);
        if (i) pair(checked[0], e, i < thicknesses.length ? 'evidence.upper.value' : fields[i-thicknesses.length]);
        examples.push(e);
      }
    }
  }
  const split = 'rsi-development';
  const rows = examples.map(e => ({ ...supervisedRow(e, 'pal-qra'), split }));
  const byOutcome = Object.fromEntries(['pass','fail','indeterminate'].map(k =>
    [k, examples.filter(e => e.reference.outcome === k).length]));
  const unitGroups = [...equivalence.values()].map(g => g.ids);
  if (unitGroups.some(ids => ids.length !== 4)) throw Error('单位等价组不完整');
  return { rows, pairs, unitGroups, manifest: { version: 1, split, sourceDigest: await fingerprint(input),
    unitGroups: unitGroups.length, unitGroupsDigest: await fingerprint(unitGroups),
    rowsDigest: await fingerprint(rows), pairsDigest: await fingerprint(pairs), byOutcome,
    tasks: rows.length, contrasts: pairs.length } };
}
