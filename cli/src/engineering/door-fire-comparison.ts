import type { DoorFireFinding } from './door-fire-preflight.js';
import { replayDoorFireSnapshot } from './door-fire-replay.js';
import { fingerprint } from './fingerprint.js';
import { objectId, type ObjectRef } from './model-catalog.js';
import { textPresent } from './tool-recipes.js';

type Snapshot = Awaited<ReturnType<typeof replayDoorFireSnapshot>>;
type Row = Snapshot['result']['report']['rows'][number];
type Finding = {
  kind: 'paired' | 'added' | 'removed' | 'identity-unverified';
  object: ObjectRef;
  before?: Row;
  after?: Row;
  changes: ('verdict' | 'reason' | 'checks' | 'review' | 'observation')[];
};

function sourceIdentity(observation?: DoorFireFinding['observation']) {
  const evidence = observation?.evidence;
  if (textPresent(evidence?.revitUniqueId)) return `revit:${evidence.revitUniqueId}`;
  const entities = evidence?.ifcSourceObjects;
  if (!Array.isArray(entities) || entities.length !== 1) return undefined;
  const id: unknown = entities[0]?.globalId;
  return textPresent(id) ? `ifc:${id}` : undefined;
}

function indexSnapshot({ result, preflight, reviews }: Snapshot) {
  const findings = new Map(preflight.results.flatMap(row => row.object ? [[objectId(row.object), row] as const] : []));
  const identities = new Map<string, number>();
  const byKey = new Map<string, Row>();
  const unresolved: Row[] = [];
  for (const row of result.report.rows) {
    if (!row.object || row.reason === 'door-not-in-model') {
      unresolved.push(row);
      continue;
    }
    const key = objectId(row.object);
    byKey.set(key, row);
    const identity = sourceIdentity(findings.get(key)?.observation);
    if (identity) identities.set(identity, (identities.get(identity) ?? 0) + 1);
  }
  return { byKey, findings, identities, unresolved,
    reviews: new Map(reviews.map(review => [objectId(review.object), review])) };
}

function comparable(a: ReturnType<typeof indexSnapshot>, b: ReturnType<typeof indexSnapshot>, key: string, sameModel: boolean) {
  const left = a.findings.get(key);
  const right = b.findings.get(key);
  if (!left || !right || [left, right].some(row => row.blockers.some(issue => issue.code === 'duplicate-door'))) return false;
  if (sameModel) return true;
  const identity = sourceIdentity(left.observation);
  return !!identity && identity === sourceIdentity(right.observation) &&
    a.identities.get(identity) === 1 && b.identities.get(identity) === 1;
}

async function changed(a: unknown, b: unknown) {
  if (a === b) return false;
  const [left, right] = await Promise.all([fingerprint(a ?? null), fingerprint(b ?? null)]);
  return left !== right;
}

export async function replayVerifiedDoorFirePair(baseline: string, candidate: string) {
  const snapshots = await Promise.allSettled([replayDoorFireSnapshot(baseline), replayDoorFireSnapshot(candidate)]);
  const verified = snapshots.map((entry, index) => {
    const label = index === 0 ? '基线' : '更新版';
    if (entry.status === 'rejected') throw new Error(`${label}复算包无效：${entry.reason instanceof Error ? entry.reason.message : String(entry.reason)}`);
    if (entry.value.result.status !== 'match') throw new Error(`${label}复算与原报告不一致，不能进行配对比较。`);
    return entry.value;
  });
  return [verified[0], verified[1]] as const;
}

/** Compare verified reports by scoped object and, across exports, by independent source identity. */
export async function compareDoorFireSnapshots(before: Snapshot, after: Snapshot) {
  const a = indexSnapshot(before);
  const b = indexSnapshot(after);
  const sameModel = before.result.actual.modelVersion === after.result.actual.modelVersion;
  const keys = [...new Set([...a.byKey.keys(), ...b.byKey.keys()])].sort();
  const findings: Finding[] = [];
  for (const key of keys) {
    const before = a.byKey.get(key);
    const after = b.byKey.get(key);
    const object = (before?.object ?? after?.object)!;
    const changes: Finding['changes'] = [];
    if (!before || !after) {
      findings.push({ object, kind: before ? 'removed' : 'added', before, after, changes });
      continue;
    }
    if (!comparable(a, b, key, sameModel)) {
      findings.push({ object, kind: 'identity-unverified', before, after, changes });
      continue;
    }
    const [reviewChanged, observationChanged, checksChanged] = await Promise.all([
      changed(a.reviews.get(key), b.reviews.get(key)),
      !sameModel && changed(a.findings.get(key)?.observation?.evidence, b.findings.get(key)?.observation?.evidence),
      changed('checks' in before ? before.checks : undefined, 'checks' in after ? after.checks : undefined),
    ]);
    if (before.status !== after.status) changes.push('verdict');
    if (before.reason !== after.reason) changes.push('reason');
    if (checksChanged) changes.push('checks');
    if (reviewChanged) changes.push('review');
    if (observationChanged) changes.push('observation');
    findings.push({ object, kind: 'paired', before, after, changes });
  }
  const paired = findings.filter(row => row.kind === 'paired');
  const counts = {
    paired: paired.length,
    changed: paired.filter(row => row.changes.length).length,
    verdictChanged: paired.filter(row => row.changes.includes('verdict')).length,
    added: findings.filter(row => row.kind === 'added').length,
    removed: findings.filter(row => row.kind === 'removed').length,
    identityUnverified: findings.filter(row => row.kind === 'identity-unverified').length,
  };
  const version = (snapshot: Snapshot) => ({ bundleDigest: snapshot.bundleDigest, modelVersion: snapshot.result.actual.modelVersion,
    reportDigest: snapshot.result.actual.digest, ruleVersion: snapshot.result.report.rule.version });
  return { version: 1 as const, baseline: version(before), candidate: version(after),
    counts, findings, unresolved: { baseline: a.unresolved, candidate: b.unresolved } };
}


export async function compareDoorFireReplays(baseline: string, candidate: string) {
  return compareDoorFireSnapshots(...await replayVerifiedDoorFirePair(baseline, candidate));
}
