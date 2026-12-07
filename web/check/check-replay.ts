import { validateReplayDigest } from './core/execution-validation.js';
import type { DataSource } from 'bimdown-editor';
import { importJsonRules, type CheckItem } from './check-import.js';
import { runModelCheck, type RoomClearHeightEntry } from './check-model.js';
import { checkRule, fingerprint } from './check-run-fingerprint.js';
import { parseToolRecipe, toolId, verifyToolRecipe, type ToolEntry } from './core/tool-recipes.js';
import type { StoreyChoice } from './storey-height.js';

type Arguments = Parameters<typeof runModelCheck>;
export const REPLAY_MAX_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 5000;
class ReplayCaptureLimitError extends Error {}
const present = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const allowedPath = (path: string) => ['project_metadata.json', 'global/level.csv', 'engineering_evidence.json'].includes(path) ||
  /^[^/\\:\0]+\/(?:space|door|window|structure_slab|stair|stair_run|stair_landing)\.(?:csv|geojson)$/.test(path) &&
  !['.', '..'].includes(path.split('/')[0]);
const ruleFields = ['rule', 'clearHeightRule', 'doorWidthRule', 'overlapRule', 'componentMinimumRule', 'dwellingMinimumRule',
  'conditionalRequirementRule', 'groupedCountRule', 'roomPlacementRule'] as const;
export type CheckReplay = {
  kind: 'bimdown-model-check-replay'; version: 1;
  inputs: { items: CheckItem[]; choices: [string, StoreyChoice][]; reviewedLevels: (string | null)[];
    clearHeight?: { snapshot: string; entries: [string, RoomClearHeightEntry][] } };
  files: { path: string; text: string | null; digest: string }[];
  expected: { modelVersion: string; reportDigest: string; reportSchema?: 'feasibility-v1' | 'evidence-graph-v1' | 'execution-plan-v1' | 'execution-validation-v1' | 'execution-validation-v2' | 'slab-plan-v1' };
  digest: string;
};

/** Reconstruct execution bindings through the same approved rule/primitive validators as JSON import. */
function checkedItems(items: CheckItem[]) {
  if (!Array.isArray(items) || !items.length || items.length > 500 || new Set(items.map(item => item?.id)).size !== items.length)
    throw new Error('复算包条款数量或编号无效。');
  return items.map(item => {
    if (!item || !present(item.id) || !present(item.title) || !item.source ||
        ![item.source.document, item.source.locator, item.source.text].every(present) ||
        (item.reason !== undefined && typeof item.reason !== 'string') ||
        (item.pendingRuleVersion !== undefined && !present(item.pendingRuleVersion))) throw new Error('复算包条款来源无效。');
    const fields = ruleFields.filter(field => item[field] !== undefined);
    if (fields.length > 1) throw new Error('同一条款不能含多个执行绑定。');
    const base = { id: item.id, title: item.title, source: item.source, clause: item.clause, plan: item.plan, reason: item.reason,
      ...(item.pendingRuleVersion !== undefined && { pendingRuleVersion: item.pendingRuleVersion }) };
    if (!fields.length) return base;
    const rule = checkRule(item)!;
    if (rule.id !== item.id || !rule.source || rule.source.document !== item.source.document || rule.source.locator !== item.source.locator ||
        rule.source.text !== item.source.text) throw new Error('复算包规则与原文来源不一致。');
    let tools: ToolEntry[] = [];
    if (item.libraryTool) {
      const tool = item.libraryTool, recipe = parseToolRecipe(tool.recipe);
      if (!recipe || tool.status !== 'active' || tool.version !== 1 || tool.id !== toolId(recipe)) throw new Error('复算包包含未启用或未注册工具。');
      tools = [{ ...tool, recipe, verification: verifyToolRecipe(recipe) }];
    }
    const [bound] = importJsonRules(JSON.stringify({ rules: [{ ...rule, reviewed: true,
      ...(tools.length && { registeredToolId: tools[0].id }) }] }), tools);
    if (!checkRule(bound) || !bound[fields[0]]) throw new Error('复算包规则、工具或执行绑定不受支持。');
    return { ...bound, ...base };
  });
}
function checkedInputs(inputs: CheckReplay['inputs']) {
  if (!inputs || !Array.isArray(inputs.choices) || inputs.choices.length > 20_000 ||
      !Array.isArray(inputs.reviewedLevels) || inputs.reviewedLevels.length !== 2 ||
      !inputs.reviewedLevels.every(value => value === null || typeof value === 'string')) throw new Error('复算包模型复核输入无效。');
  const seen = new Set<string>();
  for (const entry of inputs.choices) {
    if (!Array.isArray(entry) || entry.length !== 2 || !present(entry[0]) || seen.has(entry[0])) throw new Error('复算包楼层选择重复或无效。');
    seen.add(entry[0]); const choice = entry[1];
    if (!choice || !['upper', 'manual', 'pending', 'excluded'].includes(choice.mode) ||
        choice.mode === 'upper' && !present(choice.id) || choice.mode === 'manual' &&
        (typeof choice.height !== 'string' || typeof choice.source !== 'string')) throw new Error('复算包楼层选择格式无效。');
  }
  if (inputs.clearHeight) {
    const input = inputs.clearHeight;
    if (typeof input.snapshot !== 'string' || !Array.isArray(input.entries) || input.entries.length > 20_000) throw new Error('复算包临时净高输入无效。');
    const keys = new Set<string>();
    for (const entry of input.entries) {
      if (!Array.isArray(entry) || entry.length !== 2 || !present(entry[0]) || keys.has(entry[0])) throw new Error('复算包房间复核重复或无效。');
      keys.add(entry[0]); const row = entry[1];
      if (!row || !['pending', 'applies', 'excluded', 'sloped'].includes(row.applicability) ||
          ![row.minimumHeight, row.usableArea, row.source].every(value => typeof value === 'string') ||
          !row.lowAreas || typeof row.lowAreas !== 'object' || Array.isArray(row.lowAreas) ||
          !Object.values(row.lowAreas).every(value => typeof value === 'string')) throw new Error('复算包房间复核字段无效。');
    }
  }
  return { ...inputs, items: checkedItems(inputs.items) };
}
async function replayDigest(packet: Omit<CheckReplay, 'digest'>) {
  return fingerprint({ kind: packet.kind, version: packet.version, inputs: packet.inputs,
    files: packet.files.map(({ path, text, digest }) => [path, text === null, digest]), expected: packet.expected });
}
async function execute(inputs: CheckReplay['inputs'], files: ReadonlyMap<string, string | null>) {
  const ds = { fetchText: async (path: string) => {
    if (!files.has(path)) throw new Error(`复算包缺少执行依赖：${path}。`);
    return files.get(path)!;
  } };
  return runModelCheck(ds, inputs.items, new Map(inputs.choices), inputs.reviewedLevels,
    inputs.clearHeight && { snapshot: inputs.clearHeight.snapshot, entries: new Map(inputs.clearHeight.entries) });
}

async function captureModelCheck(ds: Pick<DataSource, 'fetchText'>, items: Arguments[1], choices: Arguments[2],
  reviewedLevels: Arguments[3], clearHeight?: Arguments[4]) {
  const inputs = checkedInputs(JSON.parse(JSON.stringify({ items, choices: [...choices], reviewedLevels,
    ...(clearHeight && { clearHeight: { snapshot: clearHeight.snapshot, entries: [...clearHeight.entries] } }) })));
  const reads = new Map<string, Promise<string | null>>(); let size = 0;
  const snapshotReader = { fetchText: (path: string) => {
    if (!allowedPath(path)) throw new Error('复算快照请求了不支持的模型路径。');
    if (!reads.has(path)) {
      if (reads.size >= MAX_FILES) throw new ReplayCaptureLimitError('复算快照文件过多，请缩小模型范围。');
      reads.set(path, ds.fetchText(path).then(text => {
        if (text !== null && typeof text !== 'string') throw new Error('模型文件读取结果无效。');
        size += text === null ? 0 : bytes(text);
        if (size > REPLAY_MAX_BYTES) throw new ReplayCaptureLimitError('复算快照超过 50 MiB，请缩小模型范围。');
        return text;
      }));
    }
    return reads.get(path)!;
  } };
  const report = await runModelCheck(snapshotReader, inputs.items, new Map(inputs.choices), inputs.reviewedLevels,
    inputs.clearHeight && { snapshot: inputs.clearHeight.snapshot, entries: new Map(inputs.clearHeight.entries) });
  const files = await Promise.all([...reads].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(async ([path, read]) => {
    const text = await read;
    if (await ds.fetchText(path) !== text) throw new Error('模型或证据在核查期间变化，请刷新后重新运行。');
    return { path, text, digest: await fingerprint(text) };
  }));
  const base: Omit<CheckReplay, 'digest'> = { kind: 'bimdown-model-check-replay', version: 1, inputs, files,
    expected: { modelVersion: report.modelVersion, reportDigest: await fingerprint(report),
      reportSchema: report.slabExecutions ? 'slab-plan-v1' : report.executionValidations ? 'execution-validation-v2' : report.executionPlans ? 'execution-plan-v1' : report.evidenceGraphs ? 'evidence-graph-v1' : 'feasibility-v1' } };
  const replay: CheckReplay = { ...base, digest: await replayDigest(base) };
  if (bytes(JSON.stringify(replay)) > REPLAY_MAX_BYTES) throw new ReplayCaptureLimitError('复算包超过 50 MiB，请缩小模型范围。');
  return { report, replay };
}

export async function runModelCheckWithReplay(ds: Pick<DataSource, 'fetchText'>, items: Arguments[1], choices: Arguments[2],
  reviewedLevels: Arguments[3], clearHeight?: Arguments[4]): Promise<{
    report: Awaited<ReturnType<typeof runModelCheck>>; replay?: CheckReplay; replayUnavailable?: string;
  }> {
  try { return await captureModelCheck(ds, items, choices, reviewedLevels, clearHeight); }
  catch (error) {
    if (!(error instanceof ReplayCaptureLimitError)) throw error;
    // Optional export limits do not remove the existing ordinary check capability.
    const report = await runModelCheck(ds, items, choices, reviewedLevels, clearHeight);
    return { report, replayUnavailable: error.message };
  }
}

export async function readCheckReplay(value: unknown): Promise<CheckReplay> {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof json !== 'string' || bytes(json) > REPLAY_MAX_BYTES) throw new Error('复算包超过 50 MiB 或格式无效。');
  const packet = JSON.parse(json) as CheckReplay;
  if (packet?.kind !== 'bimdown-model-check-replay' || packet.version !== 1 || !hash(packet.digest) ||
      !hash(packet.expected?.modelVersion) || !hash(packet.expected.reportDigest) || !Array.isArray(packet.files) ||
      (packet.expected.reportSchema !== undefined && !['feasibility-v1', 'evidence-graph-v1', 'execution-plan-v1', 'execution-validation-v1', 'execution-validation-v2', 'slab-plan-v1'].includes(packet.expected.reportSchema)) ||
      !packet.files.length || packet.files.length > MAX_FILES) throw new Error('复算包版本或清单格式无效。');
  const paths = new Set<string>();
  for (const file of packet.files) {
    if (!file || typeof file.path !== 'string' || !allowedPath(file.path) || paths.has(file.path) ||
        !(file.text === null || typeof file.text === 'string') || !hash(file.digest)) throw new Error('复算包含无效、重复或不支持的文件路径。');
    paths.add(file.path);
    if (file.digest !== await fingerprint(file.text)) throw new Error(`复算包文件摘要不一致：${file.path}。`);
  }
  if (packet.digest !== await replayDigest(packet)) throw new Error('复算包输入或清单摘要不一致。');
  const checked = checkedInputs(packet.inputs);
  // Validation may normalize bindings; a package must retain its captured interpretation.
  if (await fingerprint(checked) !== await fingerprint(packet.inputs)) throw new Error('复算包的规则或工具绑定已不兼容，请重新生成。');
  return { ...packet, inputs: checked };
}
export async function replayModelCheck(value: unknown) {
  const packet = await readCheckReplay(value);
  const report = await execute(packet.inputs, new Map(packet.files.map(file => [file.path, file.text])));
  const { feasibility, evidenceGraphs, executionPlans, executionValidations, slabExecutions: _slabExecutions, ...legacyReport } = report;
  const schema = packet.expected.reportSchema;
  const actualDigest = await fingerprint(schema === 'slab-plan-v1' ? report
    : schema === 'execution-validation-v2' ? { ...legacyReport, feasibility, evidenceGraphs, executionPlans, executionValidations }
    : schema === 'execution-validation-v1' ? { ...legacyReport, feasibility, evidenceGraphs, executionPlans,
      executionValidations: executionValidations?.map(({ compound: _compound, ...entry }) => entry) }
    : schema === 'execution-plan-v1' ? { ...legacyReport, feasibility, evidenceGraphs, executionPlans }
    : schema === 'evidence-graph-v1' ? { ...legacyReport, feasibility, evidenceGraphs }
      : schema === 'feasibility-v1' ? { ...legacyReport, feasibility } : legacyReport);
  const validation = validateReplayDigest({ modelVersion: packet.expected.modelVersion, digest: packet.expected.reportDigest },
    { modelVersion: report.modelVersion, digest: actualDigest });
  return { status: validation.status === 'validated' ? 'match' as const : 'different' as const, validation,
    expectedDigest: packet.expected.reportDigest, actualDigest, report };
}
