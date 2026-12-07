import { objectId, type ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { studyDigest } from './study.js';
import { textPresent } from './tool-recipes.js';
import { appendEngineeringUpdate, type EngineeringUpdateEvent } from './updates.js';
import { compareWindowStudies, replayWindowStudy, runWindowStudy, type WindowStudy } from './window-study.js';

type GuardEvidence = { location: string; provided: boolean; confirmed: true; source: string; windowReviewFingerprint?: string };
export type WindowGuardSupplement = {
  id: string;
  actor: string;
  time: string;
  stage: string;
  object: ObjectRef;
  guard: GuardEvidence;
  reference: { outcome: 'pass' | 'fail'; heightM: number; source: string };
};

/** Reverify one guard supplement against a frozen window benchmark, using the same final reference on both sides. */
export async function verifyWindowGuardUpdate(input: WindowStudy, supplement: WindowGuardSupplement) {
  const { id, actor, time, stage, object, guard, reference } = supplement ?? {};
  if (![id, actor, time, stage].every(textPresent) || !Number.isFinite(Date.parse(time)) ||
      !validRef(object) || object.table !== 'window' || guard?.confirmed !== true || typeof guard.provided !== 'boolean' ||
      ![guard.location, guard.source, reference?.source].every(textPresent) ||
      !['pass', 'fail'].includes(reference.outcome) || !Number.isFinite(reference.heightM) || reference.heightM < 0)
    throw new Error('补证申请须指定阶段、外窗、已复核防护及参考判定。');

  const study = structuredClone(input);
  const anchor = study.stages?.find(entry => entry.id === stage);
  const key = objectId(object);
  const target = study.annotations?.find(row => objectId(row.object) === key);
  if (!anchor?.evidence || anchor.reference || !target || !Object.hasOwn(study.evidence ?? {}, anchor.evidence))
    throw new Error('补证阶段须有独立逐窗参考和工程证据。');
  target.expected = { state: 'ready', outcome: reference.outcome, heightM: reference.heightM };
  target.source = reference.source;
  const baseline = await runWindowStudy(study);
  const beforeStage = baseline.report.stages.find(entry => entry.id === stage)!;
  const finding = beforeStage.execution.feasibility.results.find(row => row.object && objectId(row.object) === key);
  if (finding?.state !== 'missing-data' || finding.blockers[0]?.reasonCode !== 'missing-guard')
    throw new Error('冻结基线未定位到该窗的防护复核缺口。');

  const beforeEvidence = study.evidence[anchor.evidence] as WindowStudy['evidence'][string] & {
    windowGuards?: (GuardEvidence & { object: ObjectRef })[];
  };
  const { location, provided, source, windowReviewFingerprint } = guard;
  const afterEvidence = { ...beforeEvidence, windowGuards: [
    ...(beforeEvidence.windowGuards ?? []).filter(row => objectId(row.object) !== key),
    { object, confirmed: true, location, provided, source, ...(windowReviewFingerprint !== undefined && { windowReviewFingerprint }) },
  ] };
  const candidate = await runWindowStudy({ ...study, evidence: { ...study.evidence, [anchor.evidence]: afterEvidence } });
  const comparison = compareWindowStudies(baseline, candidate);
  const [beforeReplay, afterReplay] = await Promise.all([replayWindowStudy(baseline), replayWindowStudy(candidate)]);
  const changes = comparison.changes.filter(row => row.changed);
  const [change] = changes;
  const confirmedChange = changes.length === 1 && change.stage === stage && objectId(change.object) === key && change.improvement;
  const accepted = comparison.candidateMatched && confirmedChange && comparison.regressionCount === 0 &&
    beforeReplay.status === 'match' && afterReplay.status === 'match';

  const rollbackTarget = { evidenceVersion: studyDigest(beforeEvidence), reportDigest: baseline.reportDigest, inputDigest: baseline.inputDigest };
  const evidenceVersion = studyDigest(afterEvidence);
  const event = { actor, time, requestId: id };
  const events: EngineeringUpdateEvent[] = [{ ...event, id: `${id}:request`, kind: 'request', channel: 'data',
    baseline: rollbackTarget.evidenceVersion, trigger: `${finding.ruleId} ${key} ${finding.blockers[0].reasonCode}`,
    acceptance: '目标窗与参考判定一致、其他配对结果不变且前后快照可复算。' }];
  if (accepted) events.push(
    { ...event, id: `${id}:change`, kind: 'change', version: evidenceVersion, artifact: candidate.inputDigest, validation: candidate.reportDigest },
    { ...event, id: `${id}:observation`, kind: 'observation', version: evidenceVersion, report: candidate.reportDigest,
      result: `目标窗由无法判断变为${reference.outcome === 'pass' ? '通过' : '不通过'}，其余配对结果保持一致。` },
  );
  else events.push({ ...event, id: `${id}:reject`, kind: 'reject', reason: '补证未满足参考判定、配对范围或复算要求。' });
  const ledger = events.reduce(appendEngineeringUpdate, { version: 1 as const, events: [] });
  return { version: 1 as const, accepted, request: { id, stage, object, finding, reference }, baseline, candidate,
    evidenceVersion, rollbackTarget, comparison, replay: { baseline: beforeReplay.validation, candidate: afterReplay.validation }, ledger };
}
