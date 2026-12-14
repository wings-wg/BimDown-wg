import { parseCsvText } from '../area/core/csv-text.js';
import { fingerprint, fingerprintText } from '../check/core/fingerprint.js';
import { diffQtoReports, type QtoDiffReport } from './core/diff.js';
import { QTO_TOOL_VERSION, runQto } from './core/execute.js';
import { validateQtoRuleSet } from './core/rule-schema.js';
import {
  buildQtoSnapshotFromFiles,
  QTO_ELEMENT_TABLES,
  QTO_OPENING_TABLES,
  QTO_TYPE_FILES,
} from './core/snapshot-builder.js';
import type {
  QtoModelSnapshot,
  QtoReport,
  QtoRuleSet,
  RunQtoOptions,
} from './core/types.js';

/**
 * Browser-native S1 adapter: loads a normalised QtoModelSnapshot from BimEditor's DataSource.
 * Shares `buildQtoSnapshotFromFiles` with the CLI for 100% parity (GeoJSON offsets,
 * full `types/*_type.csv` & `type_layer.csv` inheritance, and in-memory beam `cut_length`).
 */
export async function loadQtoSnapshotFromDataSource(
  readTextRaw: (path: string) => Promise<string | null>,
): Promise<QtoModelSnapshot> {
  const files = new Map<string, string>();
  const capture = async (path: string): Promise<string | null> => {
    try {
      const text = await readTextRaw(path);
      if (text !== null) files.set(path, text);
      return text;
    } catch {
      return null;
    }
  };

  await capture('project_metadata.json');
  await capture('engineering_evidence.json');
  const levelText = await capture('global/level.csv');
  await Promise.all(QTO_TYPE_FILES.map(p => capture(p)));

  const scopes = levelText
    ? parseCsvText(levelText)
        .rows.map(r => r.id?.trim())
        .filter((id): id is string => Boolean(id))
    : [];

  for (const scope of new Set([...scopes, 'global'])) {
    for (const table of [...QTO_ELEMENT_TABLES, ...QTO_OPENING_TABLES]) {
      const csv = await capture(`${scope}/${table}.csv`);
      if (csv !== null) await capture(`${scope}/${table}.geojson`);
    }
  }

  const digestInput = [...files.keys()]
    .sort()
    .map(p => `${p}\0${files.get(p)!}`)
    .join('\0');
  const modelDigest = await fingerprintText(digestInput);

  return buildQtoSnapshotFromFiles(files, modelDigest);
}

export const DEFAULT_WEB_QTO_RULES: QtoRuleSet = {
  schemaVersion: 'qto-rule-set/v1',
  ruleSetId: 'web-synthetic-qto-v1',
  version: '1.0.0',
  reviewStatus: 'reviewed',
  conventionName: 'synthetic-boq-0.3m2-threshold',
  source: {
    document: 'Synthetic Web QTO Verification Rules (non-normative)',
    edition: '2026-demo',
    clauses: ['SYN-WALL', 'SYN-SLAB', 'SYN-STRUCT', 'SYN-SPACE', 'SYN-MEP'],
  },
  rules: [
    {
      ruleId: 'arch-wall-vol',
      boqCode: '010401001',
      boqName: '建筑墙体净体积',
      exclusiveGroup: 'body-volume',
      targetTables: ['wall'],
      quantityKind: 'volume',
      outputUnit: 'm3',
      formulaId: 'wall.net-volume',
      deductionPolicy: {
        deductTables: ['door', 'window', 'opening'],
        minSingleOpeningAreaM2: 0.3,
        overlapStrategy: 'merge-union',
      },
    },
    {
      ruleId: 'struct-wall-vol',
      boqCode: '010504001',
      boqName: '结构剪力墙净体积',
      exclusiveGroup: 'body-volume',
      targetTables: ['structure_wall'],
      quantityKind: 'volume',
      outputUnit: 'm3',
      formulaId: 'wall.net-volume',
      deductionPolicy: {
        deductTables: ['door', 'window', 'opening'],
        minSingleOpeningAreaM2: 0.3,
        overlapStrategy: 'merge-union',
      },
    },
    {
      ruleId: 'slab-vol',
      boqCode: '010505001',
      boqName: '楼板净体积',
      exclusiveGroup: 'body-volume',
      targetTables: ['slab', 'structure_slab'],
      quantityKind: 'volume',
      outputUnit: 'm3',
      formulaId: 'slab.net-volume',
      deductionPolicy: {
        deductTables: ['opening'],
        minSingleOpeningAreaM2: 0.3,
        overlapStrategy: 'merge-union',
        includeShafts: true,
      },
    },
    {
      ruleId: 'col-vol',
      boqCode: '010502001',
      boqName: '结构柱体积',
      exclusiveGroup: 'body-volume',
      targetTables: ['structure_column'],
      quantityKind: 'volume',
      outputUnit: 'm3',
      formulaId: 'column.gross-volume',
    },
    {
      ruleId: 'beam-vol',
      boqCode: '010503001',
      boqName: '结构梁净长体积',
      exclusiveGroup: 'body-volume',
      targetTables: ['beam'],
      quantityKind: 'volume',
      outputUnit: 'm3',
      formulaId: 'beam.cut-volume',
    },
    {
      ruleId: 'space-floor',
      boqCode: '011101001',
      boqName: '房间地面净面积',
      exclusiveGroup: 'floor-finish',
      targetTables: ['space'],
      quantityKind: 'area',
      outputUnit: 'm2',
      formulaId: 'space.floor-area',
    },
    {
      ruleId: 'door-count',
      boqCode: '010801001',
      boqName: '门数量统计',
      exclusiveGroup: 'opening-count',
      targetTables: ['door'],
      quantityKind: 'count',
      outputUnit: 'count',
      formulaId: 'opening.count',
    },
    {
      ruleId: 'window-count',
      boqCode: '010802001',
      boqName: '窗数量统计',
      exclusiveGroup: 'opening-count',
      targetTables: ['window'],
      quantityKind: 'count',
      outputUnit: 'count',
      formulaId: 'opening.count',
    },
    {
      ruleId: 'mep-pipe-len',
      boqCode: '031001001',
      boqName: '机电管道延长米',
      exclusiveGroup: 'mep-run',
      targetTables: ['pipe', 'conduit', 'cable_tray'],
      quantityKind: 'length',
      outputUnit: 'm',
      formulaId: 'mep.run-length',
    },
    {
      ruleId: 'mep-duct-area',
      boqCode: '030702001',
      boqName: '风管展开面积',
      exclusiveGroup: 'mep-surface',
      targetTables: ['duct'],
      quantityKind: 'area',
      outputUnit: 'm2',
      formulaId: 'mep.duct-surface-area',
    },
    {
      ruleId: 'mep-accessory-count',
      boqCode: 'MEP-ACCESSORY',
      boqName: '机电管件与附件',
      exclusiveGroup: 'mep-unit',
      targetTables: ['mep_node'],
      quantityKind: 'count',
      outputUnit: 'count',
      formulaId: 'mep.unit-count',
    },
    {
      ruleId: 'mep-equip-count',
      boqCode: '030701001',
      boqName: '机电设备/末端计数',
      exclusiveGroup: 'mep-unit',
      targetTables: ['equipment', 'terminal'],
      quantityKind: 'count',
      outputUnit: 'count',
      formulaId: 'mep.unit-count',
    },
  ],
};

export interface BrowserQtoReplayBundle {
  schemaVersion: 'qto-replay/v1';
  toolVersion: string;
  snapshot: QtoModelSnapshot;
  ruleSet: QtoRuleSet;
  options: RunQtoOptions;
  report: QtoReport;
  digests: {
    snapshotDigest: string;
    ruleSetDigest: string;
    reportDigest: string;
    bundleDigest: string;
  };
}

export async function createBrowserQtoReplayBundle(
  snapshot: QtoModelSnapshot,
  rawRuleSet: QtoRuleSet,
  options: RunQtoOptions = {},
): Promise<BrowserQtoReplayBundle> {
  const ruleSet = validateQtoRuleSet(rawRuleSet);
  const normalizedOptions: RunQtoOptions = { allowPartial: Boolean(options.allowPartial) };
  const report = runQto(snapshot, ruleSet, normalizedOptions);
  const [snapshotDigest, ruleSetDigest, reportDigest] = await Promise.all([
    fingerprint(snapshot),
    fingerprint(ruleSet),
    fingerprint(report),
  ]);
  const bundleDigest = await fingerprint({
    schemaVersion: 'qto-replay/v1',
    toolVersion: QTO_TOOL_VERSION,
    snapshotDigest,
    ruleSetDigest,
    reportDigest,
    options: normalizedOptions,
  });
  return {
    schemaVersion: 'qto-replay/v1',
    toolVersion: QTO_TOOL_VERSION,
    snapshot,
    ruleSet,
    options: normalizedOptions,
    report,
    digests: { snapshotDigest, ruleSetDigest, reportDigest, bundleDigest },
  };
}

export async function verifyBrowserQtoReplayBundle(bundle: BrowserQtoReplayBundle): Promise<{
  status: 'verified' | 'mismatch' | 'tampered';
  matched: boolean;
  mismatches: string[];
  diff?: QtoDiffReport;
}> {
  if (!bundle || bundle.schemaVersion !== 'qto-replay/v1') {
    return { status: 'tampered', matched: false, mismatches: ['Invalid replay bundle schemaVersion'] };
  }
  const [snapshotDigest, ruleSetDigest, reportDigest] = await Promise.all([
    fingerprint(bundle.snapshot),
    fingerprint(bundle.ruleSet),
    fingerprint(bundle.report),
  ]);
  const bundleDigest = await fingerprint({
    schemaVersion: bundle.schemaVersion,
    toolVersion: bundle.toolVersion,
    snapshotDigest,
    ruleSetDigest,
    reportDigest,
    options: bundle.options ?? {},
  });
  const mismatches: string[] = [];
  if (snapshotDigest !== bundle.digests?.snapshotDigest) mismatches.push('快照摘要不匹配');
  if (ruleSetDigest !== bundle.digests?.ruleSetDigest) mismatches.push('规则包摘要不匹配');
  if (reportDigest !== bundle.digests?.reportDigest) mismatches.push('报告摘要不匹配');
  if (bundleDigest !== bundle.digests?.bundleDigest) mismatches.push('复算包总摘要不匹配');
  if (mismatches.length) return { status: 'tampered', matched: false, mismatches };

  const replayed = runQto(bundle.snapshot, bundle.ruleSet, bundle.options ?? {});
  const diff = diffQtoReports(bundle.report, replayed);
  if (replayed.status !== bundle.report.status) mismatches.push('复算状态不一致');
  if (diff.summary.boqAdded || diff.summary.boqRemoved || diff.summary.boqChanged) {
    mismatches.push('复算 BOQ 汇总存在偏移');
  }
  return { status: mismatches.length ? 'mismatch' : 'verified', matched: mismatches.length === 0, mismatches, diff };
}

export function formatWebQtoCsv(report: QtoReport): string {
  const header = 'boq_code,boq_name,rule_id,unit,element_count,gross_total,deducted_total,net_total';
  const rows = report.boqSummary.map(item =>
    [
      item.boqCode,
      `"${item.boqName.replace(/"/g, '""')}"`,
      item.ruleId,
      item.unit,
      item.elementCount,
      item.grossTotal.toFixed(6),
      item.deductedTotal.toFixed(6),
      item.netTotal.toFixed(6),
    ].join(','),
  );
  return [header, ...rows].join('\n') + '\n';
}

export function formatWebQtoMarkdown(report: QtoReport): string {
  const lines = [
    `# 工程量清单报告 (${report.conventionName})`,
    '',
    `- 状态: \`${report.status}\``,
    `- 模型版本: \`${report.modelVersion}\` (\`${report.modelDigest.slice(0, 12)}\`)`,
    `- 规则版本: \`${report.ruleSetId}@${report.ruleSetVersion}\``,
    `- 守恒验证: \`${report.conservation.passed ? '通过' : '失败'}\``,
    '',
    '| 清单编码 | 名称 | 单位 | 构件数 | 毛量 | 扣减量 | 净量 |',
    '|---|---|---|---:|---:|---:|---:|',
    ...report.boqSummary.map(
      i =>
        `| ${i.boqCode} | ${i.boqName} | ${i.unit} | ${i.elementCount} | ${i.grossTotal.toFixed(4)} | ${i.deductedTotal.toFixed(4)} | ${i.netTotal.toFixed(4)} |`,
    ),
  ];
  return lines.join('\n') + '\n';
}
