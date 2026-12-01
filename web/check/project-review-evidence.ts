import type { DataSource } from 'bimdown-editor';
import { parseEvidence, readEngineeringEvidenceText, TOOL_EVIDENCE_PATH } from './tool-evidence.js';

export type ProjectReviewFiles = Pick<DataSource, 'fetchText' | 'listFiles' | 'saveFile'>;
export async function readProjectReviewEvidence(ds: Pick<ProjectReviewFiles, 'fetchText' | 'listFiles'>) {
  const [metadata, raw] = await Promise.all([ds.fetchText('project_metadata.json'), readEngineeringEvidenceText(ds)]);
  const model = metadata ? JSON.parse(metadata) : null;
  if (typeof model?.engineering_revision !== 'string' || !model.engineering_revision.trim() ||
      typeof model.project_number !== 'string' || !model.project_number.trim())
    throw new Error('保存整项目复核需要 project_number 和 engineering_revision。');
  const projectId: string = model.project_number;
  const modelRevision: string = model.engineering_revision;
  return { metadata, raw, projectId, modelRevision, parsed: parseEvidence(raw, modelRevision) };
}
export type ProjectReviewEvidence = Awaited<ReturnType<typeof readProjectReviewEvidence>>;

/** Compare snapshots before writing; every project review uses the same evidence-file lock. */
export async function writeProjectReviewEvidence(ds: ProjectReviewFiles, evidence: ProjectReviewEvidence,
  build: () => string) {
  const write = async () => {
    const [metadata, raw] = await Promise.all([ds.fetchText('project_metadata.json'), readEngineeringEvidenceText(ds)]);
    if (metadata !== evidence.metadata) throw new Error('项目资料已变化，请重新读取后复核。');
    if (raw !== evidence.raw) throw new Error('工程证据已更新，请重新读取后再保存。');
    const text = build();
    const parsed = parseEvidence(text, evidence.modelRevision);
    await ds.saveFile(TOOL_EVIDENCE_PATH, text);
    return { ...evidence, raw: text, parsed };
  };
  return globalThis.navigator?.locks ? navigator.locks.request(TOOL_EVIDENCE_PATH, write) : write();
}
