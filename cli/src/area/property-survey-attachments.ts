export const SURVEY_ATTACHMENTS_PATH = 'property_survey_attachments.json';
export const SURVEY_ATTACHMENT_LIMIT = 50 * 1024 * 1024;
export const SURVEY_ATTACHMENT_COUNT = 50;
export const surveyAttachmentKinds = {
  parcel: '宗地与界址',
  revision: '修测范围',
  floor: '分层勘丈图',
  signature: '调查认签',
} as const;
export type SurveyAttachmentKind = keyof typeof surveyAttachmentKinds;

export interface SurveyAttachment {
  kind: SurveyAttachmentKind;
  name: string;
  source: string;
  path: string;
  size: number;
  sha256: string;
}

export interface SurveyAttachmentRegister {
  version: 1;
  buildingId: string;
  modelRevision: string;
  items: SurveyAttachment[];
}

export const surveyAttachmentPath = /^survey_attachments\/[a-f0-9-]{36}\.(pdf|png|jpe?g|webp|dxf)$/;
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function parseSurveyAttachments(raw: string): SurveyAttachmentRegister {
  const register: SurveyAttachmentRegister | null = JSON.parse(raw);
  if (register?.version !== 1 || !text(register.buildingId) || !text(register.modelRevision) ||
    !Array.isArray(register.items) || register.items.length > SURVEY_ATTACHMENT_COUNT) {
    throw new Error('调查附件目录的版本、物理幢、模型版本或文件数量无效。');
  }
  const paths = new Set<string>();
  let size = 0;
  for (const item of register.items) {
    if (!item || !Object.hasOwn(surveyAttachmentKinds, item.kind) || !text(item.name) || !text(item.source) ||
      !text(item.path) || !surveyAttachmentPath.test(item.path) || paths.has(item.path) ||
      !Number.isSafeInteger(item.size) || item.size < 1 || !text(item.sha256) || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      throw new Error('调查附件目录存在无效文件记录或重复路径。');
    }
    paths.add(item.path);
    size += item.size;
  }
  if (size > SURVEY_ATTACHMENT_LIMIT) throw new Error('调查附件合计超过 50 MiB。');
  return register;
}

export async function inspectSurveyAttachments<T extends ArrayBuffer | Uint8Array>(
  raw: string | null | undefined,
  scope: { buildingId?: string; modelRevision?: string },
  read: (path: string, expectedSize: number) => Promise<T | null | undefined>,
  digest: (bytes: T) => Promise<string>,
) {
  const files = new Map<string, T>();
  const rows: (SurveyAttachment & { status: 'verified' | 'missing' | 'changed' })[] = [];
  if (raw == null) return { files, rows };
  let register: SurveyAttachmentRegister;
  try { register = parseSurveyAttachments(raw); }
  catch { return { files, rows, diagnostic: '调查附件目录无效，请核对项目中的附件记录。' }; }
  if (register.modelRevision !== scope.modelRevision || (scope.buildingId && register.buildingId !== scope.buildingId))
    return { files, rows, diagnostic: '调查附件登记与当前模型版本或物理幢不一致。' };
  for (const item of register.items) {
    const bytes = await read(item.path, item.size);
    const status = bytes == null ? 'missing' : bytes.byteLength !== item.size ||
      await digest(bytes) !== item.sha256 ? 'changed' : 'verified';
    if (bytes && status === 'verified') files.set(item.path, bytes);
    rows.push({ ...item, status });
  }
  return { files, rows, buildingId: register.buildingId };
}

export type SurveyAttachmentInspection = Pick<Awaited<ReturnType<typeof inspectSurveyAttachments>>,
  'rows' | 'diagnostic' | 'buildingId'>;
