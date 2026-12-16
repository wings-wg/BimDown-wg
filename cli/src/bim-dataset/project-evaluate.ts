import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Message } from './dataset.js';
import { executePlan, sameAnswer, PROJECT_TOOLSET } from './pal-tools.js';
import type { RlvrRow } from './package.js';
import { REWARD_VERSION, isLocationKind, isNumericKind, projectMessages, projectViews, scoreProjectResponse,
  type ProjectScore, type ProjectView } from './project-reward.js';
import type { Candidate } from './project.js';

type Reply = { content: string; doneReason?: string; evalCount?: number; totalDurationNs?: number };
type Completion = (messages: Message[]) => Promise<Reply>;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export type ProjectEvalRow = {
  id: string; kind: Candidate['kind']; source: RlvrRow['source']; view: ProjectView; promptDigest: string;
  status: 'answered' | 'invalid-response' | 'request-error'; reply?: Reply; error?: string;
  score: ProjectScore | null;
};

/** Load a frozen evaluation split and re-verify digests and reference executions. Training splits are refused. */
export function loadProjectSplit(packageDir: string, split: string) {
  if (split === 'train') throw new Error('训练集不能用于独立评测');
  const manifest = JSON.parse(readFileSync(join(packageDir, 'manifest.json'), 'utf8'));
  const name = `${split}.rlvr.jsonl`;
  if (manifest?.version !== 2 || manifest.rewardVersion !== REWARD_VERSION || manifest.toolset !== PROJECT_TOOLSET ||
      typeof manifest.files?.[name] !== 'string') throw new Error('冻结包版本、奖励或工具集不一致，或缺少 ' + name);
  const text = readFileSync(join(packageDir, name), 'utf8');
  if (sha(text) !== manifest.files[name]) throw new Error('评测文件摘要与冻结清单不一致');
  const rows = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line) as RlvrRow);
  for (const row of rows) {
    const run = executePlan(row.evidence, row.reference.plan);
    if (row.split !== split || run.status !== 'executed' || run.executionDigest !== row.reference.executionDigest ||
        !sameAnswer(run.result, row.reference.answer)) throw new Error('参考执行复核失败：' + row.id);
  }
  return { rows, datasetDigest: manifest.files[name] as string };
}

function rate(rows: ProjectEvalRow[], predicate: (row: ProjectEvalRow) => boolean) {
  const count = rows.filter(predicate).length;
  return { count, total: rows.length, rate: rows.length ? count / rows.length : null };
}

function summarize(rows: ProjectEvalRow[]) {
  const pal = rows.filter(row => row.view === 'pal-qra');
  return {
    requests: rows.length,
    requestErrors: rate(rows, r => r.status === 'request-error'),
    formatFailures: rate(rows, r => r.status === 'invalid-response'),
    correct: rate(rows, r => r.score?.correct === true),
    localization: rate(rows.filter(r => isLocationKind(r.kind)), r => r.score?.correct === true),
    numerical: rate(rows.filter(r => isNumericKind(r.kind)), r => r.score?.correct === true),
    // Denominator: missing-evidence items. Format failures are not counted as false bindings.
    falseBindingOnMissing: rate(rows.filter(r => r.kind === 'missing-room'), r => r.score?.falseBinding === true),
    abstainedOnComputable: rate(rows.filter(r => r.kind !== 'missing-room'), r => r.score?.abstained === true),
    meanReward: rows.length ? rows.reduce((s, r) => s + (r.score?.reward ?? -0.5), 0) / rows.length : null,
    ...(pal.length ? {
      planExecuted: rate(pal, r => r.score?.execution?.status === 'executed'),
      planRejectedByGate: Object.fromEntries(['C3-03', 'C3-04', 'C3-06', 'C3-07'].map(gate =>
        [gate, pal.filter(r => r.score?.execution && r.score.execution.status !== 'executed' && r.score.execution.gate === gate).length])),
    } : {}),
  };
}

/** Independent zero-shot evaluation over a frozen split. Each request carries only its own prompt. */
export async function evaluateProjectSplit(rows: RlvrRow[], complete: Completion, {
  views = ['text-qra', 'pal-qra'], model, datasetDigest, split, onRow,
}: { views?: readonly ProjectView[]; model: object; datasetDigest: string; split: string; onRow?: (row: ProjectEvalRow) => void }) {
  if (!views.length || views.some(v => !projectViews.includes(v)) || new Set(views).size !== views.length)
    throw new Error('评测视图无效或重复');
  const out: ProjectEvalRow[] = [];
  for (const item of rows) {
    const candidate: Candidate = { kind: item.kind, question: item.question, evidence: item.evidence, answer: item.reference.answer };
    for (const view of views) {
      const messages = projectMessages(candidate, view);
      let reply: Reply | undefined, error: string | undefined;
      try { reply = await complete(messages); }
      catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
      const score = reply ? scoreProjectResponse(candidate, reply.content, view) : null;
      const row: ProjectEvalRow = { id: item.id, kind: item.kind, source: item.source, view,
        promptDigest: sha(JSON.stringify(messages)),
        status: !reply ? 'request-error' : score!.format ? 'answered' : 'invalid-response',
        ...(reply && { reply }), ...(error && { error }), score };
      out.push(row);
      onRow?.(row);
    }
  }
  const kinds = [...new Set(out.map(r => r.kind))];
  const byView = Object.fromEntries(views.map(view => {
    const subset = out.filter(r => r.view === view);
    return [view, { ...summarize(subset),
      byKind: Object.fromEntries(kinds.map(kind => [kind, summarize(subset.filter(r => r.kind === kind))])),
      bySource: Object.fromEntries(['revit-host', 'ifc-import'].map(s => [s, summarize(subset.filter(r => r.source === s))])) }];
  }));
  return { version: 1, protocol: 'bimdown-project-eval-v1', rewardVersion: REWARD_VERSION, toolset: PROJECT_TOOLSET,
    split, datasetDigest, model, views, byView, rows: out };
}
