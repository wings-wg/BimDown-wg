import { parseCsv, type DataSource } from 'bimdown-editor';
import { executeRule, type EngineeringDatum } from './core/index.js';
import { textPresent } from './core/tool-recipes.js';
import { STAIR_HEADROOM_EXECUTOR, stairHeadroomBranches, stairHeadroomTables, validateComponentMinimum,
  type ComponentMinimumRule } from './component-minimum.js';
import { objectId, type parseEvidence } from './tool-evidence.js';
import type { Blocker } from './pal-readiness.js';
import { fingerprint } from './fingerprint.js';
import type { ModelLevel } from './storey-height.js';

const tables = Object.keys(stairHeadroomTables) as (keyof typeof stairHeadroomTables)[];
type Evidence = ReturnType<typeof parseEvidence>;
type ObjectRef = EngineeringDatum['object'];
export type StairHeadroomCoverage = { object: ObjectRef; source: string; location: string; confirmed: boolean;
  coversStructure: boolean; coversServices: boolean; stairReviewFingerprint?: unknown };

export function readStairHeadroomCoverage(value: unknown) {
  const byObject = new Map<string, StairHeadroomCoverage>();
  const repeated = new Set<string>();
  if (value === undefined) return { byObject, repeated };
  if (!Array.isArray(value) || value.length > 100_000) throw new Error('楼梯净空障碍复核记录格式无效。');
  for (const entry of value as (StairHeadroomCoverage | null)[]) {
    if (!entry?.object || !Object.hasOwn(stairHeadroomTables, entry.object.table) ||
        ![entry.object.scope, entry.object.id, entry.source, entry.location].every(textPresent) ||
        ![entry.confirmed, entry.coversStructure, entry.coversServices].every(flag => typeof flag === 'boolean'))
      throw new Error('楼梯净空障碍复核记录缺少构件、测点或来源。');
    const key = objectId(entry.object);
    if (byObject.has(key)) repeated.add(key);
    else byObject.set(key, entry);
  }
  return { byObject, repeated };
}

export async function readStairHeadroomInventory(ds: Pick<DataSource, 'fetchText'>, levels: ModelLevel[]) {
  const [metadata, sources] = await Promise.all([
    ds.fetchText('project_metadata.json'),
    Promise.all(levels.flatMap(level => tables.map(async table => {
      const [text, geometryText] = await Promise.all([ds.fetchText(`${level.id}/${table}.csv`), ds.fetchText(`${level.id}/${table}.geojson`)]);
      return { level, table, text, geometryText };
    }))),
  ]);
  const modelUnits: unknown = metadata ? JSON.parse(metadata)?.units : undefined;
  const geometries = new Map<string, unknown[]>();
  for (const { level, table, geometryText } of sources) {
    if (geometryText === null) continue;
    const data = JSON.parse(geometryText);
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features))
      throw new Error(`${level.id}/${table}.geojson 不是有效的要素集。`);
    for (const feature of data.features) {
      const id: unknown = feature?.properties?.id;
      if (typeof id !== 'string' && typeof id !== 'number') continue;
      const key = objectId({ scope: level.id, table, id: String(id) });
      const features = geometries.get(key) ?? [];
      features.push(feature);
      geometries.set(key, features);
    }
  }
  const objects = new Map<string, {
    object: { scope: string; table: typeof tables[number]; id: string }; name: string; host: string; repeatedTo: string;
    level: ModelLevel; row: Record<string, string>; reviewFingerprint: string;
  }>();
  const duplicates = new Set<string>();
  const missingIds = new Set<string>();
  for (const { level, table, text } of sources) {
    if (!text) continue;
    for (const row of parseCsv(text.replace(/^\uFEFF/, ''))) {
      if (!textPresent(row.id)) {
        missingIds.add(`${level.id}/${table}.csv`);
        continue;
      }
      const object = { scope: level.id, table, id: row.id };
      const key = objectId(object);
      if (objects.has(key)) duplicates.add(key);
      else objects.set(key, { object, name: `${level.name} · ${row.name || row.id}`,
        host: row.host_id ?? '', repeatedTo: row.multistory_top_level_id ?? '', level, row, reviewFingerprint: '' });
    }
  }
  await Promise.all([...objects.values()].map(async entry => {
    const parent = entry.object.table === 'stair' ? undefined : objects.get(objectId({ scope: entry.object.scope, table: 'stair', id: entry.host }));
    entry.reviewFingerprint = await fingerprint([modelUnits, entry.level, entry.object.table, entry.row, geometries.get(objectId(entry.object)),
      parent?.row, parent && geometries.get(objectId(parent.object))]);
  }));
  return { objects, duplicates, missingIds, sources, snapshot: sources.map(({ level, table, text, geometryText }) => [level.id, table, text, geometryText]) };
}

export function checkStairHeadroom(rule: ComponentMinimumRule,
  inventory: Awaited<ReturnType<typeof readStairHeadroomInventory>>, modelVersion: string, evidence?: Evidence, evidenceError?: string) {
  validateComponentMinimum(rule);
  const base = { ruleId: rule.id, ruleVersion: rule.version, source: rule.source, modelVersion, tool: STAIR_HEADROOM_EXECUTOR };
  const coverage = (() => {
    try { return { value: readStairHeadroomCoverage(evidence?.stairHeadroomCoverage) }; }
    catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  })();
  const previous = new Set<string>();
  if (rule.semantics) for (const decision of evidence?.applicability.values() ?? []) {
    if (decision.ruleId === rule.id && decision.ruleVersion !== rule.version) previous.add(objectId(decision.object));
  }
  const results = [...inventory.objects].map(([key, { object, name, host, repeatedTo, reviewFingerprint }]) => {
    const branch = stairHeadroomTables[object.table];
    const { concept } = stairHeadroomBranches[branch];
    const threshold = rule.thresholds[branch];
    const row = { ...base, object, name, componentMinimum: { branch, threshold,
      ...(rule.semantics && { thresholdQuote: rule.semantics.quotes[branch] }) } };
    const pending = (reason: string, blocker: Blocker) => ({ ...row, status: 'indeterminate' as const, reason, blocker });
    if (inventory.duplicates.has(key)) return pending('同一楼层构件表中的楼梯构件编号重复。', 'input-conflict');
    const parentKey = objectId({ scope: object.scope, table: 'stair', id: host });
    const parent = inventory.objects.get(parentKey);
    if (object.table !== 'stair' && (!parent || inventory.duplicates.has(parentKey)))
      return pending('楼梯子构件缺少同层唯一宿主，无法确认实体部位。', 'confirm-stair-component');
    const hostFacts = evidence?.observations.get(object.table === 'stair' ? key : parentKey)?.modelFacts;
    if (repeatedTo.trim() || parent?.repeatedTo.trim() || hostFacts?.stairPlacement === 'repeated')
      return pending('多层重复楼梯需逐实例导出和复核净空。', 'confirm-stair-component');
    if (hostFacts?.stairPlacement === 'unknown')
      return pending('Revit 楼梯实际放置楼层待确认。', 'confirm-stair-component');
    if (evidenceError) return pending(evidenceError, 'invalid-evidence');
    const applicabilityKey = JSON.stringify([key, rule.id, rule.version, rule.applicability]);
    if (evidence?.duplicate.has(applicabilityKey)) return pending('楼梯构件的适用性证据重复。', 'input-conflict');
    const decision = evidence?.applicability.get(applicabilityKey);
    if (object.table === 'stair' && hostFacts?.stairRole === 'container' && decision?.decision !== 'does-not-apply')
      return pending('此记录为楼梯宿主，请在对应的实体梯段和平台上复核净空。', 'confirm-stair-component');
    if (!decision && previous.has(key))
      return pending('楼梯部位适用性复核属于旧规则版本，请按本版重新确认。', 'stale-stair-rule');
    if (!rule.reviewed || !decision)
      return pending('请确认楼梯构件的实际部位及本条规则适用性。', 'confirm-applicability');
    const stale = (stamp: unknown) => stamp !== undefined && stamp !== reviewFingerprint;
    if (stale(decision.stairReviewFingerprint))
      return pending('楼梯构件、宿主或楼层记录已变化，请重新复核适用性。', 'confirm-applicability');
    if (decision.decision === 'does-not-apply')
      return { ...row, status: 'not-applicable' as const, applicabilitySource: decision.source };
    const measurementKey = JSON.stringify([key, concept]);
    if (coverage.value?.repeated.has(key) || evidence?.duplicate.has(measurementKey))
      return pending('同一构件的净空量测或障碍覆盖记录重复。', 'input-conflict');
    const datum = evidence?.facts.get(key)?.get(concept);
    const reviewedCoverage = coverage.value?.byObject.get(key);
    if (coverage.error) return pending(coverage.error, 'confirm-stair-obstructions');
    if (stale(reviewedCoverage?.stairReviewFingerprint))
      return pending('楼梯构件、宿主或楼层记录已变化，请重新复核障碍覆盖。', 'confirm-stair-obstructions');
    if (stale(datum?.stairReviewFingerprint))
      return pending('楼梯构件、宿主或楼层记录已变化，请重新复核净高。', 'confirm-measurement');
    if (!reviewedCoverage?.confirmed || !reviewedCoverage.coversServices || !reviewedCoverage.coversStructure)
      return pending('请提供测点和已确认的结构、风管及其他管线障碍覆盖记录。', 'confirm-stair-obstructions');
    if (!datum?.confirmed || datum.value <= 0)
      return pending('缺少该部位已确认的最低垂直净高量测。', 'confirm-measurement');
    if (datum.measurementGroup !== reviewedCoverage.location)
      return pending('最低净高量测与障碍覆盖记录须引用同一测点。', 'input-conflict');
    const normalized = datum.unit === 'mm' ? datum.value / 1000 : datum.value;
    const result = executeRule({ ...rule, concept, unit: 'm', operator: '>=', threshold },
      { ...datum, unit: 'm', value: normalized, modelVersion });
    return { ...result, ...row, applicabilitySource: decision.source, headroomCoverage: reviewedCoverage,
      ...('evidence' in result && { evidence: { ...result.evidence, inputValue: datum.value, inputUnit: datum.unit } }) };
  });
  const missing = inventory.missingIds.size > 0
    ? { reason: `楼梯构件缺少编号：${[...inventory.missingIds].join('、')}。`, blocker: 'input-conflict' as const }
    : !results.length ? { reason: '当前模型未导出可绑定的楼梯梯段或平台对象。', blocker: 'missing-object' as const } : undefined;
  return missing ? [...results, { ...base, object: null, name: undefined, status: 'indeterminate' as const, ...missing }] : results;
}
