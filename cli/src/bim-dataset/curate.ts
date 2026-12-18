import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateProjectSplits } from './audit.js';
import type { PackagedRow, PreferenceRow, RlvrRow } from './package.js';
import { projectViews, scoreProjectResponse } from './project-reward.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const key = (row: { projectGroup: string; id: string }) => row.projectGroup + '/' + row.id;

export function curateProject(dir: string, output: string, split: 'train' | 'dev-unapproved', cap: number) {
  if (split !== 'train' && split !== 'dev-unapproved') throw Error('不允许导出验证或测试集');
  if (!Number.isSafeInteger(cap) || cap < 1) throw Error('每类上限必须为正整数');
  const audit = validateProjectSplits(dir);
  if (!audit.ok) throw Error('跨集合输入重复，停止抽样');
  if (!audit.splitCounts[split]) throw Error('冻结包无此集合：' + split);
  const manifest = readFileSync(join(dir, 'manifest.json'), 'utf8');
  const source = JSON.parse(manifest);
  function read<T>(view: string): T[] {
    const name = split + '.' + view + '.jsonl';
    const raw = readFileSync(join(dir, name), 'utf8');
    if (hash(raw) !== source.files[name]) throw Error('抽样时文件摘要变化');
    return raw.split(/\r?\n/).filter(s => s.trim()).map(line => JSON.parse(line));
  }
  // Cap each kind independently. Only binary network tasks are stratified by answer.
  const groups = new Map<string, RlvrRow[]>();
  const rank = new Map<string, string>();
  for (const row of read<RlvrRow>('rlvr')) {
    if (!groups.has(row.kind)) groups.set(row.kind, []);
    groups.get(row.kind)!.push(row);
    rank.set(key(row), hash(key(row)));
  }
  const order = (a: RlvrRow, b: RlvrRow) => rank.get(key(a))!.localeCompare(rank.get(key(b))!);
  const selected: RlvrRow[] = [];
  const distribution: Record<string, { available: number; selected: number }> = {};
  for (const [kind, rows] of groups) {
    rows.sort(order);
    let kept = rows.slice(0, cap);
    if (kind === 'mandatory-door' || kind === 'door-reachable') {
      const yes = rows.filter(r => r.reference.answer === '是');
      const no = rows.filter(r => r.reference.answer === '否');
      const n = Math.min(yes.length, no.length, Math.floor(cap/2));
      if (!n) throw Error('二分类缺少正反例或上限不足：' + kind);
      kept = [...yes.slice(0,n), ...no.slice(0,n)];
    }
    distribution[kind] = { available: rows.length, selected: kept.length };
    selected.push(...kept);
  }
  selected.sort(order);
  const refs = new Map(selected.map(r => [key(r), r]));
  const files: Record<string, { count: number; sha256: string }> = {};
  const contents = new Map<string, string>();
  function add(name: string, rows: object[]) {
    const text = rows.map(r => JSON.stringify(r) + '\n').join('');
    contents.set(name, text);
    files[name] = { count: rows.length, sha256: hash(text) };
  }
  for (const view of projectViews) {
    const rows = new Map(read<PackagedRow>(view).map(r => [key(r), r]));
    add(split + '.sft.' + view + '.jsonl', selected.map(ref => {
      const row = rows.get(key(ref))!;
      const answer = row.messages[2];
      if (row.messages.length !== 3 || answer?.role !== 'assistant' ||
          !scoreProjectResponse({ ...ref, answer: ref.reference.answer }, answer.content, view).correct)
        throw Error('监督答案复核失败：' + row.id);
      return { id: row.id, split, projectGroup: row.projectGroup, kind: row.kind, messages: row.messages };
    }));
  }
  if (source.files[split + '.preference.jsonl']) {
    const pairs = read<PreferenceRow>('preference').flatMap(p => {
      const id = p.id.slice(0, -p.view.length - 1);
      const ref = refs.get(key({ ...p, id }));
      if (!ref) return [];
      const candidate = { ...ref, answer: ref.reference.answer };
      const chosen = scoreProjectResponse(candidate, p.chosen, p.view);
      const rejected = scoreProjectResponse(candidate, p.rejected, p.view);
      if (!chosen.correct || rejected.correct || !rejected.format || chosen.reward <= rejected.reward)
        throw Error('偏好对复核失败：' + p.id);
      const conversation = (content: string) => [...p.prompt, { role: 'assistant', content }];
      return [{ id, split, projectGroup: p.projectGroup, kind: p.kind, view: p.view,
        perturbation: p.perturbation, chosen: conversation(p.chosen), rejected: conversation(p.rejected) }];
    });
    if (pairs.length) add(split + '.dpo.jsonl', pairs);
  }
  add(split + '.rlvr.jsonl', selected);
  const result = { version: 1, sourceManifestDigest: hash(manifest), split, cap,
    method: 'kind-cap-sha256-binary-equal@1', distribution, selected: selected.length, files };
  mkdirSync(output);
  for (const [name, content] of contents) writeFileSync(join(output, name), content, { flag: 'wx' });
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}
