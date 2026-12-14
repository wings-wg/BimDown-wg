import { evaluateDoorFireDesign, type DoorFireReviews, type DoorFireRule } from './door-fire-check.js';
import { captureDoorFireProjectText } from './door-fire-preflight.js';
import { validateReplayDigest } from './execution-validation.js';
import { fingerprint } from './fingerprint.js';
import { safeScopeSegment } from './model-catalog.js';
import { TOOL_EVIDENCE_PATH } from './reviewed-evidence.js';

type Capture = Awaited<ReturnType<typeof captureDoorFireProjectText>>;
type Report = Awaited<ReturnType<typeof evaluateDoorFireDesign>>;
export const DOOR_FIRE_REPLAY_MAX_BYTES = 50 * 1024 * 1024;
export type DoorFireReplay = {
  kind: 'bimdown-door-fire-replay';
  version: 1;
  files: Capture['files'];
  rule: DoorFireRule;
  reviews: DoorFireReviews;
  expected: { modelVersion: string; digest: string };
  digest: string;
};

const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
function allowedPath(path: string) {
  if (path === 'project_metadata.json' || path === 'global/level.csv' || path === TOOL_EVIDENCE_PATH) return true;
  const [scope, name, extra] = path.split('/');
  return safeScopeSegment(scope) && extra === undefined && (name === 'door.csv' || name === 'space.csv');
}

export async function createDoorFireReplay(capture: Capture, reviews: DoorFireReviews, report: Report) {
  if (capture.preflight.modelVersion !== report.modelVersion) throw new Error('核查报告与所读取的模型快照不一致。');
  const body: Omit<DoorFireReplay, 'digest'> = {
    kind: 'bimdown-door-fire-replay', version: 1, files: capture.files, rule: report.rule, reviews,
    expected: { modelVersion: report.modelVersion, digest: await fingerprint(report) },
  };
  const bundle = { ...body, digest: await fingerprint(body) } satisfies DoorFireReplay;
  if (bytes(JSON.stringify(bundle, null, 2)) > DOOR_FIRE_REPLAY_MAX_BYTES)
    throw new Error('GG-12 离线复算包超过 50 MiB。');
  return bundle;
}

/** Re-execute with only the files inside the bundle, including explicitly missing files. */
export async function replayDoorFireSnapshot(json: string) {
  if (bytes(json) > DOOR_FIRE_REPLAY_MAX_BYTES) throw new Error('GG-12 离线复算包超过 50 MiB。');
  let packet: DoorFireReplay;
  try { packet = JSON.parse(json.replace(/^\uFEFF/, '')); }
  catch { throw new Error('GG-12 离线复算包不是有效的 JSON。'); }
  if (packet?.kind !== 'bimdown-door-fire-replay' || packet.version !== 1 || !hash(packet.digest) ||
      !hash(packet.expected?.modelVersion) || !hash(packet.expected?.digest) || !Array.isArray(packet.files) || !packet.files.length)
    throw new Error('GG-12 离线复算包的版本或文件清单无效。');
  const files = new Map<string, string | null>();
  for (const entry of packet.files) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !allowedPath(entry[0]) ||
        (entry[1] !== null && typeof entry[1] !== 'string') || files.has(entry[0]))
      throw new Error('GG-12 离线复算包包含无效、重复或不支持的文件路径。');
    files.set(...entry);
  }
  const { digest, ...body } = packet;
  if (digest !== await fingerprint(body)) throw new Error('GG-12 离线复算包内容与摘要不一致。');
  const used = new Set<string>();
  const { preflight } = await captureDoorFireProjectText(path => {
    if (!files.has(path)) throw new Error(`GG-12 离线复算包缺少依赖：${path}。`);
    used.add(path);
    return files.get(path);
  });
  if (used.size !== files.size) throw new Error('GG-12 离线复算包包含未使用的模型文件。');
  const report = await evaluateDoorFireDesign(packet.rule, packet.reviews, preflight);
  const actual = { modelVersion: report.modelVersion, digest: await fingerprint(report) };
  const validation = validateReplayDigest(packet.expected, actual);
  const result = { status: validation.status === 'validated' ? 'match' as const : 'different' as const,
    expected: packet.expected, actual, validation, report };
  return { result, preflight, reviews: packet.reviews.reviews, bundleDigest: packet.digest };
}

export async function replayDoorFireDesign(json: string) {
  return (await replayDoorFireSnapshot(json)).result;
}
