import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { supervisedRow, views, type View } from './dataset.js';
import { evaluateDataset, openOllamaBaseline } from './evaluate.js';
import { compareRsi, prepareRsi } from './rsi.js';
import { buildPilotDataset } from './pilot.js';
import { buildProjectCandidates } from './project.js';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });

export function registerBimDataset(program: Command, action: (work: () => Promise<void>) => Promise<void>) {
  const dataset = program.command('bim-dataset').description('Build paired BIM domain data and evaluate local foundation models');
  dataset.command('project <project-dir-or-zip> <output-dir>')
    .description('Build a local object graph and review candidates from a dataset-enhanced export')
    .requiredOption('--group <code>', 'Opaque group code shared by all revisions of the project')
    .action((source, output, options) => action(async () => {
      const { manifest, candidates, graph, spatial, geometry } = buildProjectCandidates(source, options.group);
      mkdirSync(output);
      writeFileSync(join(output, 'graph.jsonl'), graph.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      writeFileSync(join(output, 'spatial.jsonl'), spatial.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      writeFileSync(join(output, 'geometry.jsonl'), geometry.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      writeFileSync(join(output, 'candidates.jsonl'), candidates.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
      write(join(output, 'manifest.json'), manifest);
      console.log(`${candidates.length} review candidates, ${manifest.failed} failed objects, training permission pending`);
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

}
