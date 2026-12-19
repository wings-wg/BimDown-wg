import { curateProject } from './curate.js';
import { buildSlabBatch } from './slab-batch.js';
import { auditGeometry } from './geometry-audit.js';
import { buildCounterfactuals, evaluateCounterfactuals } from './counterfactual.js';
import { auditProjectReview, validateProjectSplits } from './audit.js';
import { analyzeDatasetFailures } from './failures.js';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { supervisedRow, views, type View } from './dataset.js';
import { evaluateDataset, openOllamaBaseline } from './evaluate.js';
import { compareRsi, prepareRsi } from './rsi.js';
import { buildPilotDataset } from './pilot.js';
import { buildProjectCandidates } from './project.js';
import { packageProjectDataset, type DatasetSplit, type PackageView } from './package.js';
import { evaluateProjectSplit, loadProjectSplit } from './project-evaluate.js';
import type { ProjectView } from './project-reward.js';
import { buildViewAlignment } from './view-alignment.js';
import { buildChangePairs } from './change-pairs.js';
import { replayAgentOperation } from './agent-sandbox.js';
import {
  adjudicateSpatialChecklist,
  mergeSpatialAnnotations,
  validateAdjudicatedChecklistForRelease,
} from './spatial-correspondence.js';
import {
  compareVerticalRegression,
  formatVerticalRegressionMarkdown,
} from './regression-report.js';
import { checkCuratedDataset } from './train-readiness.js';
import { createHash } from 'node:crypto';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });

export function registerBimDataset(program: Command, action: (work: () => Promise<void>) => Promise<void>) {
  const dataset = program.command('bim-dataset').description('Build paired BIM domain data and evaluate local foundation models');
  for (const [name, description, inspect] of [
    ['audit', 'Audit review candidates, parameter coverage and reference answers', auditProjectReview],
    ['validate-split', 'Check frozen files, project isolation and duplicate inputs across splits', validateProjectSplits],
  ] as const) {
    dataset.command(name + ' <dir>').description(description)
      .requiredOption('-o, --output <file>', 'New JSON report')
      .action((dir, options) => action(async () => {
        const result = inspect(dir);
        write(options.output, result);
        console.log(name + (result.ok ? ' passed' : ' failed'));
        if (!result.ok) process.exitCode = 1;
      }));
  }
  dataset.command('analyze-failures <dataset-json> <evaluation-json>')
    .description('Rescore saved synthetic responses and group failures by view and rule family')
    .requiredOption('-o, --output <file>', 'New JSON report')
    .action((data, report, options) => action(async () => {
      const result = await analyzeDatasetFailures(read(data), read(report));
      write(options.output, result);
      console.log(result.cases.length + ' flagged responses');
    }));
  dataset.command('project <project-dir-or-zip> <output-dir>')
    .description('Build a local object graph and review candidates from a dataset-enhanced export')
    .requiredOption('--group <code>', 'Opaque group code shared by all revisions of the project')
    .action((source, output, options) => action(async () => {
      const result = buildProjectCandidates(source, options.group);
      const { manifest, candidates, graph, spatial, geometry } = result;
      mkdirSync(output);
      writeFileSync(join(output, 'graph.jsonl'), graph.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      writeFileSync(join(output, 'spatial.jsonl'), spatial.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      writeFileSync(join(output, 'geometry.jsonl'), geometry.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      writeFileSync(join(output, 'candidates.jsonl'), candidates.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      write(join(output, 'manifest.json'), manifest);
      if ('spatialReviewChecklist' in result && result.spatialReviewChecklist) {
        write(join(output, 'spatial-review-checklist.json'), result.spatialReviewChecklist);
      }
      console.log(`${candidates.length} review candidates, ${manifest.failed} failed objects, training permission pending`);
    }));
  dataset.command('package <output-dir> <review-dirs...>')
    .description('Freeze project-group-isolated, trace-verified Text-QA & Text-QRA datasets from review directories')
    .option('--approved-groups <codes...>', 'Authorized project group codes or SHA-256 digests')
    .option('--allow-pending', 'Package unapproved review directories into a local dev-unapproved split only')
    .option('--forbid <tokens...>', 'Extra forbidden tokens that must fail de-identification audit')
    .option('--cap-per-kind <number>', 'Optional deterministic cap per candidate kind for each review directory')
    .action((output, reviewDirs, options) => action(async () => {
      const result = packageProjectDataset(reviewDirs, {
        approvedGroups: options.approvedGroups,
        allowPending: Boolean(options.allowPending),
        forbidPatterns: options.forbid,
        ...(options.capPerKind !== undefined ? { maxPerKindPerReview: Number(options.capPerKind) } : {}),
      });
      mkdirSync(output);
      const files: Record<string, string> = {};
      const emit = (name: string, rows: unknown[]) => {
        if (!rows.length) return;
        // Real-model packages can exceed V8's maximum single-string length.
        // Stream bounded chunks to disk while hashing exactly the same JSONL bytes.
        const path = join(output, name);
        const fd = openSync(path, 'wx');
        const digest = createHash('sha256');
        let chunk = '';
        const flush = () => {
          if (!chunk) return;
          digest.update(chunk);
          writeSync(fd, chunk);
          chunk = '';
        };
        try {
          for (const row of rows) {
            chunk += JSON.stringify(row) + '\n';
            if (chunk.length >= 4 * 1024 * 1024) flush();
          }
          flush();
        } finally {
          closeSync(fd);
        }
        files[name] = digest.digest('hex');
      };
      for (const split of Object.keys(result.splits) as DatasetSplit[]) {
        for (const view of ['text-qa', 'text-qra', 'pal-qra'] as PackageView[]) emit(`${split}.${view}.jsonl`, result.splits[split][view]);
        emit(`${split}.preference.jsonl`, result.preference[split]);
        emit(`${split}.rlvr.jsonl`, result.rlvr[split]);
      }
      write(join(output, 'manifest.json'), { ...result.manifest, files });
      console.log(`${result.manifest.emitted} examples packaged (${result.manifest.deduplicated} deduplicated), audit passed`);
    }));
  dataset.command('curate <package-dir> <output-dir>')
    .description('Sample aligned SFT, preference and reward data from one audited split')
    .requiredOption('--split <name>', 'train or dev-unapproved')
    .option('--cap <number>', 'Maximum tasks per kind', '100')
    .action((dir, output, opts) => action(async () => {
      const result = curateProject(dir, output, opts.split, Number(opts.cap));
      console.log(result.selected + ' selected tasks from ' + result.split);
    }));
  dataset.command('slab-batch <benchmarks> <output-dir>')
    .description('Generate verified synthetic slab PAL examples and one-field contrasts')
    .action((dir, output) => action(async () => {
      const batch = await buildSlabBatch(read(join(dir, 'jg03-slab-thickness.json')));
      mkdirSync(output);
      writeFileSync(join(output, 'pal-qra.jsonl'), batch.rows.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' });
      write(join(output, 'pairs.json'), batch.pairs);
      write(join(output, 'unit-groups.json'), batch.unitGroups);
      write(join(output, 'manifest.json'), batch.manifest);
      console.log(batch.manifest.byOutcome);
    }));
  dataset.command('synthetic-ifc <output-dir>')
    .description('Generate, import and audit synthetic IFC fixtures')
    .option('--layout', 'Generate two-storey room and door networks')
    .option('--count <number>', 'Number of models (1–512)', '16')
    .action((output, opts) => action(async () => {
      const { generateSyntheticIfc } = await import('./synthetic-ifc.js');
      const result = await generateSyntheticIfc(output, Number(opts.count), Boolean(opts.layout));
      console.log(result.models.length + ' models, ' + result.candidates + ' candidates');
    }));
  dataset.command('audit-geometry <review-dirs...>')
    .description('Flag similar room and level layouts across project reviews')
    .requiredOption('-o, --output <file>', 'New JSON report')
    .action((dirs, options) => action(async () => {
      const report = auditGeometry(dirs);
      write(options.output, report);
      console.log(report.matches.length + ' geometry clusters for review');
    }));
  dataset.command('evaluate-counterfactual <benchmarks>')
    .description('Evaluate paired synthetic evidence changes with structured PAL')
    .requiredOption('--model <name>', 'Installed local Ollama model')
    .requiredOption('-o, --output <file>', 'New JSON report')
    .action((dir, options) => action(async () => {
      const { model, complete } = await openOllamaBaseline('http://127.0.0.1:11434', options.model, 120000, true);
      const report = await evaluateCounterfactuals(read(join(dir, 'jt11-window-study.json')),
        read(join(dir, 'jg03-slab-thickness.json')), complete, model);
      write(options.output, report);
      console.log(report.summary);
      if (report.rows.some(row => row.status === 'request-error')) process.exitCode = 1;
    }));
  dataset.command('counterfactual <benchmarks>')
    .description('Build single-field synthetic PAL development pairs')
    .requiredOption('-o, --output <file>', 'New JSON report')
    .action((dir, options) => action(async () => {
      const result = await buildCounterfactuals(read(join(dir, 'jt11-window-study.json')), read(join(dir, 'jg03-slab-thickness.json')));
      write(options.output, result);
      console.log(result.pairs.length + ' verified development pairs');
    }));
  dataset.command('build <benchmarks> <output-dir>')
    .description('Build the JT-11, GG-12 and JG-03 synthetic pilot dataset')
    .action((source, output) => action(async () => {
      const data = await buildPilotDataset(read(join(source, 'jt11-window-study.json')), read(join(source, 'jg03-slab-thickness.json')));
      mkdirSync(output);
      const { examples, ...manifest } = data;
      write(join(output, 'manifest.json'), { ...manifest, tasks: examples.map(example => example.task) });
      write(join(output, 'dataset.json'), data);
      for (const view of views) {
        const rows = examples.map(example => JSON.stringify(supervisedRow(example, view)));
        writeFileSync(join(output, view + '.jsonl'), rows.join('\n') + '\n', { flag: 'wx' });
      }
      console.log(`${examples.length} synthetic tasks, ${views.length} supervised exports, SHA-256 ${data.digest}`);
    }));
  dataset.command('evaluate <dataset-json>')
    .description('Run independent zero-shot requests against an installed Ollama model')
    .requiredOption('--model <name>', 'Exact installed Ollama model tag')
    .requiredOption('-o, --output <file>', 'New JSON report path')
    .option('--endpoint <url>', 'Local Ollama endpoint', 'http://127.0.0.1:11434')
    .option('--timeout-ms <ms>', 'Per-request timeout', '120000')
    .option('--structured-pal', 'Use an Ollama JSON schema for PAL-QRA output only')
    .option('--pilot', 'Use the pinned 15-task baseline subset')
    .option('--views <names...>', 'Requested views (text-qa, text-qra, pal-qra)', ['text-qra', 'pal-qra'])
    .action((input, opts) => action(async () => {
      if (opts.structuredPal && (opts.views.length !== 1 || opts.views[0] !== 'pal-qra'))
        throw new Error('--structured-pal 需要同时指定 --views pal-qra。');
      const data = read(input);
      const { model, complete } = await openOllamaBaseline(opts.endpoint, opts.model, Number(opts.timeoutMs), opts.structuredPal);
      const report = await evaluateDataset(data, complete, { model, pilot: opts.pilot, selectedViews: opts.views as View[],
        onRow: row => process.stderr.write(`${row.family} ${row.view} ${row.status}\n`) });
      write(opts.output, report);
      if (report.rows.some(row => row.status === 'request-error')) process.exitCode = 1;
    }));
  dataset.command('evaluate-project <package-dir>')
    .description('Evaluate an installed Ollama model on a frozen project split with verifiable rewards and C3 execution')
    .requiredOption('--model <name>', 'Exact installed Ollama model tag')
    .requiredOption('-o, --output <file>', 'New JSON report path')
    .option('--split <name>', 'Frozen split (val, test or dev-unapproved; train is refused)', 'test')
    .option('--endpoint <url>', 'Local Ollama endpoint', 'http://127.0.0.1:11434')
    .option('--timeout-ms <ms>', 'Per-request timeout', '120000')
    .option('--limit <n>', 'Evaluate only the first n frozen items')
    .option('--views <names...>', 'Requested views (text-qa, text-qra, pal-qra)', ['text-qra', 'pal-qra'])
    .action((packageDir, opts) => action(async () => {
      const { rows, datasetDigest } = loadProjectSplit(packageDir, opts.split);
      const limit = opts.limit === undefined ? rows.length : Number(opts.limit);
      if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit 须为正整数');
      const { model, complete } = await openOllamaBaseline(opts.endpoint, opts.model, Number(opts.timeoutMs));
      const report = await evaluateProjectSplit(rows.slice(0, limit), complete, { views: opts.views as ProjectView[],
        model: { ...model, limit }, datasetDigest, split: opts.split,
        onRow: row => process.stderr.write(`${row.kind} ${row.view} ${row.status}\n`) });
      write(opts.output, report);
      if (report.rows.some(row => row.status === 'request-error')) process.exitCode = 1;
    }));
  dataset.command('view-align <project-dir> <level-id> <output-dir>')
    .description('Align rendered SVG plan primitives with level GeoJSON objects for multimodal grounding')
    .option('--image-size <px>', 'Target max pixel dimension (64-8192)', '1024')
    .action((projectDir, levelId, outputDir, opts) => action(async () => {
      const result = buildViewAlignment(projectDir, levelId, { imageSize: Number(opts.imageSize) });
      mkdirSync(outputDir);
      writeFileSync(join(outputDir, 'plan.svg'), result.svg, { flag: 'wx' });
      writeFileSync(join(outputDir, 'objects.jsonl'), result.objects.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' });
      writeFileSync(join(outputDir, 'candidates.jsonl'), result.candidates.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' });
      write(join(outputDir, 'manifest.json'), result.manifest);
      console.log(`${result.manifest.visibleObjects} aligned objects, ${result.manifest.occlusionFlagged} flagged for occlusion review`);
    }));
  dataset.command('diff-revisions <before-dir-or-zip> <after-dir-or-zip> <output-dir>')
    .description('Build de-identified cross-revision change pairs distinguishing modify vs recreate')
    .requiredOption('--group <code>', 'Opaque group code shared by both revisions')
    .option('--legacy-express-ids', 'Unverified compatibility mode for IFC pairs without GlobalId')
    .option('--reasons <json-file>', 'Optional JSON map of recorded change reasons (refKey or stableId -> reason)')
    .action((beforePath, afterPath, outputDir, opts) => action(async () => {
      const changeReasons = opts.reasons ? read(opts.reasons) : undefined;
      const result = buildChangePairs(beforePath, afterPath, opts.group, { changeReasons, legacyExpressIds: opts.legacyExpressIds });
      mkdirSync(outputDir);
      writeFileSync(join(outputDir, 'events.jsonl'), result.events.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' });
      writeFileSync(join(outputDir, 'candidates.jsonl'), result.candidates.map(r => JSON.stringify(r)).join('\n') + '\n', { flag: 'wx' });
      write(join(outputDir, 'manifest.json'), result.manifest);
      console.log(`${result.events.length} change events, ${result.candidates.length} candidates`);
    }));
  dataset.command('sandbox-replay <project-dir> <operation-json>')
    .description('Replay a typed agent edit operation in an isolated sandbox and verify rollback')
    .requiredOption('-o, --output <file>', 'New JSON replay report path')
    .option('--allowed-tables <tables...>', 'Optional whitelist of tables allowed for mutation')
    .action((projectDir, opPath, opts) => action(async () => {
      const result = replayAgentOperation(projectDir, read(opPath), { allowedTables: opts.allowedTables });
      write(opts.output, result);
      if (result.status !== 'applied-and-rolled-back') process.exitCode = 1;
      console.log(`${result.status} (${result.code}), rollbackVerified=${result.rollbackVerified}`);
    }));
  const rsi = dataset.command('rsi').description('Prepare development pairs and compare the structured PAL experiment');
  rsi.command('prepare <dataset-json> <baseline-report> <output-dir>')
    .description('Build synthetic development pairs with links to the frozen failure report')
    .action((input, baseline, output) => action(async () => {
      const pack = await prepareRsi(read(input), read(baseline));
      const jsonl = (name: string, values: unknown[]) =>
        writeFileSync(join(output, name), values.map(value => JSON.stringify(value)).join('\n') + '\n', { flag: 'wx' });
      mkdirSync(output);
      const { plans, evidence, failures, ...meta } = pack;
      write(join(output, 'rsi-manifest.json'), { ...meta, counts: { plans: plans.length, evidence: evidence.length, failures: failures.length } });
      jsonl('plan-pairs.jsonl', plans);
      jsonl('evidence-pairs.jsonl', evidence);
      jsonl('observed-failures.jsonl', failures);
      console.log(`${plans.length} plan pairs, ${evidence.length} evidence pairs, ${failures.length} linked observed failures`);
    }));
  rsi.command('compare <dataset-json> <baseline-report> <candidate-report>')
    .description('Compare identical PAL prompts, check pilot criteria and write an update ledger')
    .requiredOption('-o, --output <file>', 'New comparison report path')
    .action((input, baseline, candidate, options) => action(async () => {
      const result = await compareRsi(read(input), read(baseline), read(candidate),
        { time: new Date().toISOString(), actor: 'bim-dataset', candidateArtifact: candidate });
      write(options.output, result);
      if (!result.passesPilot) process.exitCode = 1;
    }));

  const spatialReview = dataset.command('spatial-review')
    .description('Merge dual-annotator spatial reviews, record adjudications, and verify release gates');
  spatialReview.command('merge <checklist-json>')
    .description('Merge independent Reviewer A and Reviewer B annotations into a V26 review checklist')
    .requiredOption('--reviewer-a <file>', 'JSON array of Reviewer A annotation records')
    .requiredOption('--reviewer-b <file>', 'JSON array of Reviewer B annotation records')
    .requiredOption('-o, --output <file>', 'New merged checklist JSON path')
    .action((checklistPath, opts) => action(async () => {
      const { checklist, summary } = mergeSpatialAnnotations(
        read(checklistPath),
        read(opts.reviewerA),
        read(opts.reviewerB),
      );
      write(opts.output, checklist);
      console.log(`${summary.bothAnnotated}/${summary.totalPairs} dual-annotated, ${summary.agreed} agreed, ${summary.disagreed} disagreed`);
    }));
  spatialReview.command('adjudicate <checklist-json>')
    .description('Apply adjudication records onto a dual-annotated V26 review checklist')
    .requiredOption('--adjudications <file>', 'JSON array of adjudication records')
    .requiredOption('-o, --output <file>', 'New adjudicated checklist JSON path')
    .action((checklistPath, opts) => action(async () => {
      const { checklist, summary } = adjudicateSpatialChecklist(
        read(checklistPath),
        read(opts.adjudications),
      );
      write(opts.output, checklist);
      console.log(`${summary.adjudicatedCount}/${summary.totalPairs} adjudicated, readyForRelease=${summary.readyForRelease}`);
    }));
  spatialReview.command('verify <checklists...>')
    .description('Run release gate checks (completeness, de-identification, split isolation) on adjudicated checklists')
    .requiredOption('-o, --output <file>', 'New JSON validation report path')
    .option('--group-splits <file>', 'Optional JSON map of projectGroup -> train|val|test')
    .option('--forbid <tokens...>', 'Extra forbidden substrings that must fail de-identification audit')
    .action((checklistPaths: string[], opts) => action(async () => {
      const report = validateAdjudicatedChecklistForRelease(
        checklistPaths.map(read),
        {
          ...(opts.groupSplits ? { groupSplits: read(opts.groupSplits) } : {}),
          ...(opts.forbid ? { forbidPatterns: opts.forbid } : {}),
        },
      );
      write(opts.output, report);
      console.log(`spatial-review verify ${report.ok ? 'passed' : 'failed'} (${report.adjudicatedPairs}/${report.totalPairs} pairs)`);
      if (!report.ok) process.exitCode = 1;
    }));

  dataset.command('compare-regression <baseline-review-dir> <candidate-review-dir>')
    .description('Compare V23 baseline and V24 candidate review dirs (vertical states, graph, legacy candidates, PAL plans)')
    .requiredOption('-o, --output <file>', 'New JSON regression report path')
    .option('--markdown <file>', 'Optional new Markdown summary path')
    .option('--metrics <file>', 'Optional JSON file with { baselineMetrics, candidateMetrics }')
    .action((baselineDir, candidateDir, opts) => action(async () => {
      const metrics = opts.metrics ? read(opts.metrics) : {};
      const report = compareVerticalRegression(baselineDir, candidateDir, {
        baselineMetrics: metrics.baselineMetrics,
        candidateMetrics: metrics.candidateMetrics,
      });
      write(opts.output, report);
      if (opts.markdown) {
        writeFileSync(opts.markdown, formatVerticalRegressionMarkdown(report), { flag: 'wx' });
      }
      console.log(`compare-regression ${report.ok ? 'passed' : 'failed'} (legacy=${report.candidateDiff.legacyUnchanged}, new=${report.palDiff.newKindVerified})`);
      if (!report.ok) process.exitCode = 1;
    }));

  dataset.command('check-curated <curated-dir>')
    .description('Audit a curated split for alignment, reward margins, token budgets, de-identification, and optional trainer export')
    .requiredOption('-o, --output <file>', 'New JSON readiness report path')
    .option('--max-tokens <number>', 'Conservative max estimated token budget per example', '4096')
    .option('--forbid <tokens...>', 'Extra forbidden substrings that must fail de-identification audit')
    .option('--export-dir <dir>', 'Optional new directory for trainer-ready OpenAI SFT & TRL DPO JSONL export')
    .action((curatedDir, opts) => action(async () => {
      const report = checkCuratedDataset(curatedDir, {
        maxTokens: Number(opts.maxTokens),
        forbidPatterns: opts.forbid,
        exportDir: opts.exportDir,
      });
      write(opts.output, report);
      console.log(`check-curated ${report.ok ? 'passed' : 'failed'} (${report.selectedTasks} tasks, ${report.dpoPairs} dpo pairs)`);
      if (!report.ok) process.exitCode = 1;
    }));
}
