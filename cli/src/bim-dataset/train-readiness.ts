import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Message } from './dataset.js';
import type { RlvrRow } from './package.js';
import { executePlan } from './pal-tools.js';
import { projectViews, scoreProjectResponse, type ProjectView } from './project-reward.js';

export const TOKEN_ESTIMATE_METHOD = 'conservative-cjk-latin-heuristic@1' as const;

const LEAK_PATTERNS: readonly { name: string; regex: RegExp }[] = [
  { name: 'host-path', regex: /(?:\/Users\/|\/home\/|[A-Za-z]:\\\\)/ },
  { name: 'source-extension', regex: /\.(?:rvt|ifc|dwg)\b/i },
  { name: 'raw-uuid', regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
];

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Conservative heuristic token estimator (not a model-specific BPE tokenizer).
 * Counts CJK characters at ~1.5 tokens and non-CJK characters at ~1/3.5 tokens plus message framing overhead.
 */
export function estimateMessageTokens(messages: readonly Message[]): number {
  let total = 4; // conversation framing overhead
  for (const m of messages) {
    total += 4; // per-message role/header overhead
    const text = m.content ?? '';
    let cjk = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
        cjk++;
      }
    }
    const other = text.length - cjk;
    total += Math.ceil(cjk * 1.5 + other / 3.5);
  }
  return total;
}

export type LengthStats = {
  count: number;
  minTokens: number;
  p50Tokens: number;
  p95Tokens: number;
  maxTokens: number;
  overflowCount: number;
  overflowIds: string[];
};

function computeLengthStats(entries: Array<{ id: string; tokens: number }>, maxTokenBudget: number): LengthStats {
  if (!entries.length) {
    return { count: 0, minTokens: 0, p50Tokens: 0, p95Tokens: 0, maxTokens: 0, overflowCount: 0, overflowIds: [] };
  }
  const sorted = [...entries].sort((a, b) => a.tokens - b.tokens);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))].tokens;
  const overflow = entries.filter(e => e.tokens > maxTokenBudget).map(e => e.id);
  return {
    count: entries.length,
    minTokens: sorted[0].tokens,
    p50Tokens: at(0.5),
    p95Tokens: at(0.95),
    maxTokens: sorted[sorted.length - 1].tokens,
    overflowCount: overflow.length,
    overflowIds: overflow.slice(0, 20),
  };
}

export type CheckCuratedOptions = {
  /** Maximum estimated token budget per training example (default: 4096). */
  maxTokens?: number;
  /** Extra literal substrings forbidden in any curated row. */
  forbidPatterns?: readonly string[];
  /** Optional new directory to export trainer-ready JSONL (OpenAI chat SFT + TRL DPO). */
  exportDir?: string;
};

export type CuratedReadinessReport = {
  schemaVersion: 'curated-readiness@1';
  ok: boolean;
  split: 'train' | 'dev-unapproved';
  trainingPermission: 'approved-train' | 'dev-unapproved-only';
  tokenEstimateMethod: typeof TOKEN_ESTIMATE_METHOD;
  maxTokenBudget: number;
  selectedTasks: number;
  dpoPairs: number;
  byKind: Record<string, number>;
  byProjectGroup: Record<string, number>;
  byPerturbation: Record<string, number>;
  lengthStats: Record<ProjectView | 'dpo', LengthStats>;
  issues: string[];
  exportedFiles?: Record<string, { count: number; sha256: string }>;
};

type CuratedSftRow = {
  id: string;
  split: string;
  projectGroup: string;
  kind: string;
  messages: Message[];
};

type CuratedDpoRow = {
  id: string;
  split: string;
  projectGroup: string;
  kind: string;
  view: ProjectView;
  perturbation: string;
  chosen: Message[];
  rejected: Message[];
};

function scanLeaks(text: string, label: string, forbidPatterns: readonly string[], issues: string[]) {
  for (const pat of LEAK_PATTERNS) {
    if (pat.regex.test(text)) {
      issues.push(`${label} 脱敏检查失败（命中 ${pat.name}）`);
    }
  }
  for (const token of forbidPatterns) {
    if (token && text.includes(token)) {
      issues.push(`${label} 脱敏检查失败（命中禁用词）`);
    }
  }
}

function validRoleSequence(messages: unknown): messages is [Message, Message, Message] {
  if (!Array.isArray(messages) || messages.length !== 3) return false;
  return messages[0]?.role === 'system' && typeof messages[0].content === 'string' && messages[0].content.trim().length > 0 &&
    messages[1]?.role === 'user' && typeof messages[1].content === 'string' && messages[1].content.trim().length > 0 &&
    messages[2]?.role === 'assistant' && typeof messages[2].content === 'string' && messages[2].content.trim().length > 0;
}

/**
 * Audits a `curateProject` output directory for trainer readiness:
 * verifies file SHA-256 digests, row-by-row alignment across SFT/RLVR views,
 * message role templates, PAL execution digests, DPO prompt prefix & reward margins,
 * conservative token budget limits, and de-identification.
 * Optionally exports clean trainer-compatible JSONL without elevating `dev-unapproved` permission.
 */
export function checkCuratedDataset(dir: string, options?: CheckCuratedOptions): CuratedReadinessReport {
  const maxTokenBudget = options?.maxTokens ?? 4096;
  if (!Number.isSafeInteger(maxTokenBudget) || maxTokenBudget < 64) {
    throw new Error('maxTokens 必须为不小于 64 的整数');
  }
  const forbidPatterns = options?.forbidPatterns ?? [];
  const manifestRaw = readFileSync(join(dir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const split = manifest?.split;
  if (split !== 'train' && split !== 'dev-unapproved') {
    throw new Error('抽样清单 split 无效（仅支持 train 或 dev-unapproved）');
  }
  const issues: string[] = [];
  const filesMeta: Record<string, { count: number; sha256: string }> = manifest.files ?? {};

  const readVerified = <T>(fileName: string): { rows: T[]; raw: string } => {
    const meta = filesMeta[fileName];
    if (!meta) {
      issues.push(`缺少清单文件记录：${fileName}`);
      return { rows: [], raw: '' };
    }
    const raw = readFileSync(join(dir, fileName), 'utf8');
    if (sha256(raw) !== meta.sha256) {
      issues.push(`文件摘要不匹配：${fileName}`);
    }
    const lines = raw.split(/\r?\n/).filter(s => s.trim());
    if (lines.length !== meta.count) {
      issues.push(`文件行数与清单不符：${fileName}（实际 ${lines.length}，清单 ${meta.count}）`);
    }
    const rows: T[] = [];
    for (const [idx, line] of lines.entries()) {
      try {
        rows.push(JSON.parse(line) as T);
      } catch {
        issues.push(`${fileName} 第 ${idx + 1} 行不是合法 JSON`);
      }
    }
    scanLeaks(raw, fileName, forbidPatterns, issues);
    return { rows, raw };
  };

  const { rows: rlvrRows } = readVerified<RlvrRow>(`${split}.rlvr.jsonl`);
  const byKind: Record<string, number> = {};
  const byProjectGroup: Record<string, number> = {};
  const byPerturbation: Record<string, number> = {};
  const rlvrByKey = new Map<string, RlvrRow>();

  for (const [idx, row] of rlvrRows.entries()) {
    byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
    byProjectGroup[row.projectGroup] = (byProjectGroup[row.projectGroup] ?? 0) + 1;
    const key = `${row.projectGroup}/${row.id}`;
    if (rlvrByKey.has(key)) {
      issues.push(`rlvr 第 ${idx + 1} 行存在重复任务键：${key}`);
    }
    rlvrByKey.set(key, row);
    const exec = executePlan(row.evidence, row.reference.plan);
    if (exec.status !== 'executed' || exec.executionDigest !== row.reference.executionDigest) {
      issues.push(`rlvr 任务 ${row.id} 的参考计划执行摘要核验失败`);
    }
  }

  const sftByView: Record<ProjectView, CuratedSftRow[]> = { 'text-qa': [], 'text-qra': [], 'pal-qra': [] };
  const lengthStats: Record<ProjectView | 'dpo', LengthStats> = {
    'text-qa': computeLengthStats([], maxTokenBudget),
    'text-qra': computeLengthStats([], maxTokenBudget),
    'pal-qra': computeLengthStats([], maxTokenBudget),
    dpo: computeLengthStats([], maxTokenBudget),
  };

  for (const view of projectViews) {
    const fileName = `${split}.sft.${view}.jsonl`;
    const { rows } = readVerified<CuratedSftRow>(fileName);
    sftByView[view] = rows;
    if (rows.length !== rlvrRows.length) {
      issues.push(`${fileName} 行数（${rows.length}）与 rlvr（${rlvrRows.length}）不对齐`);
    }
    const tokenEntries: Array<{ id: string; tokens: number }> = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const ref = rlvrRows[i];
      if (ref && (row.id !== ref.id || row.projectGroup !== ref.projectGroup || row.kind !== ref.kind)) {
        issues.push(`${fileName} 第 ${i + 1} 行与 rlvr 顺序/键不对齐`);
      }
      if (!validRoleSequence(row.messages)) {
        issues.push(`${fileName} 第 ${i + 1} 行消息角色序列无效`);
        continue;
      }
      tokenEntries.push({ id: row.id, tokens: estimateMessageTokens(row.messages) });
      if (ref) {
        const score = scoreProjectResponse({ ...ref, answer: ref.reference.answer }, row.messages[2].content, view);
        if (!score.correct) {
          issues.push(`${fileName} 第 ${i + 1} 行（${row.id}）助手回复未通过奖励复核`);
        }
      }
    }
    lengthStats[view] = computeLengthStats(tokenEntries, maxTokenBudget);
    if (lengthStats[view].overflowCount > 0) {
      issues.push(`${fileName} 有 ${lengthStats[view].overflowCount} 条样本超过预算 ${maxTokenBudget} tokens`);
    }
  }

  let dpoRows: CuratedDpoRow[] = [];
  if (filesMeta[`${split}.dpo.jsonl`]) {
    dpoRows = readVerified<CuratedDpoRow>(`${split}.dpo.jsonl`).rows;
    const dpoTokenEntries: Array<{ id: string; tokens: number }> = [];
    for (let i = 0; i < dpoRows.length; i++) {
      const row = dpoRows[i];
      byPerturbation[row.perturbation] = (byPerturbation[row.perturbation] ?? 0) + 1;
      if (!validRoleSequence(row.chosen) || !validRoleSequence(row.rejected)) {
        issues.push(`dpo 第 ${i + 1} 行 chosen/rejected 消息序列无效`);
        continue;
      }
      if (row.chosen[0].content !== row.rejected[0].content || row.chosen[1].content !== row.rejected[1].content) {
        issues.push(`dpo 第 ${i + 1} 行（${row.id}）chosen 与 rejected 的提示前缀不一致`);
      }
      const tokens = Math.max(estimateMessageTokens(row.chosen), estimateMessageTokens(row.rejected));
      dpoTokenEntries.push({ id: `${row.id}:${row.view}`, tokens });

      const ref = rlvrByKey.get(`${row.projectGroup}/${row.id}`);
      if (!ref) {
        issues.push(`dpo 第 ${i + 1} 行（${row.id}）未关联到 rlvr 参考任务`);
      } else {
        const cand = { ...ref, answer: ref.reference.answer };
        const chosenScore = scoreProjectResponse(cand, row.chosen[2].content, row.view);
        const rejectedScore = scoreProjectResponse(cand, row.rejected[2].content, row.view);
        if (!chosenScore.correct || rejectedScore.correct || !rejectedScore.format || chosenScore.reward <= rejectedScore.reward) {
          issues.push(`dpo 第 ${i + 1} 行（${row.id}:${row.view}）偏好对奖励差复核失败`);
        }
      }
    }
    lengthStats.dpo = computeLengthStats(dpoTokenEntries, maxTokenBudget);
    if (lengthStats.dpo.overflowCount > 0) {
      issues.push(`dpo 有 ${lengthStats.dpo.overflowCount} 条偏好对超过预算 ${maxTokenBudget} tokens`);
    }
  }

  let exportedFiles: Record<string, { count: number; sha256: string }> | undefined;
  if (options?.exportDir && issues.length === 0) {
    mkdirSync(options.exportDir);
    exportedFiles = {};
    const emit = (name: string, rows: object[]) => {
      const text = rows.map(r => JSON.stringify(r) + '\n').join('');
      writeFileSync(join(options.exportDir!, name), text, { flag: 'wx' });
      exportedFiles![name] = { count: rows.length, sha256: sha256(text) };
    };
    for (const view of projectViews) {
      emit(`${split}.openai-sft.${view}.jsonl`, sftByView[view].map(r => ({ messages: r.messages })));
    }
    if (dpoRows.length) {
      emit(`${split}.trl-dpo.jsonl`, dpoRows.map(r => ({
        prompt: r.chosen.slice(0, 2),
        chosen: [r.chosen[2]],
        rejected: [r.rejected[2]],
      })));
    }
    const exportManifest = {
      schemaVersion: 'trainer-export@1',
      split,
      trainingPermission: split === 'train' ? 'approved-train' : 'dev-unapproved-only',
      sourceCuratedManifestSha256: sha256(manifestRaw),
      tokenEstimateMethod: TOKEN_ESTIMATE_METHOD,
      maxTokenBudget,
      files: exportedFiles,
    };
    writeFileSync(join(options.exportDir, 'manifest.json'), JSON.stringify(exportManifest, null, 2) + '\n', { flag: 'wx' });
  }

  return {
    schemaVersion: 'curated-readiness@1',
    ok: issues.length === 0,
    split,
    trainingPermission: split === 'train' ? 'approved-train' : 'dev-unapproved-only',
    tokenEstimateMethod: TOKEN_ESTIMATE_METHOD,
    maxTokenBudget,
    selectedTasks: rlvrRows.length,
    dpoPairs: dpoRows.length,
    byKind,
    byProjectGroup,
    byPerturbation,
    lengthStats,
    issues,
    ...(exportedFiles ? { exportedFiles } : {}),
  };
}
