import type { DataSource } from 'bimdown-editor';
import { readCheckLevels, readCheckRooms } from './check-room-model.js';
import { objectId, parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH } from './tool-evidence.js';
import { readSpaceRelations, overlapPairFingerprint, overlapRoomFingerprint, validateSpaceOverlapRule,
  type SpaceOverlapRule, type SpaceUse, type SpaceLevelPair, type SpaceFootprintRecord } from './space-overlap.js';

export const overlapSpaceUses: Record<SpaceUse, string> = { bathroom: '卫生间', bedroom: '卧室', living: '起居室', kitchen: '厨房', dining: '餐厅', other: '其他（已确认不属于上述用途）' };
export type OverlapRoomReview = { decision: '' | 'applies' | 'does-not-apply'; applicabilitySource: string;
  use: '' | SpaceUse; frame: string; source: string; confirmed: boolean };
export const blankOverlapRoomReview: OverlapRoomReview = { decision: '', applicabilitySource: '', use: '', frame: '', source: '', confirmed: false };
export type OverlapPairReview = { upper: string; lower: string; frame: string; source: string; lowerInventoryConfirmed: boolean };
type Files = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
const applicationKey = (object: Parameters<typeof objectId>[0], rule: Pick<SpaceOverlapRule, 'id' | 'version' | 'applicability'>) =>
  JSON.stringify([objectId(object), rule.id, rule.version, rule.applicability]);

export async function readOverlapReview(ds: Pick<Files, 'fetchText' | 'listFiles'>) {
  const [levelData, raw] = await Promise.all([readCheckLevels(ds), readEngineeringEvidenceText(ds)]);
  const modelRevision: unknown = levelData.raw[0] && JSON.parse(levelData.raw[0])?.engineering_revision;
  if (typeof modelRevision !== 'string' || !modelRevision.trim()) throw new Error('保存跨层复核需要 engineering_revision。');
  if (!['m', 'mm'].includes(levelData.unit ?? '')) throw new Error('跨层投影需要 m 或 mm 的项目坐标单位。');
  const parsed = parseEvidence(raw, modelRevision);
  const relations = parsed.spaceRelations === undefined ? { pairs: new Map<string, SpaceLevelPair>(), footprints: new Map<string, SpaceFootprintRecord>() }
    : readSpaceRelations(parsed.spaceRelations);
  const inventory = await readCheckRooms(ds, levelData.levels);
  const files = new Map<string, string | null>([['project_metadata.json', levelData.raw[0]], ['global/level.csv', levelData.raw[1]],
    ...inventory.data.flatMap(floor => [[`${floor.path}.csv`, floor.raw[0]], [`${floor.path}.geojson`, floor.raw[1]]] as [string, string | null][])]);
  const listed = await ds.listFiles?.();
  if ([...files].some(([path, text]) => text === null && listed?.includes(path))) throw new Error('模型文件存在但无法读取，请刷新后复核。');
  return { levelData, inventory, raw, parsed, relations, files, modelRevision };
}
type Snapshot = Awaited<ReturnType<typeof readOverlapReview>>;
type Applicability = NonNullable<ReturnType<Snapshot['parsed']['applicability']['get']>>;
const floorFor = (snapshot: Snapshot, scope: string) => snapshot.inventory.data.find(floor => floor.level.id === scope);

export async function getOverlapRoomReview(snapshot: Snapshot, scope: string, id: string, rule: SpaceOverlapRule) {
  const floor = floorFor(snapshot, scope);
  if (!floor?.csvIds.has(id)) throw new Error('请选择有唯一房间记录的对象。');
  const object = { scope, table: 'space' as const, id };
  const key = applicationKey(object, rule);
  if (snapshot.parsed.duplicate.has(key)) throw new Error('该房间适用性记录重复，请先处理冲突。');
  const decision = snapshot.parsed.applicability.get(key);
  const fact = snapshot.relations.footprints.get(objectId(object));
  const digest = await overlapRoomFingerprint(floor, id, snapshot.levelData.unit);
  const stale = (stamp: unknown) => stamp !== undefined && stamp !== digest;
  if (stale(decision?.overlapRoomFingerprint) || stale(fact?.overlapRoomFingerprint))
    return { draft: blankOverlapRoomReview, saved: false, stale: true };
  return { saved: !!decision || !!fact, stale: false, draft: { decision: decision?.decision ?? '', applicabilitySource: decision?.source ?? '',
    use: fact?.use ?? '', frame: fact?.frame ?? '', source: fact?.source ?? '', confirmed: fact?.confirmed ?? false } as OverlapRoomReview };
}
export async function getOverlapPairReview(snapshot: Snapshot, upper: string) {
  const pair = snapshot.relations.pairs.get(upper);
  const blank: OverlapPairReview = { upper, lower: '', frame: '', source: '', lowerInventoryConfirmed: false };
  if (!pair) return { draft: blank, saved: false, stale: false };
  const above = floorFor(snapshot, upper), below = floorFor(snapshot, pair.lower);
  const digest = above && below ? await overlapPairFingerprint(above, below, pair.frame, snapshot.levelData.unit) : undefined;
  if (pair.overlapPairFingerprint !== undefined && pair.overlapPairFingerprint !== digest)
    return { draft: { ...pair, lowerInventoryConfirmed: false }, saved: true, stale: true };
  return { draft: { ...pair } as OverlapPairReview, saved: true, stale: false };
}
async function writeReview(ds: Files, snapshot: Snapshot, build: () => Promise<string>) {
  const write = async () => {
    const [raw, files] = await Promise.all([readEngineeringEvidenceText(ds),
      Promise.all([...snapshot.files].map(async ([path, reviewed]) => [await ds.fetchText(path), reviewed]))]);
    if (raw !== snapshot.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    if (files.some(([current, reviewed]) => current !== reviewed)) throw new Error('模型单位、楼层或房间记录/轮廓已变化，请刷新后复核。');
    const text = await build(); parseEvidence(text, snapshot.modelRevision);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    return { ...snapshot, raw: text, parsed: parseEvidence(text, snapshot.modelRevision),
      relations: readSpaceRelations(JSON.parse(text).spaceRelations) };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
function rawValue(snapshot: Snapshot) {
  return snapshot.raw === null ? { version: 1, modelRevision: snapshot.modelRevision, measurements: [], applicability: [] } : JSON.parse(snapshot.raw);
}
function rawRelations(value: ReturnType<typeof rawValue>) {
  return value.spaceRelations ?? { levelPairs: [], footprints: [] };
}
export async function saveOverlapRoomReview(ds: Files, snapshot: Snapshot, scope: string, id: string, rule: SpaceOverlapRule, draft: OverlapRoomReview) {
  return writeReview(ds, snapshot, async () => {
    validateSpaceOverlapRule(rule); await getOverlapRoomReview(snapshot, scope, id, rule);
    if (!['applies', 'does-not-apply'].includes(draft.decision) || !draft.applicabilitySource.trim()) throw new Error('请选择房间适用性并填写依据。');
    if (draft.decision === 'applies' && draft.use !== 'bathroom') throw new Error('本条适用对象须复核为上层卫生间；其他房间请明确排除。');
    if (draft.use && (!Object.hasOwn(overlapSpaceUses, draft.use) || !draft.frame.trim() || !draft.source.trim() || typeof draft.confirmed !== 'boolean'))
      throw new Error('房间用途记录需要坐标基准、用途/轮廓来源及确认状态。');
    const value = rawValue(snapshot), relations = rawRelations(value);
    const object = { scope, table: 'space' as const, id };
    const digest = await overlapRoomFingerprint(floorFor(snapshot, scope)!, id, snapshot.levelData.unit);
    value.applicability = [...(value.applicability as Applicability[]).filter(entry => applicationKey(entry.object, {
      id: entry.ruleId, version: entry.ruleVersion, applicability: entry.applicability,
    }) !== applicationKey(object, rule)), { object, ruleId: rule.id, ruleVersion: rule.version, applicability: rule.applicability,
      decision: draft.decision, source: draft.applicabilitySource.trim(), overlapRoomFingerprint: digest }];
    value.spaceRelations = { ...relations, footprints: [...(relations.footprints as SpaceFootprintRecord[]).filter(entry => objectId(entry.object) !== objectId(object)),
      ...(draft.use ? [{ object, use: draft.use, frame: draft.frame.trim(), source: draft.source.trim(), confirmed: draft.confirmed, overlapRoomFingerprint: digest }] : [])] };
    const text = JSON.stringify(value, null, 2) + '\n'; readSpaceRelations(value.spaceRelations); return text;
  });
}
export async function saveOverlapPairReview(ds: Files, snapshot: Snapshot, draft: OverlapPairReview) {
  return writeReview(ds, snapshot, async () => {
    const above = floorFor(snapshot, draft.upper), below = floorFor(snapshot, draft.lower);
    if (!above || !below || above.level.elevation === undefined || below.level.elevation === undefined ||
        below.level.elevation >= above.level.elevation || !below.raw[0] || !below.csvIds.size || below.byId.size !== below.csvIds.size ||
        !draft.frame.trim() || !draft.source.trim() || draft.lowerInventoryConfirmed !== true)
      throw new Error('请确认标高有序的上下层、公共坐标基准、下层完整房间清单及复核来源。');
    const value = rawValue(snapshot), relations = rawRelations(value);
    value.spaceRelations = { ...relations, levelPairs: [...(relations.levelPairs as SpaceLevelPair[]).filter(pair => pair.upper !== draft.upper), {
      upper: draft.upper, lower: draft.lower, frame: draft.frame.trim(), source: draft.source.trim(), lowerInventoryConfirmed: true,
      overlapPairFingerprint: await overlapPairFingerprint(above, below, draft.frame.trim(), snapshot.levelData.unit),
    }] };
    const text = JSON.stringify(value, null, 2) + '\n'; readSpaceRelations(value.spaceRelations); return text;
  });
}
