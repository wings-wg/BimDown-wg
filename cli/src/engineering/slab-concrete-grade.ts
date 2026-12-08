import { evidenceEnvelopeStatus, objectId, type ObjectRef } from './model-catalog.js';
import { validRef } from './reviewed-evidence.js';
import { verifySlabExportPairs } from './slab-cover.js';
import { studyDigest } from './study.js';

type Rule = { id: 'JG-07'; source: { document: string; locator: string; text: string }; minimumGrade: string;
  basis: string; applicability: string; reviewer?: string };
type Target = { object: ObjectRef; revitUniqueId: string; decision: 'applies' | 'excluded'; source: string;
  materialUniqueId?: string; gradeSource?: string };
type Snapshot = { revision?: string; document: unknown; objectKeys: string[] };
type Outcome = 'pass' | 'fail' | 'indeterminate' | 'not-applicable';
type MaterialGrade = { status?: unknown; grade?: unknown; basis?: unknown; source?: unknown; materialUniqueId?: unknown;
  layerIndex?: unknown; binding?: unknown; structuralAssetClass?: unknown };
type Observation = { object?: ObjectRef; revitUniqueId?: string; modelFacts?: { structuralConcreteGrade?: MaterialGrade } };
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const grade = (v: unknown) => text(v) ? /^C([1-9]\d{0,2})$/.exec(v)?.[1] : undefined;
const tool = 'structure.design-concrete-grade@1';
const tables = new Set(['structure_slab', 'structure_column', 'structure_wall', 'beam']);

export function compileSlabConcreteGrade(input: Rule) {
  const source = input?.source;
  const minimum = grade(input?.minimumGrade);
  if (input?.id !== 'JG-07' || ![source?.document, source?.locator, source?.text, input.applicability, input.basis].every(text) ||
    !minimum || (input.reviewer !== undefined && !text(input.reviewer)))
    throw new Error('请提供 JG-07 强度分支的来源、适用条件、分级依据和 C 等级下限。');
  const limits = [...source.text.matchAll(/(?:不(?:应|得)?低于|不(?:应|得)?小于|至少|≥)\s*(C[1-9]\d{0,2})(?![\d/])/g)];
  if (!source.text.includes('强度等级') || limits.length !== 1 || limits[0][1] !== input.minimumGrade)
    throw new Error('混凝土强度等级下限须与已选来源中的唯一 C 等级下限一致。');
  return { ...input, tool, minimum: Number(minimum), reviewed: text(input.reviewer),
    version: studyDigest([tool, input.id, source, input.basis, input.applicability, input.minimumGrade]) };
}

export function evaluateSlabConcreteGrade(input: Rule, targets: Target[], snapshot: Snapshot) {
  const rule = compileSlabConcreteGrade(input);
  if (!Array.isArray(targets) || !targets.length || targets.some(row => !validRef(row?.object) ||
    !tables.has(row.object.table) || !text(row.revitUniqueId) || !text(row.source) ||
    !['applies', 'excluded'].includes(row.decision)) || new Set(targets.map(row => objectId(row.object))).size !== targets.length ||
    new Set(targets.map(row => row.revitUniqueId)).size !== targets.length) throw new Error('请提供唯一的板、梁、柱或结构墙及适用性复核。');
  const raw = snapshot.document as { observations?: Observation[] } | null;
  const observations = new Map<string, Observation[]>();
  for (const row of Array.isArray(raw?.observations) ? raw.observations : []) {
    if (!row?.object || !tables.has(row.object.table) || !validRef(row.object)) continue;
    const key = objectId(row.object);
    const matches = observations.get(key) ?? [];
    matches.push(row);
    observations.set(key, matches);
  }
  const counts = new Map<string, number>();
  for (const key of snapshot.objectKeys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const envelope = evidenceEnvelopeStatus(snapshot.document, snapshot.revision);
  const rows = targets.map(target => {
    const key = objectId(target.object);
    const finding = (status: Outcome, reason: string, evidence?: MaterialGrade) =>
      ({ object: target.object, revitUniqueId: target.revitUniqueId, applicabilitySource: target.source, status, reason, evidence });
    if (!rule.reviewed) return finding('indeterminate', 'rule-review-required');
    if (counts.get(key) !== 1) return finding('indeterminate', 'missing-or-ambiguous-structural-object');
    if (envelope !== 'current') return finding('indeterminate', 'invalid-or-stale-evidence');
    const matches = observations.get(key) ?? [];
    if (matches.length !== 1 || matches[0].revitUniqueId !== target.revitUniqueId)
      return finding('indeterminate', 'missing-or-conflicting-structural-identity');
    if (target.decision === 'excluded') return finding('not-applicable', 'reviewed-exclusion');
    const fact = matches[0].modelFacts?.structuralConcreteGrade;
    if (!fact) return finding('indeterminate', 'missing-grade-export');
    if (fact.status === 'missing-grade') return finding('indeterminate', 'missing-revit-material-grade', fact);
    if (fact.status !== 'observed') return finding('indeterminate', 'unresolved-structural-material-or-grade', fact);
    const actual = grade(fact.grade);
    const layered = target.object.table === 'structure_slab' || target.object.table === 'structure_wall';
    const validBinding = layered ? ['designated-layer', 'unique-structure-layer'].includes(String(fact.binding)) &&
      typeof fact.layerIndex === 'number' && Number.isInteger(fact.layerIndex) && fact.layerIndex >= 0
      : fact.binding === 'instance-structural-material' && fact.layerIndex == null;
    if (!actual || !text(fact.source) || !text(fact.materialUniqueId) || !validBinding ||
      (text(fact.structuralAssetClass) && fact.structuralAssetClass !== 'Concrete'))
      return finding('indeterminate', 'invalid-structural-concrete-grade', fact);
    if (fact.basis !== rule.basis) return finding('indeterminate', 'incompatible-grading-basis', fact);
    if (fact.materialUniqueId !== target.materialUniqueId || fact.source !== target.gradeSource)
      return finding('indeterminate', 'material-review-required', fact);
    return finding(Number(actual) >= rule.minimum ? 'pass' : 'fail', 'design-concrete-grade-comparison', fact);
  });
  return { rule, revision: snapshot.revision, rows };
}

export function verifySlabConcreteGradeUpdate(rule: Rule, targets: Target[], before: Snapshot, after: Snapshot,
  acceptance: { id: string; actor: string; time: string; references: { revitUniqueId: string; status: Outcome; source: string }[] }) {
  return verifySlabExportPairs(before, after, evaluateSlabConcreteGrade(rule, targets, before),
    evaluateSlabConcreteGrade(rule, targets, after), acceptance, row => row.revitUniqueId, 'missing-grade-export');
}
