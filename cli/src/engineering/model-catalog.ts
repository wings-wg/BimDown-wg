export type ObjectRef = { scope: string; table: string; id: string };
export type ScopedObjectRow = { object: ObjectRef; name: string; row: Record<string, string> };

export const objectId = ({ scope, table, id }: ObjectRef) => JSON.stringify([scope, table, id]);

export function safeScopeSegment(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[/\\:\0]/.test(value) && value !== '.' && value !== '..';
}

/** Index only the selected tables. Coverage and duplicate IDs stay visible to callers. */
export async function readModelCatalog(
  readText: (path: string) => Promise<string | null>,
  scopes: readonly { id: string; name: string }[],
  tables: readonly string[],
  parseCsv: (text: string) => Record<string, string>[],
) {
  if (scopes.some(({ id }) => !safeScopeSegment(id)) || tables.some(table => !safeScopeSegment(table)))
    throw new Error('Invalid project scope or table');
  const sources = await Promise.all(scopes.flatMap(level => tables.map(async table => ({
    level, table, text: await readText(`${level.id}/${table}.csv`),
  }))));
  const objects = new Map<string, ScopedObjectRow>();
  const ambiguous = new Set<string>();
  const missingIds = new Set<string>();
  for (const { level, table, text } of sources) {
    if (!text) continue;
    for (const row of parseCsv(text.replace(/^\uFEFF/, ''))) {
      if (typeof row.id !== 'string' || !row.id.trim()) {
        missingIds.add(`${level.id}/${table}.csv`);
        continue;
      }
      const object = { scope: level.id, table, id: row.id };
      const key = objectId(object);
      if (objects.has(key)) ambiguous.add(key);
      objects.set(key, { object, name: `${level.name} · ${row.name || row.number || row.id}`, row });
    }
  }
  return { sources, objects, ambiguous, missingIds };
}

/** Validate the shared envelope. Task-specific evidence remains subject to its own validator. */
export function evidenceEnvelopeStatus(value: unknown, revision: unknown) {
  const evidence = value as { version?: unknown; modelRevision?: unknown; measurements?: unknown; applicability?: unknown };
  if (evidence?.version !== 1 || !Array.isArray(evidence.measurements) || !Array.isArray(evidence.applicability))
    return 'invalid' as const;
  if (typeof revision !== 'string' || !revision.trim() || evidence.modelRevision !== revision)
    return 'stale' as const;
  return 'current' as const;
}
