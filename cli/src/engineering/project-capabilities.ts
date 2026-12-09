import { fingerprint } from './fingerprint.js';
import { objectId, readModelCatalog, safeScopeSegment } from './model-catalog.js';
import { indexReviewedEvidence, StaleEvidenceError, validRef } from './reviewed-evidence.js';
import { executeToolRecipe, textPresent, TOOL_PROFILES, toolId, type ToolConcept, type ToolRecipe } from './tool-recipes.js';

const recipes = Object.entries(TOOL_PROFILES).flatMap(([key, { inputs }]) => {
  const concept = key as ToolConcept;
  const supported: ToolRecipe[] = [];
  if ('measured' in inputs) supported.push({ concept, operation: 'read', inputs: [inputs.measured] });
  if ('upper' in inputs) supported.push({ concept, operation: 'difference', inputs: [inputs.upper, inputs.lower] });
  return supported;
});

type Coverage = {
  objects: number;
  reviewedInputs: number;
  conflicts: number;
  missingInputs: number;
  observedSurfaces: number;
};
export type ProjectCapabilityContext = {
  version: 1;
  evidence: 'missing' | 'invalid' | 'stale' | 'current';
  coverage: Record<string, Coverage>;
};

type Inventory = Awaited<ReturnType<typeof readModelCatalog>>;
const fields = ['objects', 'reviewedInputs', 'conflicts', 'missingInputs', 'observedSurfaces'] as const;
const evidenceStates = ['missing', 'invalid', 'stale', 'current'] as const;

/** Rebuild the model-facing payload from fixed keys and bounded numeric counts. */
export function parseProjectCapabilityContext(value: unknown): ProjectCapabilityContext | undefined {
  const data = value as ProjectCapabilityContext | undefined;
  if (data?.version !== 1 || !evidenceStates.includes(data.evidence) || !data.coverage ||
      Object.keys(data.coverage).length !== recipes.length) return;
  const coverage: ProjectCapabilityContext['coverage'] = {};
  for (const recipe of recipes) {
    const key = toolId(recipe);
    const row = data.coverage[key];
    if (!Object.hasOwn(data.coverage, key) || !row || fields.some(field =>
      !Number.isSafeInteger(row[field]) || row[field] < 0 || row[field] > 1_000_000)) return;
    const { objects, reviewedInputs, conflicts, missingInputs, observedSurfaces } = row;
    if (reviewedInputs + conflicts + missingInputs !== objects || observedSurfaces > objects ||
        (data.evidence !== 'current' && (reviewedInputs > 0 || observedSurfaces > 0))) return;
    coverage[key] = { objects, reviewedInputs, conflicts, missingInputs, observedSurfaces };
  }
  return { version: 1, evidence: data.evidence, coverage };
}

/** Summarize available inputs. Per-object fingerprints and applicability are checked by C2. */
export async function summarizeProjectCapabilities(inventory: Inventory, modelRevision: string | undefined, evidenceText: string | null) {
  let evidence: ProjectCapabilityContext['evidence'] = 'missing';
  let reviewed: ReturnType<typeof indexReviewedEvidence> | undefined;
  const surfaces = new Set<string>();
  if (evidenceText !== null) {
    try {
      const document = JSON.parse(evidenceText);
      reviewed = indexReviewedEvidence(document, modelRevision);
      evidence = 'current';
      if (Array.isArray(document.observations)) {
        const seen = new Set<string>();
        for (const record of document.observations) {
          if (!validRef(record?.object) || record.object.table !== 'structure_slab') continue;
          const key = objectId(record.object);
          if (seen.has(key)) {
            surfaces.delete(key);
            continue;
          }
          seen.add(key);
          const sides = record.modelFacts?.physicalSurfaces;
          if (Array.isArray(sides?.top?.faces) && sides.top.faces.length &&
              Array.isArray(sides?.bottom?.faces) && sides.bottom.faces.length) surfaces.add(key);
        }
      }
    } catch (error) {
      reviewed = undefined;
      surfaces.clear();
      evidence = error instanceof StaleEvidenceError ? 'stale' : 'invalid';
    }
  }
  const coverage: ProjectCapabilityContext['coverage'] = {};
  for (const recipe of recipes) {
    const profile = TOOL_PROFILES[recipe.concept];
    const row = { objects: 0, reviewedInputs: 0, conflicts: 0, missingInputs: 0, observedSurfaces: 0 };
    for (const [key, { object }] of inventory.objects) {
      if (object.table !== profile.table) continue;
      row.objects++;
      if (surfaces.has(key) && !inventory.ambiguous.has(key)) row.observedSurfaces++;
      if (inventory.ambiguous.has(key) || recipe.inputs.some(input => reviewed?.duplicate.has(JSON.stringify([key, input])))) {
        row.conflicts++;
        continue;
      }
      const facts = reviewed?.facts.get(key);
      if (!facts || recipe.inputs.some(input => {
        const fact = facts.get(input);
        return fact?.confirmed !== true || (recipe.operation === 'difference' && !textPresent(fact.measurementGroup));
      })) row.missingInputs++;
      else if (executeToolRecipe(recipe, facts).value !== undefined) row.reviewedInputs++;
      else row.conflicts++;
    }
    coverage[toolId(recipe)] = row;
  }
  const inputs = inventory.sources.map(({ level, table, text }) => [level.id, table, text] as const)
    .sort(([a, aTable], [b, bTable]) => a === b ? aTable < bTable ? -1 : aTable === bTable ? 0 : 1 : a < b ? -1 : 1);
  return { modelRevision, inputDigest: await fingerprint([modelRevision, evidenceText, inputs]),
    context: { version: 1, evidence, coverage } satisfies ProjectCapabilityContext };
}

/** Use the same scoped model catalog for directory, archive and browser readers. */
export async function readProjectCapabilities(
  read: (path: string) => Promise<string | null>,
  parseCsv: (text: string) => Record<string, string>[],
) {
  const [metadata, levels, evidence] = await Promise.all([
    read('project_metadata.json'), read('global/level.csv'), read('engineering_evidence.json'),
  ]);
  if (!levels) throw new Error('缺少楼层目录 global/level.csv。');
  const scopes = parseCsv(levels.replace(/^\uFEFF/, '')).map(({ id }) => ({ id, name: id }));
  if (scopes.some(scope => !safeScopeSegment(scope.id)) || new Set(scopes.map(scope => scope.id)).size !== scopes.length)
    throw new Error('楼层目录存在无效或重复 ID。');
  const tables = [...new Set(Object.values(TOOL_PROFILES).map(profile => profile.table))];
  const inventory = await readModelCatalog(read, scopes, tables, parseCsv);
  const snapshot = new Map([
    ['project_metadata.json', metadata], ['global/level.csv', levels], ['engineering_evidence.json', evidence],
    ...inventory.sources.map(({ level, table, text }): [string, string | null] => [`${level.id}/${table}.csv`, text]),
  ]);
  await Promise.all([...snapshot].map(async ([path, original]) => {
    if (await read(path) !== original) throw new Error('项目文件在读取数据能力摘要期间发生变化。');
  }));
  const revision = JSON.parse(metadata ?? 'null')?.engineering_revision;
  const summary = await summarizeProjectCapabilities(inventory, typeof revision === 'string' ? revision : undefined, evidence);
  return { ...summary, inputDigest: await fingerprint([metadata, levels, summary.inputDigest]) };
}
