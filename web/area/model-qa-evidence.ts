import { describeRoomBoundaries, type DataSource, type EditorState } from 'bimdown-editor';
import type { calculateProjectAreasFromText } from './core/project-input.js';
import { AREA_CONFIG_PATH, parseProjectAreaConfig } from './project-area-storage.js';
import { MAX_EVIDENCE_ITEMS, type ModelEvidence } from './model-qa-types.js';
import type { QueryScope } from './pal-intent.js';
import { parseToolRecipe, TOOL_PROFILES, toolId, type ToolEntry } from '../check/core/tool-recipes.js';
import { readScopedToolMeasurements, toolDataContract, TOOL_EVIDENCE_PATH } from '../check/tool-evidence.js';
import { readCheckLevels, readCheckRoomFloor } from '../check/check-room-model.js';
import { clearHeightRoomFingerprint, readClearHeightReviews, resolveClearHeightReview, type SavedClearHeightReview } from '../check/clear-height-review.js';
import { inspectRoomAreas, readRoomAreaFiles, type RoomArea } from './room-area-evidence.js';

type AreaReport = Pick<ReturnType<typeof calculateProjectAreasFromText>, 'units' | 'ruleSource'>;
type Level = NonNullable<EditorState['project']>['levels'][number];
type ObjectRow = { level: string; table: string; id: string; attrs: Record<string, string> };
const unitsInMetres = new Map(Object.entries({ m: 1, mm: 0.001, ft: 0.3048, in: 0.0254 }));
const objectFields = ['name', 'number', 'material', 'function', 'type_id', 'width', 'height', 'thickness',
  'host_id', 'position', 'base_level_id', 'top_level_id', 'base_offset', 'top_offset', 'operation', 'system_type'];
const ignoredTables = new Set(['grid', 'dimension', 'text_note', 'detail_line', 'mesh', 'model_group']);
const fixed = (value: number) => Number(value.toFixed(4));
const text = (value: string | undefined) => value?.slice(0, 160);

function containsToken(question: string, term: string | undefined) {
  if (!term?.trim()) return false;
  const literal = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${literal}(?![a-z0-9])`, 'iu').test(question);
}

function recordsAt(state: EditorState, level: string): ObjectRow[] {
  if (state.document?.levelId === level) {
    return [...state.document.elements.values()].filter(el => !ignoredTables.has(el.tableName))
      .map(el => ({ level, table: el.tableName, id: el.id, attrs: el.attrs }));
  }
  const layers = level === 'global' ? state.project?.globalLayers : state.project?.floors.get(level)?.layers;
  return (layers ?? []).filter(layer => !ignoredTables.has(layer.tableName))
    .flatMap(layer => [...layer.csvRows].map(([id, attrs]) => ({ level, table: layer.tableName, id, attrs })));
}

function levelMatches(question: string, level: Level) {
  return containsToken(question, level.id) || containsToken(question, level.name) ||
    !!level.number && (containsToken(question, `F${level.number}`) || containsToken(question, `${level.number}层`)) ||
    level.number === '1' && /首层|一层/.test(question);
}

function matchesObject(question: string, row: ObjectRow) {
  return containsToken(question, row.id) || containsToken(question, row.attrs.name) ||
    containsToken(question, row.attrs.number) && (
      row.table === 'space' && /^room\d+$/i.test(row.attrs.number) ||
      /构件|房间|门窗|门号|窗号|编号/.test(question)
    );
}

const keyOf = (row: ObjectRow) => `${row.level}/${row.table}/${row.id}`;

function selectedRows(state: EditorState, selected: ReadonlySet<string>) {
  const matches = new Map<string, ObjectRow>();
  const byLevel = new Map<string, ObjectRow[]>();
  for (const raw of selected) {
    const separator = raw.indexOf(':');
    const level = separator < 0 ? state.currentLevel : raw.slice(0, separator);
    const id = separator < 0 ? raw : raw.slice(separator + 1);
    const source = byLevel.get(level) ?? recordsAt(state, level);
    byLevel.set(level, source);
    const matching = source.filter(row => row.id === id);
    if (matching.length === 1) matches.set(keyOf(matching[0]), matching[0]);
    if (matches.size === 8) break;
  }
  return [...matches.values()];
}

export async function collectToolMeasurements(state: EditorState, selected: ReadonlySet<string>, ds: DataSource,
  tool: ToolEntry, scope: 'question' | 'selection', question: string, previousQuestion?: string): Promise<ModelEvidence[]> {
  const recipe = parseToolRecipe(tool.recipe);
  if (!recipe || tool.status !== 'active' || tool.id !== toolId(recipe)) throw new Error('量测工具未启用或版本无效。');
  const profile = TOOL_PROFILES[recipe.concept];
  const query = [question, previousQuestion].filter(Boolean).join(' ');
  const named = state.project?.levels.filter(level => levelMatches(query, level)) ?? [];
  const levels = named.length ? named.map(level => level.id) : [state.currentLevel];
  const candidates = scope === 'selection' ? selectedRows(state, selected)
    : levels.slice(0, 4).flatMap(level => recordsAt(state, level)).filter(row => matchesObject(query, row));
  const targets = candidates.filter(row => row.table === profile.table && row.level !== 'global');
  if ((scope === 'question' && named.length > 4) || targets.length > 8 || (scope === 'selection' && selected.size > 8))
    return [{ label: profile.title, source: tool.id, facts: { 诊断: '匹配范围过大，请缩小楼层范围或选中不超过八个构件。' } }];
  if (!targets.length)
    return [{ label: profile.title, source: tool.id, facts: { 诊断: '请指定该类型构件的楼层和 ID，或在平面图选中此类构件。' } }];
  const byKey = new Map(targets.map(row => [JSON.stringify([row.level, row.table, row.id]), row]));
  const outputs = await readScopedToolMeasurements(ds, tool,
    targets.map(row => ({ scope: row.level, table: row.table, id: row.id })));
  return outputs.map(({ object, result }): ModelEvidence => {
    const row = byKey.get(JSON.stringify([object.scope, object.table, object.id]))!;
    const common = { label: `${profile.title} · ${keyOf(row)}`,
      source: `${TOOL_EVIDENCE_PATH} · ${tool.id}`, target: { level: row.level, elementId: row.id } };
    if ('value' in result && result.value !== undefined) return { ...common, facts: {
      量测值m: result.value, 测量口径: profile.convention,
      确认来源: result.measurements.map(record => text(record.source)),
    } };
    const contract = toolDataContract(recipe);
    return { ...common, facts: { 诊断: result.reason, BIMDown导出文件: contract.files, 必要字段: contract.fields, 导出建议: contract.advice } };
  });
}

async function readJson(ds: DataSource, path: string) {
  try {
    const raw = await ds.fetchText(path);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Only local, scoped facts and deterministic measurements are collected for each question. */
export async function collectModelEvidence(
  state: EditorState, selected: ReadonlySet<string>, ds: DataSource, question: string,
  previousQuestion?: string, report?: AreaReport, areaDraft?: string, scope: QueryScope = 'question',
): Promise<ModelEvidence[]> {
  const project = state.project;
  if (!project) return [];
  const query = previousQuestion && /它|这个|这些|刚才|上述/.test(question) ? `${question} ${previousQuestion}` : question;
  const named = scope === 'question' ? project.levels.filter(level => levelMatches(query, level)) : [];
  const levels = scope === 'selection' ? [] :
    (named.length ? named : project.levels.filter(level => level.id === state.currentLevel)).slice(0, 4);
  const levelRows = levels.map(level => ({ level, rows: recordsAt(state, level.id) }));
  const rows = [...levelRows.flatMap(r => r.rows), ...(scope === 'question' ? recordsAt(state, 'global') : [])];
  const mentioned = rows.filter(row => matchesObject(query, row));
  const objects = (mentioned.length ? mentioned :
    named.length || scope === 'level' ? [] : selectedRows(state, selected)).slice(0, 8);
  const metadata = await readJson(ds, 'project_metadata.json');
  const scale = unitsInMetres.get(metadata?.units);
  const evidence: ModelEvidence[] = [{
    label: '楼层与数据范围', source: 'global/level.csv · project_metadata.json',
    facts: {
      ...(scope !== 'selection' && { 楼层总数: project.levels.length }),
      坐标单位: metadata?.units ?? '未声明',
      查询楼层: scope === 'selection' ? [...new Set(objects.map(row => row.level))] : levels.map(level => level.id),
      对象匹配方式: mentioned.length ? '按名称或编号' : objects.length ? '当前选中对象' : '未指定对象',
      ...(scope === 'selection' && !objects.length && { 对象诊断: '请先在模型中选中可查询的构件。' }),
      ...(metadata?.units === undefined && { BIMDown导出建议: '在 project_metadata.json 声明模型坐标单位，并与各楼层几何使用同一单位。' }),
      ...(named.length > levels.length && { 诊断: '查询最多展开四层，请缩小范围' }),
      ...(mentioned.length > objects.length && { 对象诊断: '匹配数超过八个，请补充编号缩小范围' }),
    },
  }];
  for (const { level, rows } of levelRows) {
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.table] = (counts[row.table] ?? 0) + 1;
    const next = project.levels.find(candidate => candidate.elevation > level.elevation);
    evidence.push({
      label: `${text(level.name) || level.id} 楼层`, source: `global/level.csv · ${level.id} 各构件表`,
      facts: {
        楼层: level.id, 模型构件计数: counts,
        ...(scale !== undefined && { 标高m: fixed(level.elevation * scale) }),
        ...(scale !== undefined && next && { 至上一层的层高m: fixed((next.elevation - level.elevation) * scale) }),
      },
    });
  }

  let config: ReturnType<typeof parseProjectAreaConfig> | undefined;
  try {
    const saved = areaDraft ?? await ds.fetchText(AREA_CONFIG_PATH);
    if (saved) config = parseProjectAreaConfig(saved);
  } catch { /* Other model facts remain useful when the area configuration is invalid. */ }
  const roomLevels = new Set(objects.filter(row => row.table === 'space').map(row => row.level));
  const areaByLevel = new Map<string, { rooms?: ReadonlyMap<string, RoomArea>; error?: string }>(await Promise.all([...roomLevels].map(async level => {
    try {
      const files = await readRoomAreaFiles(ds, level);
      const ids = objects.filter(row => row.table === 'space' && row.level === level).map(row => row.id);
      return [level, { rooms: new Map(inspectRoomAreas(state, level, files, ids).map(room => [room.elementId, room])) }] as const;
    } catch (reason) {
      return [level, { error: reason instanceof Error ? reason.message : '读取房间面积证据失败。' }] as const;
    }
  })));
  const boundaries = new Map(scale === undefined ? [] : [...roomLevels].map(level => [level, describeRoomBoundaries(state, level,
    objects.filter(row => row.table === 'space' && row.level === level).map(row => row.id))]));
  for (const row of objects) {
    const attributes = Object.fromEntries(objectFields.filter(field => row.attrs[field]?.trim())
      .map(field => [field, text(row.attrs[field])]));
    const target = row.level === 'global' ? undefined : { level: row.level, elementId: row.id };
    evidence.push({ label: `${text(row.attrs.name) || row.id} · ${keyOf(row)}`,
      source: `${row.level}/${row.table}.csv · 当前模型`, target,
      facts: { ...attributes, 楼层: row.level, 类型: row.table, 编号: row.id } });
    if (row.table !== 'space') continue;
    const candidates = config?.selections.filter(item => item.level === row.level &&
      item.table === 'space' && item.elementId === row.id) ?? [];
    const item = candidates.length === 1 ? candidates[0] : undefined;
    const node = config?.nodes.find(entry => entry.id === item?.owner);
    const group = node?.type === 'pool' ? config?.groups.find(entry => entry.pool === node.id) : undefined;
    const floorArea = areaByLevel.get(row.level);
    const area = floorArea?.rooms?.get(row.id);
    const areaFacts = area && area.status !== 'unavailable'
      ? { 墙中心线面积m2: fixed(area.areaM2), 墙中心线来源: area.status === 'saved' ? `${row.level}/space.geojson` : '当前墙线推导' }
      : { 测算轮廓: area?.status === 'unavailable' ? area.reason : floorArea?.error ?? '缺少有效的房间墙中心线轮廓',
        BIMDown导出建议: `核对 ${row.level} 的房间定位点、围合墙线和已有轮廓。` };
    evidence.push({
      label: `${text(row.attrs.name) || row.id} · 测算与轮廓`, target, roomEvidence: true,
      source: `${row.level}/space.geojson · 墙体图层 · project-config.json`,
      facts: {
        ...areaFacts,
        ...(area?.netM2 !== undefined && { 模型记载净面积m2: fixed(area.netM2) }),
        ...(area?.originalOutline && { 模型既有轮廓面积m2: fixed(area.originalOutline.areaM2),
          既有轮廓口径: area.originalOutline.basis ?? '未声明' }),
        平面墙线证据: boundaries.get(row.level)?.get(row.id),
        ...(item && { 配置归属: text(item.owner), 配置计入系数: item.factor }),
        ...(group && Array.isArray(group.recipients) && {
          配置分摊方式: group.method, 配置接收户: group.recipients.slice(0, 12).map(r => text(r?.id)),
        }),
      },
    });
  }

  const unitIds = scope === 'question' ? config?.nodes.filter(node => node.type === 'unit' && /户|套|分摊|unit/i.test(query) &&
    containsToken(query, node.id)).slice(0, 3) ?? [] : [];
  const unitResults = report?.units.filter(unit => unitIds.some(node => node.id === unit.id)) ?? [];
  for (const node of unitIds) {
    const outcome = unitResults.find(unit => unit.id === node.id);
    evidence.splice(1, 0, { label: `${text(node.id)} 户的面积`,
      source: outcome ? '面积测算与分摊 · 本次测算结果' : AREA_CONFIG_PATH,
      facts: {
        户号: text(node.id), 配置分项数: config?.selections.filter(item => item.owner === node.id).length,
        ...(outcome ? { 套内m2: fixed(outcome.internalArea), 分摊m2: fixed(outcome.sharedArea), 合计m2: fixed(outcome.totalArea),
          测算依据: text(report?.ruleSource) } : { 诊断: '尚无本次经审核的测算结果' }),
      },
    });
  }
  if (/净高|顶盖|封闭|围护|clear height|enclos/i.test(query)) {
    evidence.splice(1, 0, { label: '三维判断所需证据', source: '当前问答支持的模型计算',
      facts: { 诊断: '可读取楼层标高、二维轮廓及可核实的墙体高度；本次查询未测量完成面至上方障碍的净高，也未核实顶盖和全高围护。' } });
  }
  return evidence.slice(0, MAX_EVIDENCE_ITEMS);
}

export function isRoomClearHeightReviewQuestion(question: string) {
  return (/净高复核/.test(question) || /\bJT-02\b/i.test(question) && /复核|记录|证据/.test(question)) &&
    /查询|查看|查阅|已保存|记录|证据|依据/.test(question);
}

/** Read the saved review contract locally for an explicitly scoped room. */
export async function collectRoomClearHeightReviewEvidence(state: EditorState, selected: ReadonlySet<string>, ds: DataSource,
  question: string, previousQuestion?: string): Promise<ModelEvidence[]> {
  const labels = { applies: '适用', excluded: '不适用', sloped: '坡屋顶 · 另行核查' } as const;
  const diagnostic = (reason: string): ModelEvidence[] => [{ label: '房间净高复核', source: TOOL_EVIDENCE_PATH, facts: { 诊断: reason } }];
  const query = [question, previousQuestion].filter(Boolean).join(' ');
  const useSelection = /所选|选中/.test(question);
  const named = state.project?.levels.filter(level => levelMatches(query, level)) ?? [];
  if ((!useSelection && named.length > 4) || (useSelection && selected.size > 8))
    return diagnostic('请将查询缩小到四层以内或选中不超过八间房。');
  const candidates = useSelection ? selectedRows(state, selected) :
    (named.length ? named.map(level => level.id) : [state.currentLevel]).flatMap(level => recordsAt(state, level))
      .filter(row => matchesObject(query, row));
  const targets = candidates.filter(row => row.table === 'space');
  if (targets.length > 8) return diagnostic('匹配到超过八间房，请缩小楼层或房间编号范围。');
  if (!targets.length) return diagnostic('请指定房间的楼层和编号，或选中房间后查询。');
  const card = (row: ObjectRow, facts: ModelEvidence['facts']): ModelEvidence => ({
    label: `${text(row.attrs.name) || row.id} · ${keyOf(row)} · 净高复核`, source: TOOL_EVIDENCE_PATH,
    target: { level: row.level, elementId: row.id }, roomEvidence: true, facts,
  });
  try {
    const levelData = await readCheckLevels(ds);
    const modelRevision: unknown = levelData.raw[0] && JSON.parse(levelData.raw[0])?.engineering_revision;
    if (typeof modelRevision !== 'string' || !modelRevision.trim())
      return targets.map(row => card(row, { 诊断: '项目缺少工程版本标识。' }));
    const index = await readClearHeightReviews(ds, modelRevision);
    const requestedRule = /\bJT-02\b/i.test(query) ? 'JT-02' : undefined;
    const requested = new Map<string, [string, SavedClearHeightReview][]>(targets.map(row => [keyOf(row), []]));
    for (const [key, review] of index.entries) {
      if (!requestedRule || review.ruleId === requestedRule)
        requested.get(`${review.object.scope}/space/${review.object.id}`)?.push([key, review]);
    }
    const floorData = new Map(levelData.levels.filter(level => targets.some(row => row.level === level.id))
      .map(level => [level.id, level]));
    const floors = new Map<string, ReturnType<typeof readCheckRoomFloor>>();
    return await Promise.all(targets.map(async row => {
      const matches = requested.get(keyOf(row)) ?? [];
      if (!matches.length) return card(row, { 诊断: '当前项目未保存该房间的净高复核。' });
      const level = floorData.get(row.level);
      if (!level) return card(row, { 诊断: '当前楼层表无法定位该房间的楼层。' });
      try {
        const compute = async () => {
          if (!floors.has(row.level)) floors.set(row.level, readCheckRoomFloor(ds, level));
          const floor = await floors.get(row.level);
          const room = floor?.byId.get(row.id);
          return room && clearHeightRoomFingerprint(level, levelData.unit, room);
        };
        let digest: ReturnType<typeof compute> | undefined;
        const records = await Promise.all(matches.slice(0, 4).map(async ([key, review]) => {
          const base = { 条款: review.ruleId, 条款版本: review.ruleVersion, 常规限值m: review.belowHeightMetres };
          const resolved = await resolveClearHeightReview(index, key, () => digest ??= compute());
          if (resolved.status !== 'verified') return { ...base, 诊断: resolved.reason ?? '复核记录缺失。' };
          const saved = resolved.review;
          const measured = saved.decision === 'applies' ? saved.measurement : undefined;
          return { ...base, 适用性: labels[saved.decision], 适用性依据: text(saved.applicabilitySource),
            ...(measured && { 最低完成面净高m: measured.minimumHeightM, 使用面积m2: measured.usableAreaM2,
              低净高面积m2: measured.lowAreaM2, 使用面积边界: text(measured.boundaryRef), 来源: text(measured.source) }) };
        }));
        return card(row, { 工程版本: modelRevision, 项目净高复核记录: records,
          ...(matches.length > records.length && { 诊断: `共匹配 ${matches.length} 条，显示前 ${records.length} 条。` }) });
      } catch (error) {
        return card(row, { 诊断: error instanceof Error ? error.message : '无法核对当前房间。' });
      }
    }));
  } catch (error) {
    return targets.map(row => card(row, { 诊断: error instanceof Error ? error.message : '无法读取净高复核记录。' }));
  }
}
