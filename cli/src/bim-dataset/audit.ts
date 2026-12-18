import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Candidate } from './project.js';
import { executePlan, PROJECT_TOOLSET, sameAnswer, verifiedReferencePlan } from './pal-tools.js';
import { projectMessages, REWARD_VERSION } from './project-reward.js';
import type { RlvrRow } from './package.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const digest = (value: unknown) => hash(JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item));
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
const lines = (text: string) => text.split(/\r?\n/).filter(line => line.trim());
const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const groupCode = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
function inputKey(row: Pick<Candidate, 'kind' | 'question' | 'evidence'>) {
  if (!row || typeof row.kind !== 'string' || typeof row.question !== 'string' || !row.question.trim() ||
      !row.evidence || typeof row.evidence !== 'object' || Array.isArray(row.evidence)) throw Error('候选输入无效');
  return digest([row.kind, row.question, row.evidence]);
}

export function auditProjectReview(dir: string) {
  const m = manifest(dir);
  if (m.version !== 4 || !groupCode(m.projectGroup) || !['revit-host', 'ifc-import'].includes(m.source) ||
      !count(m.count) || !count(m.failed) || m.failed > m.count || !count(m.candidates) ||
      !m.statuses || typeof m.statuses !== 'object' || Array.isArray(m.statuses) ||
      !Object.values(m.statuses).every(count)) throw Error('审核清单或参数状态计数无效');
  const total = (Object.values(m.statuses) as number[]).reduce((a,b) => a+b, 0);
  const raw = readFileSync(join(dir, 'candidates.jsonl'), 'utf8');
  const rows = lines(raw);
  const inputs = new Map<string, string>();
  const kinds = new Map<string, number>();
  const conflicts: number[] = [], invalidReferences: number[] = [];
  let duplicates = 0, zeroAnswers = 0;
  for (const [i, line] of rows.entries()) {
    const row: Candidate = JSON.parse(line);
    const key = inputKey(row);
    const answer = digest([row.answer]);
    if (inputs.has(key)) {
      if (inputs.get(key) === answer) duplicates++;
      else conflicts.push(i + 1);
    } else inputs.set(key, answer);
    kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1);
    if (row.answer === 0) zeroAnswers++;
    try { verifiedReferencePlan(row); } catch { invalidReferences.push(i + 1); }
  }
  const byKind = Object.fromEntries(kinds);
  const countsMatch = rows.length === m.candidates && isDeepStrictEqual(byKind, m.byKind);
  return { version: 1, ok: rows.length > 0 && countsMatch && !conflicts.length && !invalidReferences.length,
    projectGroup: m.projectGroup, source: m.source, candidatesDigest: hash(raw),
    objects: m.count, failedObjects: m.failed, parameterStatuses: m.statuses, parameterObservations: total,
    presentRate: total ? (m.statuses.present ?? 0) / total : null,
    candidates: rows.length, byKind, countsMatch, zeroAnswers, duplicates, conflicts, invalidReferences };
}

const splits = ['train', 'val', 'test', 'dev-unapproved'] as const;
const views = ['text-qa', 'text-qra', 'pal-qra'] as const;
export function validateProjectSplits(dir: string) {
  const m = manifest(dir);
  if (m.version !== 2 || m.toolset !== PROJECT_TOOLSET || m.rewardVersion !== REWARD_VERSION ||
      !m.files || !m.splitGroups || !m.splitCounts || !count(m.emitted) || !m.emitted ||
      [...Object.keys(m.splitGroups), ...Object.keys(m.splitCounts)].some(s => !splits.some(t => s === t)))
    throw Error('冻结清单无效');
  const groups = new Map<string, string>();
  const inputs = new Map<string, Set<string>>();
  const checked = new Set<string>();
  let total = 0;
  function read(name: string) {
    const raw = readFileSync(join(dir, name), 'utf8');
    if (hash(raw) !== m.files[name]) throw Error('摘要不匹配：' + name);
    checked.add(name);
    return lines(raw);
  }
  for (const split of splits) {
    const assigned = m.splitGroups[split] ?? [];
    if (!Array.isArray(assigned)) throw Error('项目组列表无效');
    for (const group of assigned) {
      if (!groupCode(group) || groups.has(group)) throw Error('项目组重复分配或无效');
      groups.set(group, split);
    }
    if (!Object.hasOwn(m.splitCounts, split)) continue;
    const records = read(split + '.rlvr.jsonl');
    if (!records.length || records.length !== m.splitCounts[split]) throw Error('集合计数不匹配');
    total += records.length;
    const refs = new Map<string, RlvrRow>();
    for (const line of records) {
      const row: RlvrRow = JSON.parse(line);
      const key = inputKey(row);
      const id = row.projectGroup + '/' + row.id;
      if (groups.get(row.projectGroup) !== split || row.split !== split || refs.has(id) ||
          row.scorer !== REWARD_VERSION || row.toolset !== PROJECT_TOOLSET) throw Error('参考行归属、版本或 ID 无效');
      const run = executePlan(row.evidence, row.reference.plan);
      if (run.status !== 'executed' || run.executionDigest !== row.reference.executionDigest ||
          !sameAnswer(run.result, row.reference.answer)) throw Error('参考复算失败');
      refs.set(id, row);
      if (!inputs.has(key)) inputs.set(key, new Set());
      inputs.get(key)!.add(split);
    }
    for (const view of [...views, 'preference'] as const) {
      const name = split + '.' + view + '.jsonl';
      if (view === 'preference' && !Object.hasOwn(m.files, name)) continue;
      const seen = new Set<string>();
      for (const line of read(name)) {
        const row = JSON.parse(line);
        const pref = view === 'preference';
        const mode = pref ? row.view : view;
        const id = row.projectGroup + '/' + row.id;
        if (!views.includes(mode)) throw Error('未知视图');
        const ref = refs.get(pref ? id.slice(0, -mode.length - 1) : id);
        if (!ref || seen.has(id) || row.split !== split || row.kind !== ref.kind ||
            (pref && !id.endsWith('-' + mode)) ||
            !isDeepStrictEqual(pref ? row.prompt : row.messages.slice(0, 2), projectMessages(ref, mode)))
          throw Error('视图与参考输入不一致：' + name);
        seen.add(id);
      }
      if (view !== 'preference' && seen.size !== refs.size) throw Error('视图缺行：' + name);
    }
  }
  if (readdirSync(dir).some(name => name.endsWith('.jsonl') && !checked.has(name)))
    throw Error('存在未列入清单的 JSONL 文件');
  if (total !== m.emitted || Object.keys(m.files).some(f => !checked.has(f))) throw Error('冻结文件清单或总数不匹配');
  const overlaps = [...inputs].filter(([, sets]) => sets.size > 1)
    .map(([inputDigest, sets]) => ({ inputDigest, splits: [...sets] }));
  return { version: 1, ok: !overlaps.length, total, files: checked.size, groups: groups.size,
    splitCounts: m.splitCounts, uniqueInputs: inputs.size, overlaps };
}
