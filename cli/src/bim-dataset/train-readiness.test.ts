import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { curateProject } from './curate.js';
import { packageProjectDataset, type DatasetSplit, type PackageView } from './package.js';
import type { Candidate } from './project.js';
import { TOKEN_ESTIMATE_METHOD, checkCuratedDataset, estimateMessageTokens } from './train-readiness.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function buildCuratedFixture(root: string) {
  const reviewDir = join(root, 'review');
  const pkgDir = join(root, 'pkg');
  const curatedDir = join(root, 'curated');
  mkdirSync(reviewDir);
  mkdirSync(pkgDir);

  const candidates: Candidate[] = [
    {
      kind: 'attribute',
      evidence: { object: 'E1', category: '墙', owner: 'instance', key: 'WALL_USER_HEIGHT_PARAM', metres: 3.0 },
      question: 'E1 的 WALL_USER_HEIGHT_PARAM 是多少（米 m）？',
      answer: 3.0,
    },
    {
      kind: 'vertical-overlap',
      evidence: {
        pairDigest: 'fedcba9876543210',
        sourceKind: 'room',
        targetKind: 'mep-space',
        gridIndex: 2,
        parallelToHostZ: true,
        unit: 'm',
        coordinateBasis: 'relative-to-min-endpoint',
        sourceIntervals: [{ startM: 0, endM: 3.0 }],
        targetIntervals: [{ startM: 0.5, endM: 2.5 }],
      },
      question: '配对 fedcba9876543210（网格索引 2）的源对象与目标对象在给定竖向直线上的同轴区间交集总长度是多少（米 m，不代表三维交叠体积）？',
      answer: 2.0,
    },
  ];
  writeFileSync(join(reviewDir, 'manifest.json'), JSON.stringify({
    format: 'bimdown-project-review',
    version: 4,
    source: 'revit-host',
    projectGroup: 'c'.repeat(64),
    trainingPermission: 'pending',
    candidates: candidates.length,
    byKind: { attribute: 1, 'vertical-overlap': 1 },
  }));
  writeFileSync(join(reviewDir, 'candidates.jsonl'), candidates.map(c => JSON.stringify(c)).join('\n') + '\n');

  const packaged = packageProjectDataset([reviewDir], { allowPending: true });
  const files: Record<string, string> = {};
  const emit = (name: string, rows: unknown[]) => {
    if (!rows.length) return;
    const text = rows.map(r => JSON.stringify(r)).join('\n') + '\n';
    writeFileSync(join(pkgDir, name), text);
    files[name] = sha256(text);
  };
  for (const split of Object.keys(packaged.splits) as DatasetSplit[]) {
    for (const view of ['text-qa', 'text-qra', 'pal-qra'] as PackageView[]) {
      emit(`${split}.${view}.jsonl`, packaged.splits[split][view]);
    }
    emit(`${split}.preference.jsonl`, packaged.preference[split]);
    emit(`${split}.rlvr.jsonl`, packaged.rlvr[split]);
  }
  writeFileSync(join(pkgDir, 'manifest.json'), JSON.stringify({ ...packaged.manifest, files }, null, 2));

  curateProject(pkgDir, curatedDir, 'dev-unapproved', 100);
  return { curatedDir };
}

describe('curated dataset trainer readiness checker & exporter', () => {
  it('verifies curated alignment, PAL/DPO reward margins, token stats, and exports trainer formats without elevating permission', () => {
    const root = mkdtempSync(join(tmpdir(), 'bimdown-train-ready-'));
    try {
      const { curatedDir } = buildCuratedFixture(root);
      const exportDir = join(root, 'trainer-export');

      const report = checkCuratedDataset(curatedDir, { maxTokens: 4096, exportDir });
      expect(report.ok).toBe(true);
      expect(report.issues).toEqual([]);
      expect(report.split).toBe('dev-unapproved');
      expect(report.trainingPermission).toBe('dev-unapproved-only');
      expect(report.tokenEstimateMethod).toBe(TOKEN_ESTIMATE_METHOD);
      expect(report.selectedTasks).toBe(2);
      expect(report.dpoPairs).toBe(4);
      expect(report.byKind).toEqual({ attribute: 1, 'vertical-overlap': 1 });
      expect(report.lengthStats['pal-qra'].maxTokens).toBeGreaterThan(0);
      expect(report.lengthStats['pal-qra'].overflowCount).toBe(0);

      // Verify exported trainer files & manifest preserve dev-unapproved permission
      expect(existsSync(join(exportDir, 'dev-unapproved.openai-sft.pal-qra.jsonl'))).toBe(true);
      expect(existsSync(join(exportDir, 'dev-unapproved.trl-dpo.jsonl'))).toBe(true);
      const expManifest = JSON.parse(readFileSync(join(exportDir, 'manifest.json'), 'utf8'));
      expect(expManifest.trainingPermission).toBe('dev-unapproved-only');
      const dpoFirst = JSON.parse(readFileSync(join(exportDir, 'dev-unapproved.trl-dpo.jsonl'), 'utf8').split('\n')[0]);
      expect(dpoFirst.prompt).toHaveLength(2);
      expect(dpoFirst.chosen).toHaveLength(1);
      expect(dpoFirst.rejected).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('flags token budget overflows, forbidden token leaks, and tampered digests without writing exportDir', () => {
    const root = mkdtempSync(join(tmpdir(), 'bimdown-train-fail-'));
    try {
      const { curatedDir } = buildCuratedFixture(root);
      const blockedExport = join(root, 'should-not-exist');

      // Tight token budget forces overflow
      const tight = checkCuratedDataset(curatedDir, { maxTokens: 64, exportDir: blockedExport });
      expect(tight.ok).toBe(false);
      expect(tight.lengthStats['pal-qra'].overflowCount).toBeGreaterThan(0);
      expect(existsSync(blockedExport)).toBe(false);

      // Forbidden token leak detection
      const leak = checkCuratedDataset(curatedDir, { forbidPatterns: ['fedcba9876543210'] });
      expect(leak.ok).toBe(false);
      expect(leak.issues.some(i => i.includes('脱敏检查失败'))).toBe(true);

      // Tampered file digest detection
      const sftPath = join(curatedDir, 'dev-unapproved.sft.text-qa.jsonl');
      writeFileSync(sftPath, readFileSync(sftPath, 'utf8') + '\n');
      const tampered = checkCuratedDataset(curatedDir);
      expect(tampered.ok).toBe(false);
      expect(tampered.issues.some(i => i.includes('文件摘要不匹配'))).toBe(true);

      // Sanity check on token estimator
      expect(estimateMessageTokens([
        { role: 'system', content: '你好世界' },
        { role: 'user', content: 'hello world' },
      ])).toBeGreaterThan(10);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
