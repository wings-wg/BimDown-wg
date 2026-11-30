import { describe, expect, it } from 'vitest';
import { bindPalPlan, importJsonRules } from './check-import.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { validatePalResponse, type PalClause } from './pal-plan.js';
import { readCandidatePackage, verifyCandidatePackage } from './pal-candidate-package.js';
import { compareModelCheckReports } from './report-comparison.js';

const clauses: PalClause[] = [{ id: 'GG-02', target: '担架电梯', attribute: '电梯属性 StretcherCapable',
  condition: '设电梯单元中担架电梯数 少于 1 判FAIL', limit: '每单元至少 1 台可容纳担架的电梯',
  reference: '合成规则', applicability: '所有设电梯的住宅单元', note: '轿厢与井道尺寸、开门净宽须同时核查',
}, { id: 'ZT-09', target: '固定车位充电设施', attribute: '预留安装条件标志 / 充电桩数量',
  condition: '预留比例 低于 100% 固定车位 判FAIL', limit: '固定车位 100% 建设充电设施或预留安装条件',
  reference: '合成规则', applicability: '新建住宅项目', note: '须与配电箱容量、电缆桥架余量交叉核查' }];
const proposals = [{ id: 'GG-02', kind: 'grouped-count-minimum', profile: 'stretcher-elevators', minimum: '1' },
  { id: 'ZT-09', kind: 'grouped-count-minimum', profile: 'ev-ready-fixed-parking', minimum: '100%' }];
const validate = (source = clauses, rules = proposals) => validatePalResponse(JSON.stringify({ rules }), source);
const items = clauses.map(clause => ({ id: clause.id, title: clause.target, clause,
  source: { document: '合成工作簿', locator: clause.id, text: clause.limit } }));
const projectId = 'P1';
const object = { scope: 'global', table: 'project', id: projectId };

function fixture() {
  const member = (scope: string, checks: Record<string, boolean | null>) =>
    ({ id: '1', scope, checks, confirmed: true, source: '合成复核' });
  const elevator = (scope: string, clearDoorWidth: boolean) => member(scope, { cabin: true, shaft: true, clearDoorWidth });
  const group = (scope: string, id: string, members: ReturnType<typeof member>[]) =>
    ({ scope, id, complete: true, expectedCount: members.length, countSource: `清单 ${scope}/${id}`, members });
  const inventory = (groups: ReturnType<typeof group>[]) => ({ projectId, complete: true, expectedGroupCount: groups.length,
    groupCountSource: '复核台账', scopeSource: '全部住宅项目', groups });
  const elevators = inventory([group('A', 'U1', [elevator('A', true)]), group('B', 'U1', [elevator('B', false)]), group('C', 'U1', [])]);
  const parking = inventory([group('global', projectId, [
    member('F1', { installed: true, reserved: null, powerCapacity: true, cableTraySpare: true }),
    member('F2', { installed: false, reserved: true, powerCapacity: true, cableTraySpare: true }),
  ])]);
  const evidence = { version: 1, modelRevision: 'v1', measurements: [],
    applicability: clauses.map(clause => ({ object, ruleId: clause.id, ruleVersion: 'pal-1', applicability: clause.applicability,
      decision: 'applies', source: '合成确认' })),
    countInventories: { 'stretcher-elevators': elevators, 'ev-ready-fixed-parking': parking },
  };
  const applied = items.map((item, i) => bindPalPlan(item, validate()[i].plan));
  return { evidence, elevators, parking, async run() {
    const ds = { fetchText: async (path: string) => path === 'project_metadata.json'
      ? JSON.stringify({ project_number: projectId, engineering_revision: 'v1', units: 'm' })
      : path === 'engineering_evidence.json' ? JSON.stringify(evidence) : null };
    const { raw } = await readCheckLevels(ds);
    return runModelCheck(ds, applied, new Map(), raw);
  } };
}

describe('complete inventories and scoped grouped counts', () => {
  it('binds both workbook formats and keeps unsupported variants and unreviewed imports pending', () => {
    const payload = { version: 1, origin: 'Codex', entries: items.map((item, i) => ({
      clause: item.clause, source: item.source, proposal: proposals[i], verification: [],
    })) };
    const plans = verifyCandidatePackage(readCandidatePackage(payload, items), []).plans;
    expect(plans.map(result => result.plan)).toMatchObject([
      { kind: 'grouped-count-minimum', minimum: 1 }, { kind: 'grouped-count-minimum', minimum: 100 },
    ]);
    const rule = bindPalPlan(items[0], plans[0].plan).groupedCountRule!;
    expect(importJsonRules(JSON.stringify({ rules: [rule] }))[0].groupedCountRule).toBeUndefined();
    expect(importJsonRules(JSON.stringify({ rules: [{ ...rule, reviewed: true }] }))[0].groupedCountRule).toBeDefined();
    expect(validate(clauses, [{ ...proposals[0], minimum: '2' }, { ...proposals[1], minimum: '90%' }])
      .every(result => result.plan.kind === 'blocked')).toBe(true);
    expect(validate([{ ...clauses[0], applicability: '整项目合计' }, { ...clauses[1], note: '仅一半车位检查' }])
      .every(result => result.plan.kind === 'blocked')).toBe(true);
  });

  it('counts each identified unit independently and verifies the two allowed parking branches', async () => {
    const { run, parking } = fixture();
    const report = await run();
    expect(report.pending).toHaveLength(0);
    expect(report.results[0]).toMatchObject({ object, status: 'fail', groupedCount: { groups: [
      { scope: 'A', id: 'U1', total: 1, qualifying: 1, status: 'pass' },
      { scope: 'B', id: 'U1', total: 1, qualifying: 0, required: 1, status: 'fail' },
      { scope: 'C', id: 'U1', total: 0, status: 'not-applicable' },
    ] } });
    expect(report.results[1]).toMatchObject({ status: 'pass', groupedCount: { groups: [{ qualifying: 2, required: 2 }] } });
    parking.groups[0].members[1].checks.cableTraySpare = false;
    const changed = await run();
    expect(changed.results[1]).toMatchObject({ status: 'fail', groupedCount: { groups: [{ qualifying: 1, required: 2 }] } });
    expect(compareModelCheckReports(report, changed).runs.map(({ changes }) => changes?.evidence)).toEqual([false, true]);
    parking.groups[0].members[1].checks.cableTraySpare = true;
    parking.groups[0].members[1].checks.reserved = null;
    expect((await run()).results[1]).toMatchObject({ status: 'indeterminate',
      diagnosis: { blockers: ['confirm-group-classification'] } });
  });

  it('keeps absent, incomplete, duplicate, unconfirmed or stale inventories indeterminate', async () => {
    const { evidence, elevators, run } = fixture();
    const first = () => run().then(report => report.results[0]);
    const member = elevators.groups[0].members[0];
    member.confirmed = false;
    expect(await first()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-group-classification'] } });
    member.confirmed = true;
    elevators.groups[0].expectedCount = 2;
    expect(await first()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-group-inventory'] } });
    elevators.groups[0].expectedCount = 1;
    elevators.groups[1].members[0].scope = 'A';
    expect(await first()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['input-conflict'] } });
    elevators.groups[1].members[0].scope = 'B';
    evidence.modelRevision = 'old';
    expect(await first()).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['invalid-evidence'] } });
    evidence.modelRevision = 'v1';
    elevators.groups.length = 0;
    const report = await run();
    expect(report.results[0]).toMatchObject({ status: 'indeterminate', diagnosis: { blockers: ['confirm-group-inventory'] } });
    expect(report.exportFeedback[0].fields).toContain('countInventories.stretcher-elevators');
  });
});
