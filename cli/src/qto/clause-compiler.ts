import { validateQtoRuleSet } from './rule-schema.js';
import type {
  QtoElementTable,
  QtoFormulaId,
  QtoItemRule,
  QtoOpeningTable,
  QtoOutputUnit,
  QtoQuantityKind,
  QtoRuleMatch,
  QtoRuleSet,
} from './types.js';

export interface QtoClauseCandidateResult {
  rawText: string;
  status: 'candidate' | 'clarification-required';
  candidate?: QtoItemRule;
  extractedSummary: string[];
  ambiguities: string[];
}

export interface CompileQtoClauseOptions {
  ruleId?: string;
  boqCode?: string;
  boqName?: string;
}

function parseAreaThresholdM2(text: string): number | undefined {
  const m = /(?:大于|超过|>|>=)\s*(\d+(?:\.\d+)?)\s*(?:m2|m²|㎡|平方米|平米)/i.exec(text);
  if (!m) return undefined;
  const val = Number(m[1]);
  return Number.isFinite(val) && val >= 0 ? val : undefined;
}

function parseDnRangeM(text: string): { minM?: number; maxM?: number } {
  const range = /DN\s*(\d+)\s*[-~至到]\s*DN?\s*(\d+)/i.exec(text);
  if (range) {
    return { minM: Number(range[1]) / 1000, maxM: Number(range[2]) / 1000 };
  }
  const le = /(?:<=|≤|不超过|以下)\s*DN\s*(\d+)|DN\s*(\d+)\s*(?:以下|及以下)/i.exec(text);
  if (le) {
    const dn = Number(le[1] ?? le[2]);
    return { maxM: dn / 1000 };
  }
  const ge = /(?:>=|≥|以上|大于)\s*DN\s*(\d+)|DN\s*(\d+)\s*(?:以上|及以上)/i.exec(text);
  if (ge) {
    const dn = Number(ge[1] ?? ge[2]);
    return { minM: dn / 1000 };
  }
  return {};
}

/**
 * Deterministic C1 candidate compiler: translates a Chinese/English QTO clause
 * into a structured candidate QtoItemRule with explicit ambiguities for human review.
 * Never auto-approves or invents normative authority.
 */
export function compileQtoClauseCandidate(
  rawText: string,
  opts: CompileQtoClauseOptions = {},
): QtoClauseCandidateResult {
  const text = rawText.trim();
  if (!text) {
    return {
      rawText,
      status: 'clarification-required',
      extractedSummary: [],
      ambiguities: ['条款原文为空，请输入具体的工程量计算或扣减口径描述。'],
    };
  }

  const extractedSummary: string[] = [];
  const ambiguities: string[] = [];

  let targetTables: (QtoElementTable | QtoOpeningTable)[] = [];
  let formulaId: QtoFormulaId | undefined;
  let quantityKind: QtoQuantityKind | undefined;
  let outputUnit: QtoOutputUnit | undefined;
  let exclusiveGroup = 'body-volume';
  let defaultName = '自定义清单项';
  let defaultCode = '019900001';

  const match: QtoRuleMatch = {};
  let requiresMaterialGrade = false;

  // 1. Identify target object & formula
  if (/踢脚线/.test(text)) {
    targetTables = ['space'];
    formulaId = 'space.skirting-length';
    quantityKind = 'length';
    outputUnit = 'm';
    exclusiveGroup = 'skirting';
    defaultName = '房间踢脚线';
    defaultCode = '011105001';
    extractedSummary.push('对象：space（踢脚线长度，m）');
  } else if (/天棚|吊顶/.test(text)) {
    targetTables = ['space'];
    formulaId = 'space.ceiling-area';
    quantityKind = 'area';
    outputUnit = 'm2';
    exclusiveGroup = 'ceiling-finish';
    defaultName = '房间天棚面层';
    defaultCode = '011301001';
    extractedSummary.push('对象：space（天棚面积，m2）');
  } else if (/内墙抹灰|内墙面|墙面涂料|墙面装饰/.test(text)) {
    targetTables = ['space'];
    formulaId = 'space.wall-finish-area';
    quantityKind = 'area';
    outputUnit = 'm2';
    exclusiveGroup = 'wall-finish';
    defaultName = '房间内墙面装饰';
    defaultCode = '011201001';
    extractedSummary.push('对象：space（内墙面净面积，m2）');
  } else if (/地面|楼地面|地砖|地板/.test(text)) {
    targetTables = ['space'];
    formulaId = 'space.floor-area';
    quantityKind = 'area';
    outputUnit = 'm2';
    exclusiveGroup = 'floor-finish';
    defaultName = '房间地面面层';
    defaultCode = '011101001';
    extractedSummary.push('对象：space（地面净面积，m2）');
  } else if (/保温|绝热/.test(text) && /风管|管道|水管/.test(text)) {
    targetTables = /风管/.test(text) ? ['duct'] : ['pipe'];
    formulaId = 'mep.insulation-volume';
    quantityKind = 'volume';
    outputUnit = 'm3';
    exclusiveGroup = 'mep-insulation';
    defaultName = /风管/.test(text) ? '风管绝热保温' : '管道绝热保温';
    defaultCode = '031208001';
    extractedSummary.push(`对象：${targetTables[0]}（绝热保温体积，m3）`);
  } else if (/风管/.test(text)) {
    targetTables = ['duct'];
    formulaId = 'mep.duct-surface-area';
    quantityKind = 'area';
    outputUnit = 'm2';
    exclusiveGroup = 'mep-surface';
    defaultName = '金属风管展开面积';
    defaultCode = '030702001';
    extractedSummary.push('对象：duct（风管展开面积，m2）');
  } else if (/管道|水管|给水管|排水管|消防管|桥架|线管/.test(text)) {
    targetTables = /桥架/.test(text) ? ['cable_tray'] : /线管/.test(text) ? ['conduit'] : ['pipe'];
    formulaId = 'mep.run-length';
    quantityKind = 'length';
    outputUnit = 'm';
    exclusiveGroup = 'mep-run';
    defaultName = '机电管线延长米';
    defaultCode = '031001001';
    extractedSummary.push(`对象：${targetTables[0]}（延长米，m）`);
  } else if (/剪力墙|结构墙|混凝土墙/.test(text)) {
    targetTables = ['structure_wall'];
    const isArea = /面积|m2|m²|㎡/.test(text) && !/体积|m3|m³/.test(text);
    formulaId = isArea ? 'wall.net-area' : 'wall.net-volume';
    quantityKind = isArea ? 'area' : 'volume';
    outputUnit = isArea ? 'm2' : 'm3';
    exclusiveGroup = isArea ? 'wall-area' : 'body-volume';
    defaultName = '现浇混凝土墙';
    defaultCode = '010504001';
    extractedSummary.push(`对象：structure_wall（${formulaId}，${outputUnit}）`);
  } else if (/砌体墙|砖墙|隔墙|建筑墙|墙体/.test(text)) {
    targetTables = ['wall'];
    const isArea = /面积|m2|m²|㎡/.test(text) && !/体积|m3|m³/.test(text);
    formulaId = isArea ? 'wall.net-area' : 'wall.net-volume';
    quantityKind = isArea ? 'area' : 'volume';
    outputUnit = isArea ? 'm2' : 'm3';
    exclusiveGroup = isArea ? 'wall-area' : 'body-volume';
    defaultName = '砌体墙体';
    defaultCode = '010401001';
    extractedSummary.push(`对象：wall（${formulaId}，${outputUnit}）`);
  } else if (/楼板|现浇板|结构板/.test(text)) {
    targetTables = ['structure_slab'];
    const isArea = /面积|m2|m²|㎡/.test(text) && !/体积|m3|m³/.test(text);
    formulaId = isArea ? 'slab.net-area' : 'slab.net-volume';
    quantityKind = isArea ? 'area' : 'volume';
    outputUnit = isArea ? 'm2' : 'm3';
    exclusiveGroup = isArea ? 'slab-area' : 'body-volume';
    defaultName = '现浇混凝土楼板';
    defaultCode = '010505001';
    extractedSummary.push(`对象：structure_slab（${formulaId}，${outputUnit}）`);
  } else if (/结构柱|混凝土柱|柱/.test(text)) {
    targetTables = ['structure_column'];
    formulaId = /重量|吨|kg/i.test(text) ? 'member.steel-weight' : 'column.gross-volume';
    quantityKind = formulaId === 'member.steel-weight' ? 'weight' : 'volume';
    outputUnit = formulaId === 'member.steel-weight' ? (/吨|t/i.test(text) ? 't' : 'kg') : 'm3';
    defaultName = '结构柱';
    defaultCode = '010502001';
    extractedSummary.push(`对象：structure_column（${formulaId}，${outputUnit}）`);
  } else if (/结构梁|混凝土梁|梁/.test(text)) {
    targetTables = ['beam'];
    formulaId = /重量|吨|kg/i.test(text) ? 'member.steel-weight' : 'beam.cut-volume';
    quantityKind = formulaId === 'member.steel-weight' ? 'weight' : 'volume';
    outputUnit = formulaId === 'member.steel-weight' ? (/吨|t/i.test(text) ? 't' : 'kg') : 'm3';
    defaultName = '结构梁';
    defaultCode = '010503001';
    extractedSummary.push(`对象：beam（${formulaId}，${outputUnit}）`);
  } else if (/门/.test(text) && !/洞口/.test(text)) {
    targetTables = ['door'];
    const isArea = /面积|m2|m²|㎡/.test(text);
    formulaId = isArea ? 'opening.area' : 'opening.count';
    quantityKind = isArea ? 'area' : 'count';
    outputUnit = isArea ? 'm2' : 'count';
    exclusiveGroup = isArea ? 'opening-area' : 'opening-count';
    defaultName = '门统计';
    defaultCode = '010801001';
    extractedSummary.push(`对象：door（${formulaId}，${outputUnit}）`);
  } else if (/窗/.test(text) && !/洞口/.test(text)) {
    targetTables = ['window'];
    const isArea = /面积|m2|m²|㎡/.test(text);
    formulaId = isArea ? 'opening.area' : 'opening.count';
    quantityKind = isArea ? 'area' : 'count';
    outputUnit = isArea ? 'm2' : 'count';
    exclusiveGroup = isArea ? 'opening-area' : 'opening-count';
    defaultName = '窗统计';
    defaultCode = '010802001';
    extractedSummary.push(`对象：window（${formulaId}，${outputUnit}）`);
  } else {
    ambiguities.push('未能从原文识别明确的目标构件表（支持：墙/剪力墙/楼板/柱/梁/房间地面/踢脚线/天棚/内墙面/门/窗/风管/管道）。');
    return { rawText, status: 'clarification-required', extractedSummary, ambiguities };
  }

  // 2. Material & strength grade filters
  if (/混凝土|砼/.test(text)) {
    match.materialIn = ['concrete'];
    extractedSummary.push('材质过滤：concrete');
  } else if (/砌块|砖|砌体/.test(text)) {
    match.materialIn = ['brick'];
    extractedSummary.push('材质过滤：brick');
  } else if (/镀锌钢/.test(text)) {
    match.materialIn = ['galvanized_steel'];
    extractedSummary.push('材质过滤：galvanized_steel');
  }

  const gradeMatches = text.match(/\b(C\d{2}|Q\d{3})\b/g);
  if (gradeMatches?.length) {
    match.materialGradeIn = [...new Set(gradeMatches)];
    requiresMaterialGrade = true;
    extractedSummary.push(`强度等级：${match.materialGradeIn.join(', ')}`);
  }

  // 3. DN pipe range
  if (targetTables.includes('pipe')) {
    const dn = parseDnRangeM(text);
    if (dn.minM !== undefined) {
      match.sizeXMinM = dn.minM;
      extractedSummary.push(`管径下限：${dn.minM * 1000}mm`);
    }
    if (dn.maxM !== undefined) {
      match.sizeXMaxM = dn.maxM;
      extractedSummary.push(`管径上限：${dn.maxM * 1000}mm`);
    }
  }

  // 4. Deduction policy for walls & slabs
  let deductionPolicy: QtoItemRule['deductionPolicy'];
  if (formulaId.startsWith('wall.') || formulaId.startsWith('slab.')) {
    const threshold = parseAreaThresholdM2(text);
    const mentionsDeduct = /扣|扣除|扣减/.test(text);
    if (threshold !== undefined) {
      deductionPolicy = {
        deductTables: formulaId.startsWith('wall.') ? ['door', 'window', 'opening'] : ['opening'],
        minSingleOpeningAreaM2: threshold,
        overlapStrategy: /重叠合并|并集/.test(text) ? 'merge-union' : 'reject',
        ...(formulaId.startsWith('slab.') ? { includeShafts: !/不扣竖井/.test(text) } : {}),
      };
      extractedSummary.push(`洞口扣减阈值：> ${threshold} m²（重叠策略：${deductionPolicy.overlapStrategy}）`);
    } else if (mentionsDeduct) {
      deductionPolicy = {
        deductTables: formulaId.startsWith('wall.') ? ['door', 'window', 'opening'] : ['opening'],
        minSingleOpeningAreaM2: 0,
        overlapStrategy: 'reject',
        ...(formulaId.startsWith('slab.') ? { includeShafts: true } : {}),
      };
      ambiguities.push('原文提及扣减洞口但未指定单孔面积阈值，候选规则暂设为 0 m²（全扣），请审核确认是否应为 0.3 m²。');
    } else {
      ambiguities.push('原文未明确是否扣减门窗/板洞，候选规则暂未配置扣减策略，请审核确认。');
    }
  }

  const ruleId =
    opts.ruleId?.trim() ||
    `compiled-${targetTables[0]}-${formulaId.replace(/[^a-z0-9]+/gi, '-')}`;

  const candidate: QtoItemRule = {
    ruleId,
    boqCode: opts.boqCode?.trim() || defaultCode,
    boqName: opts.boqName?.trim() || defaultName,
    exclusiveGroup,
    targetTables,
    ...(Object.keys(match).length ? { match } : {}),
    quantityKind: quantityKind!,
    outputUnit: outputUnit!,
    formulaId: formulaId!,
    ...(deductionPolicy ? { deductionPolicy } : {}),
    ...(requiresMaterialGrade ? { requiresMaterialGrade } : {}),
  };

  return {
    rawText,
    status: 'candidate',
    candidate,
    extractedSummary,
    ambiguities,
  };
}

export function mergeReviewedClauseIntoRuleSet(
  baseRuleSet: QtoRuleSet,
  reviewedRule: QtoItemRule,
  clauseCitation: string,
): QtoRuleSet {
  const existingIdx = baseRuleSet.rules.findIndex(r => r.ruleId === reviewedRule.ruleId);
  const nextRules =
    existingIdx >= 0
      ? baseRuleSet.rules.map((r, i) => (i === existingIdx ? reviewedRule : r))
      : [...baseRuleSet.rules, reviewedRule];
  const nextClauses = clauseCitation.trim()
    ? [...new Set([...baseRuleSet.source.clauses, clauseCitation.trim()])]
    : baseRuleSet.source.clauses;

  return validateQtoRuleSet({
    ...baseRuleSet,
    reviewStatus: 'reviewed',
    source: {
      ...baseRuleSet.source,
      clauses: nextClauses,
    },
    rules: nextRules,
  });
}
