import { indexDoorFireReviews, mergeDoorFireReviews, type DoorFireReviews } from './door-fire-check.js';
import { diagnoseDoorFireProjectText } from './door-fire-preflight.js';

export const DOOR_FIRE_REVIEW_PATH = 'door_fire_reviews.json';

type ReviewStore = { version: 1; packets: DoorFireReviews[] };
type ProjectReader = { fetchText(path: string): Promise<string | null>; listFiles?(): Promise<string[]> };
type ProjectWriter = ProjectReader & { saveFile(path: string, text: string): Promise<void> };
const writing = new WeakSet<ProjectWriter>();
const packetKey = (packet: Pick<DoorFireReviews, 'modelVersion' | 'ruleVersion'>) =>
  JSON.stringify([packet.modelVersion, packet.ruleVersion]);

export function parseDoorFireReviewStore(text: string | null): ReviewStore {
  if (text === null) return { version: 1, packets: [] };
  const store = JSON.parse(text.replace(/^\uFEFF/, '')) as Partial<ReviewStore> | null;
  if (store?.version !== 1 || !Array.isArray(store.packets)) throw new Error('项目防火门复核文件格式无效。');
  const keys = new Set<string>();
  for (const packet of store.packets) {
    indexDoorFireReviews(packet);
    const key = packetKey(packet);
    if (keys.has(key)) throw new Error('项目防火门复核文件包含重复的模型和规则版本。');
    keys.add(key);
  }
  return { version: 1, packets: store.packets };
}

export function findDoorFireProjectReview(store: ReviewStore, modelVersion: string, ruleVersion: string) {
  return store.packets.find(packet => packet.modelVersion === modelVersion && packet.ruleVersion === ruleVersion);
}

async function readStoreText(source: ProjectReader) {
  const raw = await source.fetchText(DOOR_FIRE_REVIEW_PATH);
  if (raw === null && (await source.listFiles?.())?.includes(DOOR_FIRE_REVIEW_PATH))
    throw new Error(`无法读取项目中的 ${DOOR_FIRE_REVIEW_PATH}。`);
  return raw;
}

export async function readDoorFireProjectReviews(source: ProjectReader) {
  const raw = await readStoreText(source);
  return { raw, store: parseDoorFireReviewStore(raw) };
}

/** Persist an edited packet, preserving every version other than the one being saved. */
export async function saveDoorFireProjectReviews(source: ProjectWriter, packet: DoorFireReviews, expected: string | null) {
  if (writing.has(source)) throw new Error('项目防火门复核正在保存。');
  writing.add(source);
  try {
    indexDoorFireReviews(packet);
    const snapshot = await diagnoseDoorFireProjectText(path => source.fetchText(path));
    if (snapshot.modelVersion !== packet.modelVersion) throw new Error('工程快照已变更，旧复核应先下载留存。');
    const empty = { modelVersion: snapshot.modelVersion, ruleVersion: packet.ruleVersion, reviews: [] };
    if ((await mergeDoorFireReviews(empty, packet, snapshot)).unbound.length)
      throw new Error('项目复核包包含无法唯一定位的门。');
    const raw = await readStoreText(source);
    if (raw !== expected) throw new Error('项目中的防火门复核已变更。请下载本页复核，再重新打开项目续审。');
    const store = parseDoorFireReviewStore(raw);
    const key = packetKey(packet);
    const packets = store.packets.filter(existing => packetKey(existing) !== key);
    const next = JSON.stringify({ version: 1, packets: [...packets, packet] } satisfies ReviewStore, null, 2) + '\n';
    await source.saveFile(DOOR_FIRE_REVIEW_PATH, next);
    return next;
  } finally {
    writing.delete(source);
  }
}
