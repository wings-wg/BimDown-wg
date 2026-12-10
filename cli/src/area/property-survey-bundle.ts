import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { cents, squareMetres } from '../engineering/decimal.js';
import { surveyAttachmentPath, SURVEY_ATTACHMENT_COUNT, type SurveyAttachmentInspection } from './property-survey-attachments.js';
import { propertySurveyPending, type propertySurveyScope } from './property-survey-draft.js';
import type { PropertySurveyReplay } from './property-survey-replay.js';

export const SURVEY_REPORT = 'property-survey-draft.html';
export const SURVEY_INDEX = 'property-survey-index.json';
export const SURVEY_CALCULATION = 'property-survey-calculation.json';
export const SURVEY_BUNDLE_LIMIT = 55 * 1024 * 1024;
export const PARCEL_BUNDLE_LIMIT = 150 * 1024 * 1024;
export const PARCEL_BUILDING_LIMIT = 50;
const indexLimit = 64 * 1024;
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 256;
const validArea = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9;
type AreaResult = Parameters<typeof propertySurveyPending>[0];
type Scope = ReturnType<typeof propertySurveyScope>;
type Manifest = {
  kind: 'bimdown.property-survey'; version: 1;
  parcelId?: string; buildingId?: string; modelRevision?: string;
  status: AreaResult['status']; grossM2?: number;
  parcelTransferIncluded?: true;
  pending: string[];
  attachments: string[];
};

export function packagePropertySurvey(result: AreaResult, scope: Scope, html: string,
  attachments: SurveyAttachmentInspection & { files: ReadonlyMap<string, ArrayBuffer | Uint8Array> },
  includeCalculation: boolean | PropertySurveyReplay = false) {
  const index: Manifest = {
    kind: 'bimdown.property-survey', version: 1, ...scope, status: result.status,
    ...(result.status === 'success' && { grossM2: result.reconciliation.adoptedGross }),
    ...(result.status === 'success' && result.parcelTransfer && { parcelTransferIncluded: true as const }),
    pending: [...new Set(propertySurveyPending(result, attachments).map(([field]) => field.slice(0, 256)))],
    attachments: [...attachments.files.keys()],
  };
  const files = Object.fromEntries([...attachments.files].map(([path, data]) => [
    path, data instanceof Uint8Array ? data : new Uint8Array(data),
  ]));
  const calculation = typeof includeCalculation === 'object' ? { ...result, replay: includeCalculation } : result;
  const archive = zipSync({ ...files, [SURVEY_REPORT]: strToU8(html), [SURVEY_INDEX]: strToU8(JSON.stringify(index, null, 2)),
    ...(includeCalculation && { [SURVEY_CALCULATION]: strToU8(JSON.stringify(calculation)) }),
  }, { level: 0 });
  if (archive.byteLength > SURVEY_BUNDLE_LIMIT) throw new Error('单幢包不能超过 55 MiB。');
  return archive;
}

export function readBuildingSurvey(archive: Uint8Array, includeCalculation = false) {
  if (archive.byteLength > SURVEY_BUNDLE_LIMIT) throw new Error('单幢包不能超过 55 MiB。');
  const entries = new Map<string, number>();
  let total = 0;
  const files = unzipSync(archive, { filter: entry => {
    if (entry.name === 'survey_attachments/' && entry.originalSize === 0) return false;
    if (entries.has(entry.name) || entries.size >= SURVEY_ATTACHMENT_COUNT + 3 ||
      (![SURVEY_REPORT, SURVEY_INDEX, SURVEY_CALCULATION].includes(entry.name) && !surveyAttachmentPath.test(entry.name)))
      throw new Error('单幢包包含重复路径或未知条目。');
    if (entry.originalSize < 1 || (total += entry.originalSize) > SURVEY_BUNDLE_LIMIT ||
      (entry.name === SURVEY_INDEX && entry.originalSize > indexLimit))
      throw new Error('单幢包的条目大小超出限制。');
    entries.set(entry.name, entry.originalSize);
    return entry.name === SURVEY_INDEX || (includeCalculation && entry.name === SURVEY_CALCULATION);
  } });
  const index = files[SURVEY_INDEX];
  if (!index || !entries.has(SURVEY_REPORT)) throw new Error('缺单幢报告清单或正文，请重新导出单幢报告 ZIP。');
  if (index.byteLength > indexLimit) throw new Error('单幢报告清单过大。');
  const data: Manifest | null = JSON.parse(strFromU8(index));
  if (data?.kind !== 'bimdown.property-survey' || data.version !== 1 ||
    !hasText(data.parcelId) || !hasText(data.buildingId) || !hasText(data.modelRevision) ||
    !['success', 'input-incomplete', 'ready-for-review'].includes(data.status) ||
    (data.status === 'success' ? !validArea(data.grossM2) : data.grossM2 !== undefined) ||
    (data.parcelTransferIncluded !== undefined && (data.parcelTransferIncluded !== true || data.status !== 'success')) ||
    !Array.isArray(data.pending) || data.pending.length > 20 || !data.pending.every(hasText) ||
    !Array.isArray(data.attachments) || data.attachments.length > SURVEY_ATTACHMENT_COUNT ||
    new Set(data.attachments).size !== data.attachments.length ||
    data.attachments.length !== entries.size - (entries.has(SURVEY_CALCULATION) ? 3 : 2) ||
    !data.attachments.every(path => typeof path === 'string' && surveyAttachmentPath.test(path) && entries.has(path)))
    throw new Error('单幢包缺少有效的宗地、物理幢、模型版本或报告清单。');
  const calculation = files[SURVEY_CALCULATION];
  if (includeCalculation && !calculation) throw new Error('版本包中缺少冻结的测算记录。');
  return { manifest: data, calculation: calculation ? strFromU8(calculation) : undefined };
}

export type ParcelSurveyRoster = {
  version: 1; parcelId: string; source: string; buildingIds: string[];
  published?: { grossM2?: number; source: string };
};
type BuildingInput = { name: string; archive: Uint8Array };
type BuildingStatus = 'ready' | 'review' | 'pending' | 'missing' | 'duplicate';
type ParcelBuildingRow = {
  buildingId: string; status: BuildingStatus; inputFiles: string[];
  modelRevision?: string; grossM2?: number; attachments?: number; pending?: string[];
  path?: string; parcelTransferIncluded?: true;
};
export const parcelSurveyStatusLabels: Record<BuildingStatus, string> = {
  ready: '已复算', review: '已复算 · 待复核', pending: '待复算', missing: '缺单幢包', duplicate: '重复单幢包',
};

export function assembleParcelSurveys(roster: ParcelSurveyRoster, inputs: BuildingInput[]) {
  if (roster?.version !== 1 || !hasText(roster.parcelId) || !hasText(roster.source) ||
    !Array.isArray(roster.buildingIds) || !roster.buildingIds.length || roster.buildingIds.length > PARCEL_BUILDING_LIMIT ||
    !roster.buildingIds.every(hasText) || new Set(roster.buildingIds).size !== roster.buildingIds.length ||
    (roster.published?.grossM2 !== undefined && (!validArea(roster.published.grossM2) || !hasText(roster.published.source))))
    throw new Error('请提供有效的宗地、幢清单及来源，幢号唯一，最多 50 幢。');
  if (inputs.length > PARCEL_BUILDING_LIMIT || inputs.reduce((sum, file) => sum + file.archive.byteLength, 0) > PARCEL_BUNDLE_LIMIT)
    throw new Error('每次汇编最多 50 个单幢包，合计 150 MiB。');

  const accepted = new Map<string, (BuildingInput & { index: Manifest })[]>();
  const expected = new Set(roster.buildingIds);
  const rejected: { name: string; diagnostic: string }[] = [];
  for (const file of inputs) {
    try {
      const { manifest: index } = readBuildingSurvey(file.archive);
      if (index.parcelId !== roster.parcelId || !index.buildingId || !expected.has(index.buildingId))
        throw new Error('宗地或物理幢不在清单范围内。');
      const sameBuilding = accepted.get(index.buildingId) ?? [];
      sameBuilding.push({ ...file, index });
      accepted.set(index.buildingId, sameBuilding);
    } catch (issue) {
      rejected.push({ name: file.name, diagnostic: issue instanceof Error ? issue.message : '单幢包无法读取。' });
    }
  }

  const files = new Map<string, Uint8Array>();
  const buildings = roster.buildingIds.map<ParcelBuildingRow>((buildingId, i) => {
    const matches = accepted.get(buildingId) ?? [];
    if (matches.length !== 1) {
      return { buildingId, status: (matches.length ? 'duplicate' : 'missing') as BuildingStatus,
        inputFiles: matches.map(file => file.name) };
    }
    const [file] = matches;
    const path = `buildings/${String(i + 1).padStart(2, '0')}-property-survey.zip`;
    files.set(path, file.archive);
    const { index } = file;
    const status: BuildingStatus = index.status !== 'success' ? 'pending' : index.pending.length ? 'review' : 'ready';
    return { buildingId, status, inputFiles: [file.name], modelRevision: index.modelRevision, grossM2: index.grossM2,
      ...(index.parcelTransferIncluded && { parcelTransferIncluded: true as const }),
      attachments: index.attachments.length, pending: index.pending, path };
  });
  const listed = buildings.flatMap(row => row.grossM2 === undefined ? [] : [row.grossM2]);
  const subtotal = listed.length ? cents(listed) : undefined;
  const complete = listed.length === buildings.length;
  const published = roster.published?.grossM2;
  const differenceM2 = complete && published !== undefined && subtotal !== undefined ? squareMetres(subtotal - cents([published])) : undefined;
  const status = !complete || rejected.length ? 'incomplete' as const
    : differenceM2 || buildings.some(row => row.status === 'review') ? 'review' as const : 'ready' as const;
  const summary = {
    kind: 'bimdown.parcel-survey' as const, version: 1, status, parcelId: roster.parcelId, source: roster.source, buildings, rejected,
    total: { calculatedBuildings: listed.length, expectedBuildings: buildings.length,
      listedGrossM2: subtotal === undefined ? undefined : squareMetres(subtotal),
      publishedGrossM2: published, publishedSource: roster.published?.source, differenceM2 },
  };
  return { summary, files };
}

type Assembly = ReturnType<typeof assembleParcelSurveys>;
const esc = (value: string | number | undefined) => String(value ?? '待补').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export function packageParcelSurveys({ summary, files }: Assembly) {
  const { total } = summary;
  const rows = summary.buildings.map(row => `<tr><td>${esc(row.buildingId)}</td><td>${parcelSurveyStatusLabels[row.status]}</td>
<td>${esc(row.modelRevision)}</td><td>${esc(row.grossM2?.toFixed(2))}</td><td>${esc(row.attachments)}</td>
<td>${esc(row.pending?.join('、') ?? row.inputFiles.join('、'))}</td>
<td>${row.path ? `<a href="./${esc(row.path)}" download>单幢报告及附件</a>` : '待补'}</td></tr>`).join('');
  const rejected = summary.rejected.map(row => `<li>${esc(row.name)} · ${esc(row.diagnostic)}</li>`).join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>宗地调查成果汇编草稿</title>
<style>@page{size:A4 landscape;margin:15mm}body{font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;max-width:1100px;margin:28px auto}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #a7b0ba;padding:5px;text-align:left;overflow-wrap:anywhere}
thead{display:table-header-group}tr{break-inside:avoid}@media print{body{margin:0}}</style></head>
<body><h1>宗地调查成果汇编草稿</h1><p>宗地 ${esc(summary.parcelId)} · 幢清单来源 ${esc(summary.source)}</p>
<p>已复算 ${total.calculatedBuildings} / ${total.expectedBuildings} 幢 · 已复算总建筑面积小计 ${esc(total.listedGrossM2?.toFixed(2))} m²</p>
${total.publishedGrossM2 !== undefined ? `<p>公布总建筑面积 ${esc(total.publishedGrossM2.toFixed(2))} m² · 来源 ${esc(total.publishedSource)} · 差额 ${esc(total.differenceM2?.toFixed(2))} m²</p>` : ''}
<table><thead><tr><th>物理幢</th><th>状态</th><th>模型版本</th><th>总建筑面积（m²）</th><th>附件数</th><th>待补及复核</th><th>单幢成果</th></tr></thead>
<tbody>${rows}</tbody></table>${rejected ? `<h2>未纳入的文件</h2><ul>${rejected}</ul>` : ''}</body></html>`;
  return zipSync({ ...Object.fromEntries(files),
    'parcel-survey-index.html': strToU8(html), 'parcel-survey-summary.json': strToU8(JSON.stringify(summary, null, 2)),
  }, { level: 0 });
}
