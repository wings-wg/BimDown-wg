import { toMetres } from './deduction-core.js';
import type {
  QtoElementRecord,
  QtoExclusionRule,
  QtoFormulaId,
  QtoItemRule,
  QtoLengthUnit,
  QtoOpeningRecord,
  QtoOutputUnit,
  QtoQuantityKind,
  QtoRuleMatch,
  QtoRuleSet,
} from './types.js';

const VALID_TABLES = new Set([
  'wall',
  'structure_wall',
  'slab',
  'structure_slab',
  'structure_column',
  'beam',
  'space',
  'pipe',
  'duct',
  'cable_tray',
  'conduit',
  'equipment',
  'terminal',
  'mep_node',
  'foundation',
  'column',
  'door',
  'window',
  'opening',
]);

const VALID_OPENING_TABLES = new Set(['door', 'window', 'opening']);

const FORMULA_OUTPUT_UNIT: Record<QtoFormulaId, readonly QtoOutputUnit[]> = {
  'model.net-volume': ['m3'],
  'wall.net-volume': ['m3'],
  'wall.net-area': ['m2'],
  'slab.net-volume': ['m3'],
  'slab.net-area': ['m2'],
  'column.gross-volume': ['m3'],
  'beam.cut-volume': ['m3'],
  'member.steel-weight': ['kg', 't'],
  'opening.count': ['count'],
  'opening.area': ['m2'],
  'space.floor-area': ['m2'],
  'space.ceiling-area': ['m2'],
  'space.skirting-length': ['m'],
  'space.wall-finish-area': ['m2'],
  'mep.run-length': ['m'],
  'mep.duct-surface-area': ['m2'],
  'mep.insulation-volume': ['m3'],
  'mep.unit-count': ['count'],
};

const FORMULA_QUANTITY_KIND: Record<QtoFormulaId, QtoQuantityKind> = {
  'model.net-volume': 'volume',
  'wall.net-volume': 'volume',
  'wall.net-area': 'area',
  'slab.net-volume': 'volume',
  'slab.net-area': 'area',
  'column.gross-volume': 'volume',
  'beam.cut-volume': 'volume',
  'member.steel-weight': 'weight',
  'opening.count': 'count',
  'opening.area': 'area',
  'space.floor-area': 'area',
  'space.ceiling-area': 'area',
  'space.skirting-length': 'length',
  'space.wall-finish-area': 'area',
  'mep.run-length': 'length',
  'mep.duct-surface-area': 'area',
  'mep.insulation-volume': 'volume',
  'mep.unit-count': 'count',
};

const hasText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

export function validateQtoRuleSet(input: unknown): QtoRuleSet {
  if (!input || typeof input !== 'object') {
    throw new Error('QTO rule set must be a JSON object');
  }
  const rs = input as Partial<QtoRuleSet>;
  if (rs.schemaVersion !== 'qto-rule-set/v1') {
    throw new Error(`Unsupported QTO rule set schemaVersion: ${String(rs.schemaVersion)}`);
  }
  if (!hasText(rs.ruleSetId) || !hasText(rs.version) || !hasText(rs.conventionName)) {
    throw new Error('QTO rule set requires non-empty ruleSetId, version, and conventionName');
  }
  if (rs.reviewStatus !== 'draft' && rs.reviewStatus !== 'reviewed') {
    throw new Error(`Invalid QTO rule set reviewStatus: ${String(rs.reviewStatus)}`);
  }
  if (
    !rs.source ||
    !hasText(rs.source.document) ||
    !hasText(rs.source.edition) ||
    !Array.isArray(rs.source.clauses) ||
    !rs.source.clauses.length ||
    !rs.source.clauses.every(hasText)
  ) {
    throw new Error('QTO rule set requires source.document, source.edition, and non-empty source.clauses');
  }
  if (!Array.isArray(rs.rules) || !rs.rules.length) {
    throw new Error('QTO rule set requires at least one item rule');
  }

  const seenRuleIds = new Set<string>();
  for (const rule of rs.rules) {
    validateItemRule(rule, seenRuleIds);
  }
  if (rs.exclusions !== undefined) {
    if (!Array.isArray(rs.exclusions)) {
      throw new Error('QTO rule set exclusions must be an array');
    }
    for (const excl of rs.exclusions) {
      validateExclusionRule(excl, seenRuleIds);
    }
  }
  return rs as QtoRuleSet;
}

function validateItemRule(rule: QtoItemRule, seenRuleIds: Set<string>): void {
  if (!rule || typeof rule !== 'object') {
    throw new Error('Each QTO item rule must be an object');
  }
  if (!hasText(rule.ruleId) || !hasText(rule.boqCode) || !hasText(rule.boqName) || !hasText(rule.exclusiveGroup)) {
    throw new Error(`QTO item rule requires non-empty ruleId, boqCode, boqName, and exclusiveGroup`);
  }
  if (seenRuleIds.has(rule.ruleId)) {
    throw new Error(`Duplicate QTO ruleId: ${rule.ruleId}`);
  }
  seenRuleIds.add(rule.ruleId);

  if (!Array.isArray(rule.targetTables) || !rule.targetTables.length) {
    throw new Error(`QTO rule ${rule.ruleId} requires at least one targetTable`);
  }
  for (const table of rule.targetTables) {
    if (!VALID_TABLES.has(table)) {
      throw new Error(`QTO rule ${rule.ruleId} references unsupported targetTable: ${table}`);
    }
  }

  for (const key of ['zoneIn', 'pourIn', 'connectionIn', 'pressureClassIn', 'specificationIn', 'finishIn'] as const) {
    const filter = rule.match?.[key];
    if (filter !== undefined && (!Array.isArray(filter) || !filter.length || !filter.every(hasText)))
      throw new Error(`Invalid ${key} in QTO rule ${rule.ruleId}`);
  }
  if (rule.targetTables.includes('mep_node') && rule.formulaId !== 'mep.unit-count')
    throw new Error('Physical fittings and accessories require mep.unit-count');
  if (rule.formulaId === 'model.net-volume' && (rule.deductionPolicy ||
      rule.targetTables.some(table => !['wall','structure_wall','slab','structure_slab','column','structure_column','beam','foundation'].includes(table))))
    throw new Error('Native net volume requires a body element and no additional deductions');
  const allowedUnits = FORMULA_OUTPUT_UNIT[rule.formulaId];
  if (!allowedUnits) {
    throw new Error(`QTO rule ${rule.ruleId} references unsupported formulaId: ${String(rule.formulaId)}`);
  }
  if (!allowedUnits.includes(rule.outputUnit)) {
    throw new Error(
      `QTO rule ${rule.ruleId}: formula ${rule.formulaId} does not support outputUnit ${rule.outputUnit} (allowed: ${allowedUnits.join(', ')})`,
    );
  }
  if (FORMULA_QUANTITY_KIND[rule.formulaId] !== rule.quantityKind) {
    throw new Error(
      `QTO rule ${rule.ruleId}: quantityKind ${rule.quantityKind} mismatches formula ${rule.formulaId} (expected ${FORMULA_QUANTITY_KIND[rule.formulaId]})`,
    );
  }
  if (rule.conversionFactor !== undefined && (!Number.isFinite(rule.conversionFactor) || rule.conversionFactor <= 0)) {
    throw new Error(`QTO rule ${rule.ruleId}: conversionFactor must be a positive finite number`);
  }
  if (rule.match?.typeIdPattern !== undefined) {
    try {
      new RegExp(rule.match.typeIdPattern);
    } catch {
      throw new Error(`QTO rule ${rule.ruleId}: invalid typeIdPattern regex: ${rule.match.typeIdPattern}`);
    }
  }
  if (rule.match?.namePattern !== undefined) {
    try {
      new RegExp(rule.match.namePattern);
    } catch {
      throw new Error(`QTO rule ${rule.ruleId}: invalid namePattern regex: ${rule.match.namePattern}`);
    }
  }
  if (rule.deductionPolicy) {
    const dp = rule.deductionPolicy;
    if (!Array.isArray(dp.deductTables) || !dp.deductTables.every(t => VALID_OPENING_TABLES.has(t))) {
      throw new Error(`QTO rule ${rule.ruleId}: deductionPolicy.deductTables contains invalid table`);
    }
    if (typeof dp.minSingleOpeningAreaM2 !== 'number' || !Number.isFinite(dp.minSingleOpeningAreaM2) || dp.minSingleOpeningAreaM2 < 0) {
      throw new Error(`QTO rule ${rule.ruleId}: minSingleOpeningAreaM2 must be a non-negative finite number`);
    }
    if (dp.overlapStrategy !== 'merge-union' && dp.overlapStrategy !== 'reject') {
      throw new Error(`QTO rule ${rule.ruleId}: invalid overlapStrategy ${String(dp.overlapStrategy)}`);
    }
  }
}

function validateExclusionRule(rule: QtoExclusionRule, seenRuleIds: Set<string>): void {
  if (!rule || typeof rule !== 'object' || !hasText(rule.ruleId) || !hasText(rule.reason)) {
    throw new Error('QTO exclusion rule requires non-empty ruleId and reason');
  }
  if (seenRuleIds.has(rule.ruleId)) {
    throw new Error(`Duplicate QTO ruleId: ${rule.ruleId}`);
  }
  seenRuleIds.add(rule.ruleId);
  if (!Array.isArray(rule.targetTables) || !rule.targetTables.length || !rule.targetTables.every(t => VALID_TABLES.has(t))) {
    throw new Error(`QTO exclusion rule ${rule.ruleId} requires valid targetTables`);
  }
  if (rule.match?.typeIdPattern !== undefined) {
    try {
      new RegExp(rule.match.typeIdPattern);
    } catch {
      throw new Error(`QTO exclusion rule ${rule.ruleId}: invalid typeIdPattern regex`);
    }
  }
}

function matchesFilter(
  record: {
    scope: string;
    typeId?: string;
    material?: string;
    materialGrade?: string;
    function?: string;
    name?: string;
    systemType?: string;
    subType?: string;
    sizeXM?: number;
    zone?: string;
    pour?: string;
    specification?: string;
    connection?: string;
    pressureClass?: string;
    finish?: string;
  },
  match?: QtoRuleMatch,
): boolean {
  if (!match) return true;
  for (const field of ['zone', 'pour', 'connection', 'specification', 'pressureClass', 'finish'] as const) {
    const allowed = match[`${field}In`];
    if (allowed?.length && (!record[field] || !allowed.includes(record[field]))) return false;
  }
  if (match.scopeIn?.length && !match.scopeIn.includes(record.scope)) return false;
  if (match.materialIn?.length) {
    const mat = record.material?.trim().toLowerCase();
    if (!mat || !match.materialIn.some(m => m.trim().toLowerCase() === mat)) return false;
  }
  if (match.materialGradeIn?.length) {
    const grade = record.materialGrade?.trim().toUpperCase();
    if (!grade || !match.materialGradeIn.some(g => g.trim().toUpperCase() === grade)) return false;
  }
  if (match.functionIn?.length) {
    const fn = record.function?.trim().toLowerCase();
    if (!fn || !match.functionIn.some(f => f.trim().toLowerCase() === fn)) return false;
  }
  if (match.typeIdPattern) {
    const typeId = record.typeId ?? '';
    if (!new RegExp(match.typeIdPattern).test(typeId)) return false;
  }
  if (match.namePattern) {
    const name = record.name ?? '';
    if (!new RegExp(match.namePattern).test(name)) return false;
  }
  if (match.systemTypeIn?.length) {
    const sys = record.systemType?.trim().toLowerCase();
    if (!sys || !match.systemTypeIn.some(s => s.trim().toLowerCase() === sys)) return false;
  }
  if (match.subTypeIn?.length) {
    const sub = record.subType?.trim().toLowerCase();
    if (!sub || !match.subTypeIn.some(s => s.trim().toLowerCase() === sub)) return false;
  }
  if (match.sizeXMinM !== undefined) {
    if (record.sizeXM === undefined || record.sizeXM < match.sizeXMinM - 1e-9) return false;
  }
  if (match.sizeXMaxM !== undefined) {
    if (record.sizeXM === undefined || record.sizeXM > match.sizeXMaxM + 1e-9) return false;
  }
  return true;
}

export function finishKey(formula: QtoFormulaId) {
  if (formula === 'space.wall-finish-area') return 'wall';
  if (formula === 'space.skirting-length') return 'base';
  if (formula === 'space.ceiling-area') return 'ceiling';
  return 'floor';
}

export function matchElementRules(
  element: QtoElementRecord,
  ruleSet: QtoRuleSet,
  projectUnit: QtoLengthUnit = 'm',
): { matchedRules: QtoItemRule[]; matchedExclusion?: QtoExclusionRule } {
  const proxy = {
    ...element,
    scope: element.baseScope ?? element.scope,
    sizeXM: toMetres(element.sizeX, projectUnit),
  };
  const matchedExclusion = (ruleSet.exclusions ?? []).find(
    excl => excl.targetTables.includes(element.table) && matchesFilter(proxy, excl.match),
  );
  if (matchedExclusion) {
    return { matchedRules: [], matchedExclusion };
  }
  const matchedRules = ruleSet.rules.filter(
    rule => rule.targetTables.includes(element.table) && matchesFilter({
      ...proxy, finish: element.finishes?.[finishKey(rule.formulaId)],
    }, rule.match),
  );
  return { matchedRules };
}

export function matchOpeningRules(
  opening: QtoOpeningRecord,
  ruleSet: QtoRuleSet,
): { matchedRules: QtoItemRule[]; matchedExclusion?: QtoExclusionRule } {
  const proxy = { scope: opening.scope };
  const matchedExclusion = (ruleSet.exclusions ?? []).find(
    excl => excl.targetTables.includes(opening.table) && matchesFilter(proxy, excl.match),
  );
  if (matchedExclusion) {
    return { matchedRules: [], matchedExclusion };
  }
  const matchedRules = ruleSet.rules.filter(
    rule => rule.targetTables.includes(opening.table) && matchesFilter(proxy, rule.match),
  );
  return { matchedRules };
}
