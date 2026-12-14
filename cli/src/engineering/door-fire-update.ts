import { compareDoorFireSnapshots, replayVerifiedDoorFirePair } from './door-fire-comparison.js';
import { fingerprint } from './fingerprint.js';
import { objectId, type ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { textPresent } from './tool-recipes.js';
import { appendEngineeringUpdate, type EngineeringUpdateEvent, type EngineeringUpdateLedger } from './updates.js';

export type DoorFireReviewUpdate = {
  id: string;
  actor: string;
  time: string;
  object: ObjectRef;
  reference: { outcome: 'pass' | 'fail' | 'not-applicable'; source: string };
};

const reasons = {
  'model-changed': '模型快照变化，须另行验收导出更新。',
  'rule-changed': '冻结规则变化，须另行验收规则更新。',
  'target-unpaired': '补证门未能唯一配对。',
  'target-not-pending': '基线中的补证门没有待解决的无法判断结果。',
  'target-reference-mismatch': '更新后的目标门与独立参考不一致。',
  'target-review-unchanged': '目标门复核记录没有变化。',
  'other-door-changed': '目标门以外的结果、证据或复核记录发生变化。',
  'unresolved-changed': '两版未定位结果发生变化。',
} as const;

type Rejection = { code: keyof typeof reasons; object?: ObjectRef };
type Snapshot = (Awaited<ReturnType<typeof replayVerifiedDoorFirePair>>)[number];

function otherReviews(snapshot: Snapshot, target: string) {
  return snapshot.reviews.map(review => [objectId(review.object), review] as const)
    .filter(([key]) => key !== target).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** Accept a reviewed data supplement only within the same frozen model and rule. */
export async function verifyDoorFireReviewUpdate(baseline: string, candidate: string, request: DoorFireReviewUpdate,
  ledger: EngineeringUpdateLedger = { version: 1, events: [] }) {
  const { id, actor, time, object, reference } = request ?? {};
  if (![id, actor, time, reference?.source].every(textPresent) || !Number.isFinite(Date.parse(time)) ||
      !validRef(object) || object.table !== 'door' || !['pass', 'fail', 'not-applicable'].includes(reference?.outcome))
    throw new Error('GG-12 补证验收须指定请求、时间、逐门作用域及独立参考判定与来源。');

  const [before, after] = await replayVerifiedDoorFirePair(baseline, candidate);
  const comparison = await compareDoorFireSnapshots(before, after);
  const key = objectId(object);
  const target = comparison.findings.find(row => objectId(row.object) === key);
  const issues: Rejection[] = [];
  if (comparison.baseline.modelVersion !== comparison.candidate.modelVersion) issues.push({ code: 'model-changed' });
  if (comparison.baseline.ruleVersion !== comparison.candidate.ruleVersion) issues.push({ code: 'rule-changed' });
  if (target?.kind !== 'paired') issues.push({ code: 'target-unpaired', object });
  else {
    if (target.before?.status !== 'indeterminate') issues.push({ code: 'target-not-pending', object });
    if (target.after?.status !== reference.outcome) issues.push({ code: 'target-reference-mismatch', object });
    if (!target.changes.includes('review')) issues.push({ code: 'target-review-unchanged', object });
  }
  for (const row of comparison.findings) {
    if (row !== target && (row.changes.length || row.kind === 'added' || row.kind === 'removed'))
      issues.push({ code: 'other-door-changed', object: row.object });
  }
  const left = otherReviews(before, key);
  const right = otherReviews(after, key);
  const [leftDigest, rightDigest, leftUnresolved, rightUnresolved] = await Promise.all([
    fingerprint(left), fingerprint(right), fingerprint(comparison.unresolved.baseline), fingerprint(comparison.unresolved.candidate),
  ]);
  if (leftDigest !== rightDigest) {
    const old = new Map(left), next = new Map(right);
    const reported = new Set(issues.flatMap(issue => issue.code === 'other-door-changed' && issue.object ? [objectId(issue.object)] : []));
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      if (reported.has(id)) continue;
      const previous = old.get(id), current = next.get(id);
      const [a, b] = await Promise.all([fingerprint(previous ?? null), fingerprint(current ?? null)]);
      if (a !== b) issues.push({ code: 'other-door-changed', object: (current ?? previous)?.object });
    }
  }
  if (leftUnresolved !== rightUnresolved) issues.push({ code: 'unresolved-changed' });

  const accepted = issues.length === 0;
  const rollbackTarget = comparison.baseline;
  const updateVersion = comparison.candidate.bundleDigest;
  const event = { requestId: id, actor, time };
  const events: EngineeringUpdateEvent[] = [{ ...event, id: `${id}:request`, kind: 'request', channel: 'data',
    baseline: rollbackTarget.bundleDigest, trigger: `GG-12 ${key} ${target?.before?.reason ?? '未定位'}`,
    acceptance: '冻结模型和规则，目标门补证后符合独立参考，其余对象的复核与结果保持一致。' }];
  if (accepted) events.push(
    { ...event, id: `${id}:change`, kind: 'change', version: updateVersion, artifact: updateVersion,
      validation: '两版均可复算，目标门与独立参考一致，其余对象保持一致。' },
    { ...event, id: `${id}:observation`, kind: 'observation', version: updateVersion,
      report: comparison.candidate.reportDigest, result: `GG-12 ${key} indeterminate → ${reference.outcome}` },
  );
  else events.push({ ...event, id: `${id}:reject`, kind: 'reject',
    reason: [...new Set(issues.map(issue => reasons[issue.code]))].join(' ') });
  return { version: 1 as const, accepted, request, issues, target, rollbackTarget, comparison,
    ledger: events.reduce(appendEngineeringUpdate, ledger) };
}
