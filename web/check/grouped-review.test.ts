import { describe, expect, it } from 'vitest';
import { importJsonRules } from './check-import.js';
import { readCheckLevels, runModelCheck } from './check-model.js';
import { replayModelCheck, runModelCheckWithReplay } from './check-replay.js';
import { compileStretcherElevatorRuleV1 } from './grouped-count-rule.js';
import { blankGroupedReview, blankGroupMember, blankReviewGroup, editGroupMember, editReviewGroup, getGroupedReview, groupedPasteHeader,
  parseGroupedMemberPaste, readGroupedReviewEvidence, saveGroupedReview, type GroupedReview } from './grouped-review.js';
import { TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { compareModelCheckReports } from './report-comparison.js';
import { readDwellingReviewEvidence, saveDwellingReview, blankDwellingReview } from './dwelling-review.js';

const items = importJsonRules(JSON.stringify({ rules: [
  ['GG-02', 'stretcher-elevators', 1], ['ZT-09', 'ev-ready-fixed-parking', 100],
].map(([id, profile, minimum]) => ({ id, profile, minimum, kind: 'grouped-count-minimum', version: 'synthetic-1', reviewed: true,
  applicability: `合成${id}整项目范围`, source: { document: '合成验收资料', locator: String(id), text: '合成分组核查要求' } })) }));
const elevatorRule = items[0].groupedCountRule!;
const parkingRule = items[1].groupedCountRule!;
const elevatorMember = (scope = 'A', compliant = true) => ({ scope, id: '1', confirmed: true, source: '合成电梯工程条件复核',
  checks: { cabin: true, shaft: true, clearDoorWidth: compliant } });
const elevatorDraft = (): GroupedReview => ({ ...blankGroupedReview, decision: 'applies', applicabilitySource: '合成电梯适用性确认',
  complete: true, expectedGroupCount: '3', scopeSource: '全部住宅单元范围', groupCountSource: '独立住宅单元台账', groups: [
    { scope: 'A', id: 'U1', complete: true, expectedCount: '1', countSource: 'A单元电梯总表', members: [elevatorMember()] },
    { scope: 'B', id: 'U1', complete: true, expectedCount: '1', countSource: 'B单元电梯总表', members: [elevatorMember('B', false)] },
    { scope: 'C', id: 'U1', complete: true, expectedCount: '0', countSource: 'C单元确认无电梯', members: [] },
  ] });
const parkingDraft = (): GroupedReview => ({ ...blankGroupedReview, decision: 'applies', applicabilitySource: '合成车位条款适用性', complete: true,
  expectedGroupCount: '1', scopeSource: '整项目固定车位范围', groupCountSource: '项目仅一个整体分组', groups: [
    { scope: 'global', id: 'P-1', complete: true, expectedCount: '2', countSource: '独立核定固定车位总表', members: [
      { scope: 'F1', id: '1', confirmed: true, source: '已建充电设施复核', checks: { installed: true, reserved: null, powerCapacity: true, cableTraySpare: true } },
      { scope: 'F2', id: '1', confirmed: true, source: '预留条件复核', checks: { installed: false, reserved: true, powerCapacity: true, cableTraySpare: true } },
    ] },
  ] });
async function fixture() {
  const files = new Map([['project_metadata.json', JSON.stringify({ project_number: 'P-1', engineering_revision: 'grouped-v1', units: 'm' })]]);
  const ds = { fetchText: async (path: string) => files.get(path) ?? null,
    saveFile: async (path: string, content: string) => { files.set(path, content); } };
  const read = () => readGroupedReviewEvidence(ds);
  const save = async (draft = elevatorDraft(), rule = elevatorRule, evidence?: Awaited<ReturnType<typeof read>>) =>
    saveGroupedReview(ds, evidence ?? await read(), rule, draft);
  const run = async () => runModelCheck(ds, items, new Map(), (await readCheckLevels(ds)).raw);
  return { files, ds, read, save, run };
}

describe('project grouped inventory review', () => {
  it('requires a complete inventory bound to the frozen per-unit rule and replays group counts', async () => {
    const f = await fixture();
    const source = { id: elevatorRule.id, applicability: elevatorRule.applicability, source: { ...elevatorRule.source,
      edition: '合成-1', text: '每个设电梯的住宅单元至少 1 台可容纳担架的电梯。' } };
    const approved = await compileStretcherElevatorRuleV1(source, '合成复核');
    const packet = (rule: typeof approved) => importJsonRules(JSON.stringify({ rules: [rule] }));
    expect(packet(await compileStretcherElevatorRuleV1(source))[0].groupedCountRule).toBeUndefined();
    const raw = (await readCheckLevels(f.ds)).raw;
    const run = (rule = approved) => runModelCheck(f.ds, packet(rule), new Map(), raw);
    await f.save();
    expect((await run()).feasibility.results[0]).toMatchObject({ state: 'stale-version' });
    await f.save(elevatorDraft(), approved);
    const captured = await runModelCheckWithReplay(f.ds, packet(approved), new Map(), raw);
    expect(captured.report.results[0]).toMatchObject({ status: 'fail', groupedCount: {
      minimumQuote: '1', ruleBinding: { ruleVersion: approved.version }, groups: [
        { scope: 'A', id: 'U1', status: 'pass', required: 1, qualifying: 1 },
        { scope: 'B', id: 'U1', status: 'fail', required: 1, qualifying: 0 },
        { scope: 'C', id: 'U1', status: 'not-applicable', required: 0, total: 0 },
      ],
    } });
    expect(await replayModelCheck(captured.replay)).toMatchObject({ status: 'match' });
    const saved = f.files.get(TOOL_EVIDENCE_PATH)!;
    const incomplete = JSON.parse(saved);
    incomplete.countInventories['stretcher-elevators'].groups[0].expectedCount = 2;
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(incomplete));
    expect((await run()).results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('独立核定总数') });
    f.files.set(TOOL_EVIDENCE_PATH, saved);
    const updated = await compileStretcherElevatorRuleV1({ ...source, source: { ...source.source, edition: '合成-2' } }, '合成复核');
    const oldInventory = JSON.parse(saved);
    oldInventory.applicability.find((entry: { ruleVersion: string }) => entry.ruleVersion === approved.version).ruleVersion = updated.version;
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(oldInventory));
    expect((await run(updated)).results[0]).toMatchObject({ status: 'indeterminate', reason: expect.stringContaining('清单未绑定') });
    const corrected = elevatorDraft(); corrected.groups[1].members[0].checks.clearDoorWidth = true;
    await f.save(corrected, updated);
    expect((await run(updated)).results[0].status).toBe('pass');
  });
  it('saves independent totals and scoped units, including explicit zero, then reruns a corrected elevator', async () => {
    const f = await fixture();
    const saved = await f.save();
    expect(getGroupedReview(saved, elevatorRule)).toEqual({ saved: true, draft: elevatorDraft() });
    const failed = await f.run();
    expect(failed.results[0]).toMatchObject({ status: 'fail', groupedCount: { groups: [
      { scope: 'A', id: 'U1', status: 'pass' }, { scope: 'B', id: 'U1', status: 'fail' }, { scope: 'C', id: 'U1', total: 0, status: 'not-applicable' },
    ] } });
    const corrected = elevatorDraft(); corrected.groups[1].members[0].checks.clearDoorWidth = true;
    await f.save(corrected);
    const passed = await f.run();
    expect(passed.results[0]).toMatchObject({ status: 'pass' });
    expect(compareModelCheckReports(failed, passed).changes).toContainEqual(expect.objectContaining({ ruleId: 'GG-02', before: 'fail', after: 'pass' }));
  });

  it('keeps the two parking branches and all mandatory power/tray conditions', async () => {
    const f = await fixture();
    await f.save(parkingDraft(), parkingRule);
    expect((await f.run()).results[1]).toMatchObject({ status: 'pass', groupedCount: { groups: [{ qualifying: 2, required: 2 }] } });
    const pending = parkingDraft(); pending.groups[0].members[1].checks.reserved = null;
    await f.save(pending, parkingRule);
    expect((await f.run()).results[1]).toMatchObject({ status: 'indeterminate' });
    const failed = parkingDraft(); failed.groups[0].members[0].checks.powerCapacity = false;
    await f.save(failed, parkingRule);
    expect((await f.run()).results[1]).toMatchObject({ status: 'fail' });
    const unconfirmed = parkingDraft(); unconfirmed.groups[0].members[1].confirmed = false;
    await f.save(unconfirmed, parkingRule);
    expect((await f.run()).results[1]).toMatchObject({ status: 'indeterminate' });
  });

  it('rejects blank zero counts, duplicate groups or members, cross-group reuse and incomplete coverage', async () => {
    const f = await fixture();
    const variants = [elevatorDraft(), elevatorDraft(), elevatorDraft(), elevatorDraft(), elevatorDraft(), elevatorDraft(), elevatorDraft()];
    variants[0].groups[2].expectedCount = '';
    variants[1].expectedGroupCount = '4';
    variants[2].groups[1].scope = 'A';
    variants[3].groups[0].members.push(elevatorMember()); variants[3].groups[0].expectedCount = '2';
    variants[4].groups[1].members[0].scope = 'A';
    variants[5].groups[0].complete = false;
    variants[6].complete = false;
    for (const invalid of variants) {
      await expect(f.save(invalid)).rejects.toThrow();
      expect(f.files.has(TOOL_EVIDENCE_PATH)).toBe(false);
    }
    const wrongProjectGroup = parkingDraft(); wrongProjectGroup.groups[0].scope = 'A';
    await expect(f.save(wrongProjectGroup, parkingRule)).rejects.toThrow('整项目');
  });

  it('preserves the other profile, housing and custom evidence; exclusion retains the inventory', async () => {
    const f = await fixture();
    await f.save(); await f.save(parkingDraft(), parkingRule);
    const initial = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    initial.dwellingInventory = { retained: true }; initial.customEvidence = { retained: true };
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(initial));
    const before = await f.run();
    const changed = elevatorDraft(); changed.groups[1].members[0].checks.clearDoorWidth = true;
    await f.save(changed);
    const stored = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    expect(stored).toMatchObject({ dwellingInventory: initial.dwellingInventory, customEvidence: initial.customEvidence });
    expect(stored.countInventories[parkingRule.profile]).toEqual(initial.countInventories[parkingRule.profile]);
    const after = await f.run();
    expect(compareModelCheckReports(before, after).runs.map(row => row.changes?.evidence)).toEqual([true, false]);
    await f.save({ ...blankGroupedReview, decision: 'does-not-apply', applicabilitySource: '显式排除' });
    expect((await f.run()).results[0]).toMatchObject({ status: 'not-applicable' });
    expect(JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!).countInventories).toEqual(stored.countInventories);
  });

  it('shares concurrency checks across housing and grouped reviews and refuses stale metadata or revisions', async () => {
    const f = await fixture(); const groupedSnapshot = await f.read();
    const dwellingSnapshot = await readDwellingReviewEvidence(f.ds);
    const housingRule = { id: 'ZT-08', version: '1', reviewed: true, kind: 'dwelling-count-minimum' as const,
      profile: 'accessible-dwellings' as const, minimumCount: 1, minimumFraction: { numerator: 2, denominator: 100 },
      applicability: '合成住房范围', source: { document: '合成规则', locator: '1', text: '合成住房条款' } };
    await saveDwellingReview(f.ds, dwellingSnapshot, housingRule,
      { ...blankDwellingReview, decision: 'does-not-apply', applicabilitySource: '合成排除' });
    await expect(f.save(elevatorDraft(), elevatorRule, groupedSnapshot)).rejects.toThrow('工程证据已更新');
    const current = await f.read(); f.files.set('project_metadata.json', current.metadata + '\n');
    await expect(f.save(elevatorDraft(), elevatorRule, current)).rejects.toThrow('项目资料已变化');
    await f.save();
    const raw = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!); raw.modelRevision = 'old';
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(raw));
    await expect(f.read()).rejects.toThrow('modelRevision');
    expect((await f.run()).results.every(row => row.status === 'indeterminate')).toBe(true);
  });

  it('imports profile-specific candidate rows without confirmation and invalidates edits', () => {
    const input = groupedPasteHeader(elevatorRule.profile) + '\nA\t1\t满足\t不满足\t待核\t';
    const [row] = parseGroupedMemberPaste(input, elevatorRule.profile);
    expect(row).toMatchObject({ confirmed: false, source: '', checks: { cabin: true, shaft: false, clearDoorWidth: null } });
    expect(editGroupMember(row, { confirmed: true }).confirmed).toBe(false);
    const sourced = { ...row, source: '明确复核来源', confirmed: true };
    for (const patch of [{ scope: 'B' }, { id: '2' }, { source: '改动来源' }, { checks: { ...row.checks, cabin: false } }])
      expect(editGroupMember(sourced, patch).confirmed).toBe(false);
    expect(() => parseGroupedMemberPaste(input, parkingRule.profile)).toThrow('表头');
    expect(() => parseGroupedMemberPaste(input.replace('待核', '疑似'), elevatorRule.profile)).toThrow();
    expect(blankGroupMember(parkingRule.profile).checks).toEqual({ installed: null, reserved: null, powerCapacity: null, cableTraySpare: null });
    expect(blankReviewGroup(parkingRule.profile, 'P-1')).toMatchObject({ scope: 'global', id: 'P-1', expectedCount: '', complete: false });
    const group = elevatorDraft().groups[0];
    expect(editReviewGroup(group, { scope: '另一幢' })).toMatchObject({ complete: false, members: [{ confirmed: false }] });
    expect(editReviewGroup(group, { expectedCount: '2' })).toMatchObject({ complete: false, members: [{ confirmed: true }] });
  });

  it('requires a new rule-version review and rejects duplicate decisions, malformed conditions and missing sources', async () => {
    const f = await fixture(); await f.save();
    expect(getGroupedReview(await f.read(), { ...elevatorRule, version: '2' })).toMatchObject({ saved: false, draft: { decision: '' } });
    const invalid = elevatorDraft(); invalid.groups[0].members[0].source = '';
    await expect(f.save(invalid)).rejects.toThrow('复核来源');
    const stored = JSON.parse(f.files.get(TOOL_EVIDENCE_PATH)!);
    stored.applicability.push(stored.applicability[0]); f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(stored));
    await expect(f.save()).rejects.toThrow('适用性记录重复');
    stored.applicability.pop(); stored.countInventories[elevatorRule.profile].groups[0].members[0].checks.cabin = 'true';
    f.files.set(TOOL_EVIDENCE_PATH, JSON.stringify(stored));
    await expect(f.save()).rejects.toThrow('布尔值');
  });
});
