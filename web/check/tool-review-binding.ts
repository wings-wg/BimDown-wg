import type { DataSource } from 'bimdown-editor';
import type { ModelLevel } from './storey-height.js';
import { fingerprint } from './fingerprint.js';

type ObjectRow = { object: { scope: string; table: string; id: string }; row: Record<string, string> };
const keyOf = ({ scope, table, id }: ObjectRow['object']) => JSON.stringify([scope, table, id]);
export const toolObjectFingerprint = (level: ModelLevel, unit: string | undefined, table: string,
  row: Record<string, string> | undefined, features: unknown[]) => fingerprint([unit, level, table, row ?? null, features]);

export async function readToolObjectBindings(ds: Pick<DataSource, 'fetchText'>, levels: ModelLevel[], unit: string | undefined,
  objects: ObjectRow[]) {
  const paths = [...new Set(objects.map(({ object }) => `${object.scope}/${object.table}.geojson`))];
  const sources = await Promise.all(paths.map(async path => ({ path, text: await ds.fetchText(path) })));
  const features = new Map<string, unknown[]>();
  for (const { path, text } of sources) {
    if (text === null) continue;
    const data = JSON.parse(text);
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error(`${path} 不是有效的要素集。`);
    const [scope, file] = path.split('/'); const table = file.slice(0, -8);
    for (const feature of data.features) {
      const id: unknown = feature?.properties?.id;
      if (typeof id !== 'string' && typeof id !== 'number') continue;
      const key = keyOf({ scope, table, id: String(id) });
      const list = features.get(key) ?? []; list.push(feature); features.set(key, list);
    }
  }
  const byLevel = new Map(levels.map(level => [level.id, level]));
  const digests = new Map(await Promise.all(objects.map(async entry => {
    const key = keyOf(entry.object); const level = byLevel.get(entry.object.scope);
    return [key, level ? await toolObjectFingerprint(level, unit, entry.object.table, entry.row, features.get(key) ?? []) : undefined] as const;
  })));
  return { digests, sources };
}
