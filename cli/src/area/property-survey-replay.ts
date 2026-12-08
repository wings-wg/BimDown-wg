import { executeShanghaiPropertyArea, inspectShanghaiPropertyArea } from './shanghai-property.js';

type Reader = Parameters<typeof executeShanghaiPropertyArea>[0];
type ReplayMode = 'calculate' | 'inspect';
export type PropertySurveyReplay = {
  version: 1;
  mode: ReplayMode;
  planText: string | null;
  files: [string, string | null][];
};
const isEvidencePath = (path: string) => /^(project_metadata\.json|property_area\.json|global\/level\.csv|revit_area_plans\.json|[^/\\:\x00]+\/property_boundary\.geojson)$/.test(path)
  && !path.split('/').some(part => part === '.' || part === '..');
const run = (mode: ReplayMode, read: Reader, plan?: string) => mode === 'calculate'
  ? executeShanghaiPropertyArea(read, plan) : inspectShanghaiPropertyArea(read, plan);

export async function capturePropertySurveyReplay(mode: ReplayMode, read: Reader, planText?: string) {
  const reads = new Map<string, Promise<string | null>>();
  const result = await run(mode, path => {
    if (!reads.has(path)) reads.set(path, Promise.resolve().then(async () => {
      if (!isEvidencePath(path)) throw new Error('复算输入包含未知文件路径。');
      return await read(path) ?? null;
    }));
    return reads.get(path)!;
  }, planText);
  const files = await Promise.all([...reads].map(async ([path, value]): Promise<[string, string | null]> => [path, await value]));
  const replay: PropertySurveyReplay = { version: 1, mode, planText: planText ?? null, files };
  return { result, replay };
}

export async function replayPropertySurvey(calculation: string) {
  const { replay, ...expected } = JSON.parse(calculation);
  if (replay === undefined) return { status: 'unavailable' as const, diagnostic: '该版本未保存离线复算输入。' };
  if (replay?.version !== 1 || !['calculate', 'inspect'].includes(replay.mode) ||
    (replay.planText !== null && typeof replay.planText !== 'string') || !Array.isArray(replay.files) ||
    replay.files.length > 2_010) throw new Error('离线复算输入格式无效。');
  const files = new Map<string, string | null>();
  for (const item of replay.files) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || !isEvidencePath(item[0]) ||
      files.has(item[0]) || (item[1] !== null && typeof item[1] !== 'string')) throw new Error('离线复算文件清单无效。');
    files.set(item[0], item[1]);
  }
  const accessed = new Set<string>();
  const result = await run(replay.mode, path => {
    accessed.add(path);
    return files.get(path);
  }, replay.planText ?? undefined);
  const missing = [...accessed].filter(path => !files.has(path));
  const unused = [...files.keys()].filter(path => !accessed.has(path));
  const actual = JSON.parse(JSON.stringify(result));
  const changedFields = [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter(key => JSON.stringify(expected[key]) !== JSON.stringify(actual[key]));
  return { status: missing.length || unused.length || changedFields.length ? 'different' as const : 'matched' as const,
    calculationStatus: result.status, modelRevision: result.modelRevision, changedFields, missing, unused };
}
