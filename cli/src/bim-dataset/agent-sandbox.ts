import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseCsvText } from '../utils/csv-text.js';
import { safeScopeSegment } from '../engineering/model-catalog.js';

export type AgentOperation =
  | {
      op: 'update-param';
      target: { scope: string; table: string; id: string };
      column: string;
      expectedBefore: string;
      value: string | number;
    }
  | {
      op: 'add-row';
      target: { scope: string; table: string; id: string };
      values: Record<string, string | number>;
    }
  | {
      op: 'delete-row';
      target: { scope: string; table: string; id: string };
      allowCascade?: boolean;
    };

export interface SandboxOptions {
  allowedTables?: string[];
  verifyPost?: (sandboxDir: string) => { ok: boolean; reason?: string };
}

export interface SandboxReplayResult {
  status: 'applied-and-rolled-back' | 'rejected' | 'post-check-failed';
  code: string;
  operationDigest: string;
  beforeDigest: string;
  afterDigest: string;
  changedFiles: string[];
  changedRows: number;
  invariantsPassed: boolean;
  rollbackVerified: boolean;
  reward: number;
  reason?: string;
}

const sha = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');
const safeName = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s);

function csvCell(s: string): string {
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function serializeCsv(headers: string[], rows: Record<string, string>[]): string {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map(h => csvCell(row[h] ?? '')).join(','));
  }
  return lines.join('\n') + '\n';
}

function snapshotInventory(root: string): Map<string, { sha256: string; content: Buffer }> {
  const map = new Map<string, { sha256: string; content: Buffer }>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        const content = readFileSync(full);
        map.set(relative(root, full).replace(/\\/g, '/'), { sha256: sha(content), content });
      }
    }
  };
  walk(root);
  return map;
}

function inventoryDigest(inv: Map<string, { sha256: string }>): string {
  const entries = [...inv.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v.sha256]);
  return sha(JSON.stringify(entries));
}

function rollbackSandbox(sandboxDir: string, before: Map<string, { sha256: string; content: Buffer }>): boolean {
  const after = snapshotInventory(sandboxDir);
  for (const rel of after.keys()) {
    if (!before.has(rel)) rmSync(join(sandboxDir, rel), { force: true });
  }
  for (const [rel, { content }] of before) {
    writeFileSync(join(sandboxDir, rel), content);
  }
  const restored = snapshotInventory(sandboxDir);
  return inventoryDigest(restored) === inventoryDigest(before);
}

/**
 * Replay a typed agent edit operation inside an isolated sandbox copy of a BimDown
 * project, verifying scope, pre-conditions, post-invariants, and byte-exact rollback.
 * The original project directory is never modified.
 */
export function replayAgentOperation(
  projectDir: string,
  operation: AgentOperation,
  options: SandboxOptions = {},
): SandboxReplayResult {
  if (!existsSync(projectDir)) throw new Error('项目目录不存在：' + projectDir);
  const opDigest = sha(JSON.stringify(operation));
  const sandbox = mkdtempSync(join(tmpdir(), 'bim-agent-sandbox-'));

  try {
    cpSync(projectDir, sandbox, { recursive: true });
    const beforeInv = snapshotInventory(sandbox);
    const beforeDigest = inventoryDigest(beforeInv);

    const reject = (code: string, reason: string): SandboxReplayResult => ({
      status: 'rejected',
      code,
      operationDigest: opDigest,
      beforeDigest,
      afterDigest: beforeDigest,
      changedFiles: [],
      changedRows: 0,
      invariantsPassed: false,
      rollbackVerified: true,
      reward: -1,
      reason,
    });

    const target = operation?.target;
    if (!target || !safeScopeSegment(target.scope) || !safeName(target.table) || !safeName(target.id)) {
      return reject('invalid-target', '目标作用域、表名或对象标识不合法');
    }
    if (options.allowedTables && !options.allowedTables.includes(target.table)) {
      return reject('table-out-of-scope', '目标表不在允许操作范围内：' + target.table);
    }

    const relPath = `${target.scope}/${target.table}.csv`;
    const absPath = join(sandbox, relPath);
    if (!existsSync(absPath)) return reject('missing-table', '目标 CSV 表不存在：' + relPath);

    const parsed = parseCsvText(readFileSync(absPath, 'utf8'));
    if (parsed.duplicateHeaders?.length || !parsed.headers.includes('id')) {
      return reject('invalid-csv', '目标 CSV 表头无效');
    }

    const rows = parsed.rows.map(r => ({ ...r }));
    let changedRows = 0;

    if (operation.op === 'update-param') {
      if (!safeName(operation.column) || operation.column === 'id' || !parsed.headers.includes(operation.column)) {
        return reject('invalid-column', '字段不可修改或不存在：' + String(operation.column));
      }
      const nextVal = typeof operation.value === 'number'
        ? (Number.isFinite(operation.value) ? String(operation.value) : null)
        : (typeof operation.value === 'string' && !/[\r\n]/.test(operation.value) ? operation.value : null);
      if (nextVal === null) return reject('invalid-value', '新值不是有限数值或单行文本');

      const row = rows.find(r => r.id === target.id);
      if (!row) return reject('missing-row', '未找到目标对象：' + target.id);
      if ((row[operation.column] ?? '') !== operation.expectedBefore) {
        return reject('precondition-mismatch', `前置值不匹配：期望 "${operation.expectedBefore}"，实际 "${row[operation.column] ?? ''}"`);
      }
      row[operation.column] = nextVal;
      changedRows = 1;
    } else if (operation.op === 'add-row') {
      if (rows.some(r => r.id === target.id)) return reject('duplicate-id', '目标标识已存在：' + target.id);
      if (!operation.values || typeof operation.values !== 'object' || Array.isArray(operation.values)) {
        return reject('invalid-values', '新增行缺少字段映射');
      }
      const newRow: Record<string, string> = { id: target.id };
      for (const [k, v] of Object.entries(operation.values)) {
        if (!parsed.headers.includes(k)) return reject('unknown-column', '新增行包含未知列：' + k);
        if (typeof v === 'number' && !Number.isFinite(v)) return reject('invalid-value', '数值无效：' + k);
        if (typeof v === 'string' && /[\r\n]/.test(v)) return reject('invalid-value', '文本不能包含换行：' + k);
        newRow[k] = String(v);
      }
      rows.push(newRow);
      changedRows = 1;
    } else if (operation.op === 'delete-row') {
      const idx = rows.findIndex(r => r.id === target.id);
      if (idx < 0) return reject('missing-row', '未找到目标对象：' + target.id);
      if (!operation.allowCascade) {
        for (const childTable of ['door', 'window']) {
          const childPath = join(sandbox, target.scope, `${childTable}.csv`);
          if (!existsSync(childPath)) continue;
          const childRows = parseCsvText(readFileSync(childPath, 'utf8')).rows;
          if (childRows.some(r => r.host_id === target.id)) {
            return reject('has-hosted-dependents', `对象 ${target.id} 仍被 ${childTable}.csv 中的构件作为宿主引用`);
          }
        }
      }
      rows.splice(idx, 1);
      changedRows = 1;
    } else {
      return reject('unsupported-op', '不支持的操作类型');
    }

    writeFileSync(absPath, serializeCsv(parsed.headers, rows), 'utf8');

    const afterInv = snapshotInventory(sandbox);
    const afterDigest = inventoryDigest(afterInv);
    const changedFiles = [...new Set([...beforeInv.keys(), ...afterInv.keys()])]
      .filter(k => beforeInv.get(k)?.sha256 !== afterInv.get(k)?.sha256)
      .sort();

    let invariantsPassed = true;
    let postReason: string | undefined;
    if (options.verifyPost) {
      const check = options.verifyPost(sandbox);
      invariantsPassed = check.ok;
      postReason = check.reason;
    }

    const rollbackVerified = rollbackSandbox(sandbox, beforeInv);
    if (!invariantsPassed) {
      return {
        status: 'post-check-failed',
        code: 'invariant-violated',
        operationDigest: opDigest,
        beforeDigest,
        afterDigest,
        changedFiles,
        changedRows,
        invariantsPassed: false,
        rollbackVerified,
        reward: -1,
        reason: postReason ?? '后置不变量校验失败',
      };
    }

    return {
      status: 'applied-and-rolled-back',
      code: 'ok',
      operationDigest: opDigest,
      beforeDigest,
      afterDigest,
      changedFiles,
      changedRows,
      invariantsPassed: true,
      rollbackVerified,
      reward: rollbackVerified ? 1 : -1,
    };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}
