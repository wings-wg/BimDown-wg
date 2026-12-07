import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { inspectSurveyAttachments, SURVEY_ATTACHMENTS_PATH, type SurveyAttachmentRegister } from './property-survey-attachments.js';
import { renderPropertySurveyProject } from './project.js';

const calculateDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const scope = { buildingId: '6', modelRevision: 'revision-1' };
const path = 'survey_attachments/02fcea80-b90c-4a6e-9886-7393bbbc9d00.pdf';
const bytes = Buffer.from('%PDF synthetic');
const register: SurveyAttachmentRegister = { version: 1, ...scope, items: [
  { kind: 'parcel', name: '界址图.pdf', source: '图号 A-01', path, size: bytes.length, sha256: calculateDigest(bytes) },
] };

it('只核验匹配的物理幢和版本，并拒绝目录穿越和重复路径', async () => {
  let readCount = 0;
  const audit = (value: unknown, current = scope) => inspectSurveyAttachments(JSON.stringify(value), current,
    async () => { readCount++; return bytes; }, async value => calculateDigest(value));
  for (const invalid of [
    { ...register, items: [{ ...register.items[0], path: 'survey_attachments/../private.pdf' }] },
    { ...register, items: [...register.items, ...register.items] },
  ]) expect((await audit(invalid)).diagnostic).toMatch(/无效/);
  expect((await audit(register, { ...scope, buildingId: '7' })).diagnostic).toMatch(/不一致/);
  expect((await audit(register, { ...scope, modelRevision: 'revision-2' })).diagnostic).toMatch(/不一致/);
  expect(readCount).toBe(0);
  expect((await audit(register)).files.get(path)).toEqual(bytes);
});

it('缺专项面积证据时仍打包登记文件，替换或缺失的文件进入目录诊断', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bimdown-survey-'));
  try {
    writeFileSync(join(dir, 'project_metadata.json'), JSON.stringify({ format_version: 2, engineering_revision: scope.modelRevision }));
    writeFileSync(join(dir, SURVEY_ATTACHMENTS_PATH), JSON.stringify(register));
    mkdirSync(join(dir, 'survey_attachments'));
    writeFileSync(join(dir, path), bytes);
    const result = await renderPropertySurveyProject(dir, undefined, true);
    expect(result.status).toBe('input-incomplete');
    const zip = unzipSync(result.archive!);
    expect(zip[path]).toEqual(new Uint8Array(bytes));
    const html = strFromU8(zip['property-survey-draft.html']);
    expect(html).toContain(`href="./${path}"`);
    expect(html).toContain('附件登记幢号为 6');
    expect(html).toContain('分套建筑面积待复算');
    expect(html).toContain('图号 A-01');
    writeFileSync(join(dir, path), Buffer.alloc(bytes.length, 120));
    const changed = await renderPropertySurveyProject(dir, undefined, true);
    expect(unzipSync(changed.archive!)[path]).toBeUndefined();
    expect(changed.html).toContain('文件与登记不一致');
    rmSync(join(dir, path));
    expect((await renderPropertySurveyProject(dir)).html).toContain('文件缺失');
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
