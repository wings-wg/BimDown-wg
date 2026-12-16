import { registerBimDataset } from './bim-dataset/command.js';
import { Command } from 'commander';
import { basename, dirname, resolve } from 'node:path';
import { build, validateOnly } from './build/index.js';
import { buildRegistry, getSpecDir } from './schema/registry.js';
import { schemaIndexLines, schemaTableLines } from './schema/schema-text.js';
import { discoverLayout, listFiles } from './utils/fs.js';
import { readCsv } from './utils/csv.js';
import type { RulePackageEntryV1 } from './engineering/rule-package.js';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

declare const CLI_VERSION: string;

const program = new Command();

program
  .name('bimdown')
  .description('BimDown CLI — build, query, and manage BimDown projects')
  .version(typeof CLI_VERSION !== 'undefined' ? CLI_VERSION : '0.0.0');

// ─── build ──────────────────────────────────────────────
const WARN_LIST_LIMIT = 20;

function runBuild(dir: string, opts: { verbose?: boolean } = {}, readOnly = false) {
  const absDir = resolve(dir);
  const result = readOnly ? validateOnly(absDir) : build(absDir);

  if (result.issues.length > 0) {
    for (const issue of result.issues) {
      console.log(issue);
    }
    console.log(`\n${result.issues.length} issue(s) found.`);
    process.exitCode = 1;
  }

  if (result.warnings.length > 0) {
    const shown = opts.verbose ? result.warnings : result.warnings.slice(0, WARN_LIST_LIMIT);
    for (const w of shown) {
      console.log(w);
    }
    if (shown.length < result.warnings.length) {
      console.log(`... ${result.warnings.length - shown.length} more (use --verbose to list all)`);
    }
    console.log(`\n${result.warnings.length} warning(s). Warnings are advisory; issues are errors.`);
  }

  if (result.roomIssues.length > 0) {
    const label = { shared: 'share one enclosed area', contains: 'encloses', unbounded: 'has no enclosing boundary' } as const;
    console.log(`\nRoom problems (${result.roomIssues.length}): derived room areas are wrong until fixed`);
    const shown = opts.verbose ? result.roomIssues : result.roomIssues.slice(0, WARN_LIST_LIMIT);
    for (const r of shown) {
      const text = r.kind === 'contains'
        ? `${r.spaceIds.join(', ')} ${label.contains} ${(r.inside ?? []).join(', ')}`
        : `${r.spaceIds.join(', ')} ${label[r.kind]}`;
      console.log(`  ${r.level}: ${text}`);
    }
    if (shown.length < result.roomIssues.length) {
      console.log(`  ... ${result.roomIssues.length - shown.length} more (use --verbose to list all)`);
    }
  }

  if (result.snaps.length > 0) {
    console.log(readOnly
      ? `${result.snaps.length} endpoint(s) closer than 5 cm (build snaps them):`
      : `Snapped ${result.snaps.length} endpoint(s) closer than 5 cm:`);
    const shown = opts.verbose ? result.snaps : result.snaps.slice(0, WARN_LIST_LIMIT);
    for (const s of shown) {
      console.log(`  ${s.level}/${s.table} ${s.elementId} ${s.side} (${s.from.x.toFixed(3)}, ${s.from.y.toFixed(3)}) -> (${s.to.x.toFixed(3)}, ${s.to.y.toFixed(3)})`);
    }
    if (shown.length < result.snaps.length) console.log(`  ... ${result.snaps.length - shown.length} more`);
  }

  if (result.artifacts.length > 0 && !readOnly) {
    console.log(`\nGenerated: ${result.artifacts.join(', ')}`);
  }

  if (result.issues.length === 0 && result.warnings.length === 0) {
    console.log('Build successful. No issues found.');
  }
}

program
  .command('build')
  .argument('<dir>', 'BimDown project directory')
  .option('--verbose', 'List every warning and snapped endpoint')
  .description('Build a BimDown project (validate + compute space boundaries)')
  .action((dir: string, opts: { verbose?: boolean }) => runBuild(dir, opts));

program
  .command('validate')
  .argument('<dir>', 'BimDown project directory')
  .option('--verbose', 'List every warning and snapped endpoint')
  .description('Check a BimDown project like build, without writing anything')
  .action((dir: string, opts: { verbose?: boolean }) => runBuild(dir, opts, true));

// ─── query ──────────────────────────────────────────────
program
  .command('query')
  .argument('<dir>', 'BimDown project directory')
  .argument('<sql>', 'SQL query to execute')
  .option('--json', 'Output results as JSON')
  .description('Hydrate into DuckDB and execute a SQL query')
  .action(async (dir: string, sql: string, opts: { json?: boolean }) => {
    const absDir = resolve(dir);
    const { getConnection, runQuery, closeConnection } = await import('./duckdb/engine.js');
    const { hydrate } = await import('./duckdb/hydrate.js');

    const conn = await getConnection();
    try {
      await hydrate(conn, absDir);
      const result = await runQuery(conn, sql);

      if (opts.json) {
        console.log(JSON.stringify(result.rows, jsonReplacer, 2));
      } else {
        printTable(result.columns, result.rows);
      }
    } finally {
      await closeConnection();
    }
  });

// ─── sync ───────────────────────────────────────────────
program
  .command('sync')
  .argument('<dir>', 'BimDown project directory')
  .description('Hydrate, then dehydrate back (sync DuckDB changes to files)')
  .action(async (dir: string) => {
    const absDir = resolve(dir);
    const { getConnection, closeConnection } = await import('./duckdb/engine.js');
    const { hydrate } = await import('./duckdb/hydrate.js');
    const { dehydrate } = await import('./duckdb/dehydrate.js');

    const conn = await getConnection();
    try {
      const tables = await hydrate(conn, absDir);
      console.log(`Hydrated ${tables.length} tables: ${tables.join(', ')}`);
      await dehydrate(conn, absDir);
      console.log('Sync complete — files updated.');
    } finally {
      await closeConnection();
    }
  });

// ─── render ─────────────────────────────────────────────
program
  .command('render')
  .argument('<dir>', 'BimDown project directory')
  .option('-l, --level <id>', 'Level to render (defaults to lv-1)', 'lv-1')
  .option('-o, --output <file>', 'Output file path (defaults to render.png)', 'render.png')
  .option('-w, --width <px>', 'Image width in pixels', '2048')
  .description('Renders the BimDown project into a visual blueprint (PNG). Color legend: walls=dark navy, structural walls=slate, columns=dark filled, slabs=light grey translucent, spaces=blue translucent, stairs=orange runs with treads (dashed beyond the 1.2 m plan cut), landings and an UP walking line (multi-storey stairs also on the storeys they repeat on), railings=slate lines (stair railings follow the derived path), beams/braces=thin purple dashed centerlines (overhead, drawn under walls), columns at their real section size, foundations=brown dashed outlines (pads width×length, piles as circles, strips at their width, rafts/pile caps), grids=red dash-dot axes with numbered bubbles, roofs=brown outline with ridges and hips (valleys dashed) and down-slope arrows labelled with the slope, slab holes and slab openings (white with a cross; shafts also on every level they cross), wall openings=orange lines, curtain walls=light blue strips with a tick per vertical grid line (door panels open, with red swings). DOORS render as BOLD RED (#e63946) lines and WINDOWS as BOLD TEAL (#2a9d8f) lines cutting across their host walls. MEP: runs at their real width in system colours (SA blue, RA light blue, CHWS cyan, SAN brown, FP red, …) with elbow / tee / reducer bodies, system + size tags, rise / drop boxes, slope arrows; terminals, equipment and valves as plan symbols. Furniture and library components draw their grey plan symbols (back edge = local +Y). Annotations (dimension/text_note/tag tables) in dark blue: dimension lines with values in mm (ft-in for imperial), text, boxed door/window tags, room tags with name/number/area.')
  .action(async (dir: string, opts: { level: string; output: string; width: string }) => {
    const absDir = resolve(dir);
    const { renderLevel } = await import('./render.js');
    try {
      const svg = renderLevel(absDir, opts.level);
      if (opts.output.endsWith('.svg')) {
        writeFileSync(opts.output, svg);
      } else {
        const sharp = (await import('sharp')).default;
        const width = parseInt(opts.width, 10) || 2048;
        await sharp(Buffer.from(svg)).resize({ width }).png().toFile(opts.output);
      }
      console.log(`Rendered ${opts.level} to ${opts.output}`);
    } catch (err: any) {
      console.error(`Render failed: ${err.message}`);
      process.exitCode = 1;
    }
  });

// ─── info ───────────────────────────────────────────────
program
  .command('info')
  .argument('<dir>', 'BimDown project directory')
  .description('Print project summary')
  .action((dir: string) => {
    const absDir = resolve(dir);
    const registry = buildRegistry(getSpecDir());
    const layout = discoverLayout(absDir);

    // Levels
    const levelCsv = join(layout.globalDir, 'level.csv');
    if (existsSync(levelCsv)) {
      const levels = readCsv(levelCsv);
      console.log('Levels:');
      for (const row of levels.rows) {
        console.log(`  ${row.id}  ${row.name || row.number || ''}  elevation=${row.elevation}`);
      }
      console.log();
    }

    // Element counts per level
    const allDirs = [
      { name: 'global', path: layout.globalDir },
      ...layout.levelDirs,
    ];

    const totals: Record<string, number> = {};

    for (const d of allDirs) {
      if (!existsSync(d.path)) continue;
      const files = listFiles(d.path);
      const counts: string[] = [];
      for (const f of files) {
        if (!f.endsWith('.csv')) continue;
        const tableName = f.replace('.csv', '');
        if (!registry.has(tableName)) continue;
        const data = readCsv(join(d.path, f));
        counts.push(`${tableName}: ${data.rows.length}`);
        totals[tableName] = (totals[tableName] ?? 0) + data.rows.length;
      }
      if (counts.length > 0) {
        console.log(`${d.name}/  ${counts.join(', ')}`);
      }
    }

    console.log();
    console.log('Totals:');
    let grand = 0;
    for (const [table, count] of Object.entries(totals).sort(([a], [b]) => a.localeCompare(b))) {
      console.log(`  ${table}: ${count}`);
      grand += count;
    }
    console.log(`  TOTAL: ${grand}`);
  });

// ─── resolve-topology ──────────────────────────────────────
program
  .command('resolve-topology')
  .argument('<dir>', 'BimDown project directory')
  .description('Auto-resolve MEP topology: detect coincident endpoints, generate mep_nodes, fill connectivity')
  .action(async (dir: string) => {
    const absDir = resolve(dir);
    const { resolveTopology } = await import('./commands/resolve-topology.js');
    resolveTopology(absDir);
  });

// ─── mep-check ────────────────────────────────────────────
program
  .command('mep-check')
  .argument('<dir>', 'BimDown project directory')
  .option('--json', 'Print the report as JSON')
  .option('--all', 'Also list info-level findings (unused equipment ports, devices without a circuit)')
  .description('MEP connectivity check: systems (curves, length, devices) and problems — open ends, port refs that do not resolve or whose curve end is not on the port, system / domain mismatches, disconnected devices, orphan fittings, overloaded circuits. Exit code 1 when there are warnings.')
  .action(async (dir: string, opts: { json?: boolean; all?: boolean }) => {
    const { mepReport, formatProblem } = await import('./mep/index.js');
    const report = mepReport(resolve(dir));
    const shown = opts.all ? report.problems : report.problems.filter(p => p.severity === 'warning');
    if (opts.json) {
      console.log(JSON.stringify({ systems: report.systems, problems: shown }, null, 2));
    } else {
      console.log('Systems:');
      if (report.systems.length === 0) console.log('  (no MEP curves)');
      for (const s of report.systems) {
        console.log(`  ${s.system.padEnd(8)} ${String(s.curves).padStart(4)} curve(s)  ${s.length.toFixed(1).padStart(7)} long  ${s.devices} device(s)  [${s.tables.join(', ')}]`);
      }
      console.log();
      for (const p of shown) console.log(`${p.severity === 'info' ? 'info  ' : ''}${formatProblem(p)}`);
      const warnings = report.problems.filter(p => p.severity === 'warning').length;
      console.log(warnings === 0 ? 'MEP connectivity: no problems.' : `\n${warnings} connectivity problem(s).`);
    }
    if (report.problems.some(p => p.severity === 'warning')) process.exitCode = 1;
  });

// ─── clash ────────────────────────────────────────────────
/** A length argument in metres: a bare number in `bareM` metres, or with a unit (mm, cm, m). Null when invalid or negative. */
function parseLengthM(s: string, bareM: number): number | null {
  const m = /^\s*([0-9]*\.?[0-9]+(?:e[-+]?\d+)?)\s*(mm|cm|m)?\s*$/i.exec(s);
  if (!m) return null;
  const v = Number(m[1]) * (m[2] ? { mm: 0.001, cm: 0.01, m: 1 }[m[2].toLowerCase() as 'mm' | 'cm' | 'm'] : bareM);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

program
  .command('clash')
  .argument('<dir>', 'BimDown project directory')
  .option('--tolerance <m>', 'Overlaps no deeper than this are within tolerance, not clashes: metres, or with a unit (50mm, 5cm); 0 = every overlap', '0.05')
  .option('--clearance <mm>', 'Also report MEP closer than this to MEP / structure without touching: mm, or with a unit (0 = off)', '0')
  .option('--minor', 'Also list the overlaps within tolerance')
  .option('--level <id>', 'Only MEP on this level (obstacles from every level)')
  .option('--json', 'Print the report as JSON')
  .option('--mep-only', 'Only MEP vs MEP')
  .description('MEP clash detection: ducts / pipes / conduits / cable trays and devices against structure (high), against other MEP they do not connect to (medium), through slabs / roofs / non-structural walls with no opening (low penetration), and closer than --clearance (low). Overlaps up to --tolerance (5 cm) are modelling slack, not clashes. Exit code 0 unless the project cannot be read.')
  .action(async (dir: string, opts: { tolerance: string; clearance: string; minor?: boolean; level?: string; json?: boolean; mepOnly?: boolean }) => {
    const absDir = resolve(dir);
    const tolerance = parseLengthM(opts.tolerance, 1), clearance = parseLengthM(opts.clearance, 0.001);
    if (!existsSync(absDir)) { console.error(`No such directory: ${dir}`); process.exitCode = 1; return; }
    if (tolerance === null || clearance === null) {
      console.error('--tolerance takes a length in metres, --clearance in mm (>= 0; or with a unit: 50mm, 5cm, 0.05m)'); process.exitCode = 1; return;
    }
    if (tolerance > 1 && !/[a-z]$/i.test(opts.tolerance.trim())) {
      console.error(`--tolerance is in metres (0.05 = 5 cm); for millimetres write ${opts.tolerance}mm`); process.exitCode = 1; return;
    }
    if (opts.level && !discoverLayout(absDir).levelDirs.some(d => d.name === opts.level) && opts.level !== 'global') {
      console.error(`No level directory ${opts.level} in ${dir}`); process.exitCode = 1; return;
    }
    const { clashReport, formatClashReport } = await import('./mep/clash-load.js');
    const report = clashReport(absDir, { toleranceM: tolerance, clearanceMm: clearance * 1000, level: opts.level, mepOnly: opts.mepOnly, minor: opts.minor });
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else for (const line of formatClashReport(report)) console.log(line);
  });

// ─── merge ───────────────────────────────────────────────
program
  .command('merge')
  .argument('<dirs...>', 'Two or more BimDown project directories to merge')
  .requiredOption('-o, --output <dir>', 'Output directory for merged project')
  .description('Merge multiple BimDown project directories into one, resolving ID conflicts')
  .action(async (dirs: string[], opts: { output: string }) => {
    if (dirs.length < 2) {
      console.error('At least 2 source directories are required.');
      process.exitCode = 1;
      return;
    }
    const absDirs = dirs.map((d) => resolve(d));
    const absOut = resolve(opts.output);
    const { merge } = await import('./commands/merge.js');
    await merge(absDirs, absOut);
  });

// ─── schema ─────────────────────────────────────────────
program
  .command('schema')
  .argument('[table]', 'Table name (omit for a compact index of all tables)')
  .option('--all', 'Print the full schema of every table (long)')
  .description('Print the full schema of a table, or an index of all tables')
  .action((table: string | undefined, opts: { all?: boolean }) => {
    const registry = buildRegistry(getSpecDir());
    if (!table && !opts.all) {
      for (const l of schemaIndexLines(registry)) console.log(l);
      return;
    }

    const tables = table ? [table] : [...registry.keys()].sort();
    for (const t of tables) {
      const resolved = registry.get(t);
      if (!resolved) {
        console.error(`Unknown table: ${t}. Run \`bimdown schema\` for the list of tables.`);
        process.exitCode = 1;
        return;
      }
      for (const l of schemaTableLines(resolved)) console.log(l);
      console.log();
    }
  });

// ─── init ───────────────────────────────────────────────
program
  .command('init')
  .argument('<dir>', 'BimDown project directory')
  .option('--units <units>', 'Project units: m, mm, ft or in (starter types are scaled to them)', 'm')
  .description('Initialize a new BimDown project structure')
  .action(async (dir: string, opts: { units: string }) => {
    const absDir = resolve(dir);
    const { initProject, PROJECT_UNITS } = await import('./commands/init.js');
    if (!(PROJECT_UNITS as string[]).includes(opts.units)) {
      console.error(`Unknown units "${opts.units}" (use ${PROJECT_UNITS.join(', ')})`);
      process.exitCode = 1;
      return;
    }
    initProject(absDir, { units: opts.units as any });
  });

// ─── diff ───────────────────────────────────────────────
program
  .command('diff')
  .argument('<dirA>', 'First BimDown project directory')
  .argument('<dirB>', 'Second BimDown project directory')
  .description('Show differences between two BimDown projects')
  .action(async (dirA: string, dirB: string) => {
    const absA = resolve(dirA);
    const absB = resolve(dirB);
    const { diffProjects } = await import('./commands/diff.js');
    diffProjects(absA, absB);
  });

// ─── import-ifc ────────────────────────────────────────
program
  .command('import-ifc')
  .argument('<file>', 'IFC file (IFC2x3 / IFC4 / IFC4x3, .ifc)')
  .argument('<outdir>', 'Directory for the new BimDown project')
  .option('--force', 'Write into a non-empty directory')
  .option('--json <path>', 'Also write the import report as JSON')
  .description('Convert an IFC model into a BimDown project, then build it and report room problems')
  .action(async (file: string, outdir: string, opts: { force?: boolean; json?: string }) => {
    const { runImportIfc, printImportResult } = await import('./commands/import-ifc.js');
    try {
      const r = await runImportIfc(file, outdir, opts);
      printImportResult(r, outdir);
      if (r.build.issues.length > 0) process.exitCode = 1;
    } catch (e) {
      console.error(`import-ifc: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  });

// ─── publish ───────────────────────────────────────────
program
  .command('publish')
  .argument('<dir>', 'BimDown project directory')
  .option('--expires <duration>', 'Expiration time (e.g. 7d, 24h, 30m)', '7d')
  .option('--api <url>', 'API base URL (default https://bim.jouledown.com, or $BIMDOWN_API)')
  .option('--name <name>', 'Project name')
  .description('Publish a BimDown project to bim.jouledown.com and get a share link')
  .action(async (dir: string, opts: { expires?: string; api?: string; name?: string }) => {
    const { publish } = await import('./commands/publish.js');
    await publish(dir, opts);
  });

program.command('area-calculate <input>')
  .description('Calculate reviewed area parts and hierarchical shared-area allocations (m²)')
  .option('-o, --output <file>', 'Write auditable JSON report')
  .action(async (input, opts) => {
    const { areaCalculate } = await import('./area/command.js');
    areaCalculate(input, opts);
  });

program.command('area-project <project>')
  .description('Measure selected BIMDown GeoJSON polygons and allocate shared areas')
  .requiredOption('-c, --config <file>', 'Reviewed ownership, rules and allocation configuration')
  .option('-o, --output <file>', 'Write JSON report')
  .action(async (project, opts) => {
    try {
      const { calculateProjectAreas } = await import('./area/project.js');
      const { readFileSync } = await import('node:fs');
      const result = calculateProjectAreas(project, JSON.parse(readFileSync(opts.config, 'utf8')));
      const output = JSON.stringify(result, null, 2) + '\n';
      if (opts.output) writeFileSync(opts.output, output); else console.log(output);
    } catch (error) {
      console.error(`Project area calculation failed: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

program.command('area-shanghai-2022 <project>')
  .description('Recalculate reviewed Shanghai 2022 residential, entrance, local household or tiered nonresidential area (m²)')
  .option('-c, --config <file>', 'Use reviewed evidence JSON instead of property_area.json in the project')
  .option('--inspect-model', 'Inventory candidate slabs, hosted openings and room outlines without calculating property area')
  .option('--check-conditions', 'Check allocation evidence and audit the published figures before approval')
  .option('-o, --output <file>', 'Write a report or evidence diagnostics')
  .action(async (project, opts) => {
    try {
      const { calculateShanghaiPropertyProject, inspectPropertyModelProject, inspectShanghaiPropertyProject } = await import('./area/project.js');
      const { readFileSync } = await import('node:fs');
      if (opts.inspectModel && (opts.config || opts.checkConditions))
        throw new Error('--inspect-model cannot be combined with --config or --check-conditions');
      const planText = opts.config ? readFileSync(opts.config, 'utf8') : undefined;
      const result = opts.inspectModel ? await inspectPropertyModelProject(project)
        : opts.checkConditions ? await inspectShanghaiPropertyProject(project, planText)
          : await calculateShanghaiPropertyProject(project, planText);
      const output = JSON.stringify(result, null, 2) + '\n';
      if (opts.output) writeFileSync(opts.output, output); else console.log(output);
      if (result.status === 'input-incomplete') process.exitCode = 1;
      if (result.status === 'success' && result.surveyVerification && result.surveyVerification.status !== 'within-limit')
        process.exitCode = 2;
      if (result.status === 'success' && result.publishedComparison && result.publishedComparison.status !== 'matched')
        process.exitCode = 2;
    } catch (error) {
      console.error(`Shanghai property area calculation failed: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

program.command('area-special-use <ledger>')
  .description('Inspect a building-scoped underground and special-use area ledger')
  .option('-o, --output <file>', 'Write the ledger reconciliation report')
  .action((file, opts) => engineeringAction(async () => {
    const { inspectPropertySpecialUseLedger } = await import('./area/property-special-use.js');
    const report = inspectPropertySpecialUseLedger(JSON.parse(readFileSync(file, 'utf8')));
    writeEngineeringJson(report, opts.output, true);
    if (report.status === 'pending') process.exitCode = 1;
  }));

program.command('area-project-summary <input>')
  .description('Reconcile published area totals across physical buildings in one parcel')
  .option('-o, --output <file>', 'Write the project reconciliation report')
  .action((file, opts) => engineeringAction(async () => {
    const { reconcilePropertyProject } = await import('./area/property-project-summary.js');
    const report = reconcilePropertyProject(JSON.parse(readFileSync(file, 'utf8')));
    writeEngineeringJson(report, opts.output, true);
    if (report.status !== 'matched') process.exitCode = 1;
  }));

program.command('area-floor-coverage <input>')
  .description('Check floor expressions and repeated floor counts in a property survey statement')
  .option('-o, --output <file>', 'Write the floor coverage report')
  .action((file, opts) => engineeringAction(async () => {
    const { inspectPropertyFloorCoverage } = await import('./area/property-floor-coverage.js');
    const report = inspectPropertyFloorCoverage(JSON.parse(readFileSync(file, 'utf8')));
    writeEngineeringJson(report, opts.output, true);
    if (report.status === 'pending') process.exitCode = 1;
  }));

program.command('area-balance-compare <before> <after>')
  .description('Compare two common-area ledger balance reports for the same parcel and building')
  .option('-o, --output <file>', 'Write the comparison report')
  .action((before, after, opts) => engineeringAction(async () => {
    const { comparePropertyBalances } = await import('./area/property-balance-comparison.js');
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
    writeEngineeringJson(comparePropertyBalances(read(before), read(after)), opts.output, true);
  }));

program.command('area-survey-draft <project>')
  .description('Render a printable property survey draft from a BIMDown project')
  .option('-c, --config <file>', 'Use evidence JSON instead of property_area.json in the project')
  .option('-o, --output <file>', 'Write the printable HTML draft')
  .option('--bundle <file>', 'Write a ZIP with the draft and verified attachments')
  .option('--replay-inputs', 'Include the evidence read by the area calculation in the bundle')
  .action((project, opts) => engineeringAction(async () => {
    if (opts.output && opts.bundle) throw new Error('Use either --output or --bundle.');
    if (opts.replayInputs && !opts.bundle) throw new Error('--replay-inputs requires --bundle.');
    const { renderPropertySurveyProject } = await import('./area/project.js');
    const draft = await renderPropertySurveyProject(project, opts.config ? readFileSync(opts.config, 'utf8') : undefined,
      Boolean(opts.bundle), Boolean(opts.replayInputs));
    if (opts.bundle && draft.archive) writeFileSync(opts.bundle, draft.archive, { flag: 'wx' });
    else if (opts.output) writeFileSync(opts.output, draft.html, { flag: 'wx' });
    else console.log(draft.html);
    if (draft.status === 'input-incomplete') process.exitCode = 1;
    else if (draft.hasReviewIssues) process.exitCode = 2;
  }));

program.command('area-survey-replay <archive>')
  .description('Recalculate a survey from the evidence captured inside its ZIP')
  .option('-o, --output <file>', 'Write the replay verification JSON')
  .action((archive, opts) => engineeringAction(async () => {
    const { readBuildingSurvey, SURVEY_BUNDLE_LIMIT } = await import('./area/property-survey-bundle.js');
    const { replayPropertySurvey } = await import('./area/property-survey-replay.js');
    if (statSync(archive).size > SURVEY_BUNDLE_LIMIT) throw new Error('单幢包不能超过 55 MiB。');
    const { calculation } = readBuildingSurvey(readFileSync(archive), true);
    const result = await replayPropertySurvey(calculation!);
    writeEngineeringJson(result, opts.output, true);
    if (result.status !== 'matched') process.exitCode = 1;
  }));

program.command('area-survey-history <project>')
  .description('Verify archived survey versions or compare two versions of one building')
  .option('--compare <ids...>', 'Compare the baseline and current version IDs')
  .option('-o, --output <file>', 'Write JSON')
  .action((project, opts) => engineeringAction(async () => {
    const { inspectPropertySurveyHistoryProject } = await import('./area/project.js');
    if (opts.compare && opts.compare.length !== 2) throw new Error('--compare requires the baseline and current version IDs');
    const result = await inspectPropertySurveyHistoryProject(project, opts.compare);
    writeEngineeringJson(result, opts.output, true);
    if (result.status === 'unavailable' || result.status === 'pending') process.exitCode = 1;
  }));

program.command('area-survey-assemble <roster> [bundles...]')
  .description('Assemble single-building survey bundles for one parcel')
  .requiredOption('-o, --output <file>', 'Write the parcel index and single-building ZIPs')
  .action((roster, bundles: string[], opts) => engineeringAction(async () => {
    const { assembleParcelSurveys, packageParcelSurveys, PARCEL_BUILDING_LIMIT, PARCEL_BUNDLE_LIMIT, SURVEY_BUNDLE_LIMIT } =
      await import('./area/property-survey-bundle.js');
    const sources = bundles.map(path => ({ path, size: statSync(path).size }));
    if (statSync(roster).size > 1024 * 1024) throw new Error('幢清单不能超过 1 MiB。');
    if (sources.length > PARCEL_BUILDING_LIMIT || sources.some(file => file.size > SURVEY_BUNDLE_LIMIT) ||
      sources.reduce((sum, file) => sum + file.size, 0) > PARCEL_BUNDLE_LIMIT)
      throw new Error('每次汇编最多 50 个单幢包，单包 55 MiB，合计 150 MiB。');
    const assembly = assembleParcelSurveys(JSON.parse(readFileSync(roster, 'utf8').replace(/^\uFEFF/, '')),
      sources.map(file => ({ name: basename(file.path), archive: readFileSync(file.path) })));
    writeFileSync(opts.output, packageParcelSurveys(assembly), { flag: 'wx' });
    if (assembly.summary.status !== 'ready') process.exitCode = assembly.summary.status === 'incomplete' ? 1 : 2;
  }));

program.command('area-parcel-allocate <plan> <bundles...>')
  .description('Allocate reviewed common areas among physical buildings and reconcile postings')
  .option('-o, --output <file>', 'Write the allocation and posting report as JSON')
  .action((plan, bundles: string[], opts) => engineeringAction(async () => {
    const { allocateParcelCommonArea } = await import('./area/parcel-allocation.js');
    const { PARCEL_BUILDING_LIMIT, PARCEL_BUNDLE_LIMIT, SURVEY_BUNDLE_LIMIT } = await import('./area/property-survey-bundle.js');
    const sizes = bundles.map(path => statSync(path).size);
    if (statSync(plan).size > 1024 * 1024 || sizes.length > PARCEL_BUILDING_LIMIT ||
        sizes.some(size => size > SURVEY_BUNDLE_LIMIT) || sizes.reduce((sum, size) => sum + size, 0) > PARCEL_BUNDLE_LIMIT)
      throw new Error('分摊清单最多 1 MiB，单幢包最多 50 个，单包 55 MiB，合计 150 MiB。');
    const report = allocateParcelCommonArea(JSON.parse(readFileSync(plan, 'utf8').replace(/^\uFEFF/, '')),
      bundles.map(path => ({ name: basename(path), archive: readFileSync(path) })));
    writeEngineeringJson(report, opts.output, true);
    if (report.status !== 'reconciled') process.exitCode = 2;
  }));

program.command('area-property-import <project> <tsv>')
  .description('Preview scoped survey measurements and the proposed property area draft')
  .option('-c, --config <file>', 'Use this draft instead of property_area.json from the project')
  .option('-o, --output <file>', 'Write the preview and proposed draft as JSON')
  .action((project, tsv, opts) => engineeringAction(async () => {
    const { previewPropertyMeasurementProject } = await import('./area/project.js');
    const result = previewPropertyMeasurementProject(project, readFileSync(tsv, 'utf8'),
      opts.config ? readFileSync(opts.config, 'utf8') : undefined);
    writeEngineeringJson(result, opts.output, true);
    if (result.status === 'blocked') process.exitCode = 1;
  }));

program.command('engineering-check <input>')
  .description('Execute reviewed scalar checks, area allocations and projected space overlaps')
  .option('--diagnose', 'Report execution prerequisites without calculating results')
  .option('-o, --output <file>', 'Write auditable JSON results')
  .action(async (input, opts) => {
    try {
      const { diagnoseEngineeringBatch, runEngineeringBatch } = await import('./engineering/batch.js');
      const batch = JSON.parse(readFileSync(input, 'utf8'));
      const report = opts.diagnose ? diagnoseEngineeringBatch(batch) : runEngineeringBatch(batch);
      writeEngineeringJson(report, opts.output);
      const completed = opts.diagnose ? ['ready'] : ['pass', 'success'];
      if (report.results.some(result => !completed.includes(result.status))) process.exitCode = 1;
    } catch (error) {
      console.error(`Engineering check failed: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

program.command('engineering-slab-thickness-rule <source>')
  .description('Compile a structural slab minimum thickness excerpt into a versioned rule package')
  .option('--reviewer <name>', 'Record the reviewer of the source and applicability')
  .option('-o, --output <file>', 'Write the rule package as JSON')
  .action((source, options) => engineeringAction(async () => {
    const { compileSlabThicknessRuleV1 } = await import('./engineering/slab-thickness-rule.js');
    const rule = await compileSlabThicknessRuleV1(JSON.parse(readFileSync(source, 'utf8')), options.reviewer);
    writeEngineeringJson({ rules: [rule] }, options.output, true);
  }));

program.command('engineering-slab-thickness <input>')
  .description('Run the reviewed structural slab thickness plan from two elevations')
  .option('--diagnose', 'Inspect object dependencies without running the thickness plan')
  .option('-o, --output <file>', 'Write the execution and evidence report')
  .action((file, options) => engineeringAction(async () => {
    const { diagnoseSlabThickness, runSlabThicknessPlan } = await import('./engineering/slab-thickness-plan.js');
    const input = JSON.parse(readFileSync(file, 'utf8'));
    if (options.diagnose) {
      const report = await diagnoseSlabThickness(input);
      writeEngineeringJson(report, options.output, true);
      if (report.blockers.length) process.exitCode = 1;
      return;
    }
    const report = await runSlabThicknessPlan(input);
    writeEngineeringJson(report, options.output, true);
    if (report.status !== 'pass') process.exitCode = 1;
  }));

program.command('engineering-rule-set <rules> <evidence>')
  .description('Run reviewed scalar rules against an independently supplied target inventory')
  .option('--diagnose', 'Report per-object applicability and evidence requirements before evaluation')
  .option('--project <path>', 'Verify scoped targets and model revision against a BIMDown directory or ZIP')
  .option('-o, --output <file>', 'Write auditable JSON results')
  .action(async (rules, evidence, opts) => {
    try {
      const { diagnoseScalarRuleSet, runScalarRuleSet } = await import('./engineering/rule-set.js');
      const { hasSlabThicknessSource } = await import('./engineering/slab-thickness-rule.js');
      const ruleSet = JSON.parse(readFileSync(rules, 'utf8'));
      if (Array.isArray(ruleSet?.rules) && ruleSet.rules.some(hasSlabThicknessSource))
        throw new Error('楼板规则 v1 须通过 engineering-slab-thickness 执行顶底高程差计划。');
      const evidenceSet = JSON.parse(readFileSync(evidence, 'utf8'));
      let projectBinding;
      if (opts.project) {
        const { verifyScalarProjectInventory } = await import('./engineering/project-catalog.js');
        projectBinding = await verifyScalarProjectInventory(opts.project, evidenceSet);
      }
      if (opts.diagnose) {
        const report = diagnoseScalarRuleSet(ruleSet, evidenceSet);
        const { buildFeasibilityWorklist, permitsPlan } = await import('./engineering/feasibility.js');
        const worklist = buildFeasibilityWorklist(report, () => ({ files: [evidence] }));
        writeEngineeringJson({ ...report, projectBinding, worklist }, opts.output);
        if (report.results.some(result => !permitsPlan(result.state) && result.state !== 'not-applicable')) process.exitCode = 1;
      } else {
        const report = runScalarRuleSet(ruleSet, evidenceSet);
        writeEngineeringJson({ ...report, projectBinding }, opts.output);
        if (report.results.some(result => result.status === 'fail' || result.status === 'indeterminate'))
          process.exitCode = 1;
      }
    } catch (error) {
      console.error(`Engineering rule set failed: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

function writeEngineeringJson(value: unknown, file?: string, exclusive = false) {
  const json = JSON.stringify(value, null, 2) + '\n';
  if (file) writeFileSync(file, json, { flag: exclusive ? 'wx' : 'w' }); else console.log(json);
}

async function engineeringAction(work: () => Promise<void>) {
  try { await work(); }
  catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

registerBimDataset(program, engineeringAction);

program.command('engineering-catalog <project>')
  .description('Inspect scoped objects and evidence references in a BIMDown directory or ZIP')
  .requiredOption('--scope <dir...>', 'Scope directories, including global when needed')
  .requiredOption('--table <name...>', 'Table names without the CSV suffix')
  .option('-o, --output <file>', 'Write the catalog as JSON')
  .action((project, options) => engineeringAction(async () => {
    const { inspectEngineeringProject } = await import('./engineering/project-catalog.js');
    writeEngineeringJson(await inspectEngineeringProject(project, options.scope, options.table), options.output);
  }));

program.command('engineering-capabilities <project>')
  .description('Summarize PAL measurement input coverage for a BIMDown directory or ZIP')
  .option('-o, --output <file>', 'Write the capability snapshot as JSON')
  .action((project, options) => engineeringAction(async () => {
    const { openProjectText } = await import('./utils/project-package.js');
    const { parseCsvText } = await import('./utils/csv-text.js');
    const { readProjectCapabilities } = await import('./engineering/project-capabilities.js');
    const read = openProjectText(project);
    writeEngineeringJson(await readProjectCapabilities(async path => read(path) ?? null, text => parseCsvText(text).rows), options.output);
  }));

const rules = program.command('engineering-rules').description('Compile and verify mixed-profile engineering rule packages');
rules.command('compile <manifest>')
  .option('-o, --output <file>', 'Write the frozen rule package as JSON')
  .action((file, options) => engineeringAction(async () => {
    const { compileRulePackageV1 } = await import('./engineering/rule-package.js');
    const { named, onlyFields } = await import('./engineering/rule-source.js');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(manifest?.entries) || !onlyFields(manifest, ['entries']) || !manifest.entries.length || manifest.entries.length > 500)
      throw new Error('规则来源清单须包含 1 至 500 条 entries。');
    const entries = (manifest.entries as unknown[]).map((value, index): RulePackageEntryV1 => {
      const entry = value as { profile?: unknown; source?: unknown; sourceFile?: unknown; reviewer?: unknown } | null;
      if (!entry || !named(entry.profile) || !onlyFields(entry, ['profile', 'sourceFile', 'source', 'reviewer']) ||
          (entry.source === undefined ? !named(entry.sourceFile) : entry.sourceFile !== undefined) ||
          (entry.reviewer !== undefined && !named(entry.reviewer)))
        throw new Error(`来源清单第 ${index + 1} 项须指定规则类型以及 source 或 sourceFile。`);
      try {
        const source = typeof entry.sourceFile === 'string'
          ? JSON.parse(readFileSync(resolve(dirname(file), entry.sourceFile), 'utf8')) : entry.source;
        return { profile: entry.profile as RulePackageEntryV1['profile'], source: source as RulePackageEntryV1['source'], reviewer: entry.reviewer };
      } catch (error) { throw new Error(`来源清单第 ${index + 1} 项：${error instanceof Error ? error.message : String(error)}`); }
    });
    writeEngineeringJson(await compileRulePackageV1(entries), options.output, true);
  }));
rules.command('verify <package>')
  .action(file => engineeringAction(async () => {
    const { verifyRulePackageV1 } = await import('./engineering/rule-package.js');
    writeEngineeringJson(await verifyRulePackageV1(JSON.parse(readFileSync(file, 'utf8'))));
  }));

program.command('engineering-stretcher-elevator-rule <source>')
  .description('Compile a per-unit stretcher elevator minimum into a versioned rule package')
  .option('--reviewer <name>', 'Record the reviewer of the source and applicability')
  .option('-o, --output <file>', 'Write the rule package as JSON')
  .action((source, options) => engineeringAction(async () => {
    const { compileStretcherElevatorRuleV1 } = await import('./engineering/grouped-count-rule.js');
    const rule = await compileStretcherElevatorRuleV1(JSON.parse(readFileSync(source, 'utf8')), options.reviewer);
    writeEngineeringJson({ rules: [rule] }, options.output, true);
  }));

program.command('engineering-stair-headroom-rule <source>')
  .description('Compile stair flight and landing headroom minimums into a versioned rule package')
  .option('--reviewer <name>', 'Record the reviewer of the source and applicability')
  .option('-o, --output <file>', 'Write the rule package as JSON')
  .action((source, options) => engineeringAction(async () => {
    const { compileStairHeadroomRuleV1 } = await import('./engineering/stair-headroom-rule.js');
    const rule = await compileStairHeadroomRuleV1(JSON.parse(readFileSync(source, 'utf8')), options.reviewer);
    writeEngineeringJson({ rules: [rule] }, options.output, true);
  }));

program.command('engineering-door-width-rule <source>')
  .description('Compile four effective door clear-width minimums into a versioned rule package')
  .option('--reviewer <name>', 'Record the reviewer of the source and applicability')
  .option('-o, --output <file>', 'Write the rule package as JSON')
  .action((source, options) => engineeringAction(async () => {
    const { compileDoorWidthRuleV1 } = await import('./engineering/door-width-rule.js');
    const rule = await compileDoorWidthRuleV1(JSON.parse(readFileSync(source, 'utf8')), options.reviewer);
    writeEngineeringJson({ rules: [rule] }, options.output, true);
  }));

program.command('engineering-clear-height-rule <source>')
  .description('Compile a complete room clearance excerpt into a versioned rule package')
  .option('--reviewer <name>', 'Record the reviewer of the source and applicability')
  .option('-o, --output <file>', 'Write the rule package as JSON')
  .action((source, options) => engineeringAction(async () => {
    const { compileClearHeightRuleV1 } = await import('./engineering/clear-height.js');
    const rule = await compileClearHeightRuleV1(JSON.parse(readFileSync(source, 'utf8')), options.reviewer);
    writeEngineeringJson({ rules: [rule] }, options.output, true);
  }));

program.command('engineering-window-rule <source>')
  .description('Compile a complete window protection excerpt into a versioned rule package')
  .option('--reviewer <name>', 'Record the reviewer of the source and applicability')
  .option('-o, --output <file>', 'Write the rule package as JSON')
  .action((source, options) => engineeringAction(async () => {
    const { compileWindowRuleV1 } = await import('./engineering/conditional-requirement.js');
    const rule = await compileWindowRuleV1(JSON.parse(readFileSync(source, 'utf8')), options.reviewer);
    writeEngineeringJson({ rules: [rule] }, options.output, true);
  }));

program.command('engineering-window-sill <project> <rule>')
  .description('Check a reviewed window sill and guard rule against BIMDown directory or ZIP evidence')
  .option('--diagnose', 'Report the reviewed evidence gates without issuing engineering conclusions')
  .option('--window <scope/id>', 'In diagnose mode, recheck a specific window (repeatable)',
    (value, targets: string[]) => [...targets, value], [])
  .option('-o, --output <file>', 'Write auditable JSON results')
  .action((project, rule, options) => engineeringAction(async () => {
    const { runWindowProject } = await import('./engineering/window-project.js');
    const targets = (options.window as string[]).map(target => {
      const slash = target.indexOf('/');
      if (slash < 1 || slash === target.length - 1) throw new Error('外窗参数请使用「楼层 ID/窗 ID」。');
      return { scope: target.slice(0, slash), table: 'window', id: target.slice(slash + 1) };
    });
    const input = JSON.parse(readFileSync(rule, 'utf8'));
    const reviewedRule = Array.isArray(input?.rules) && input.rules.length === 1 ? input.rules[0] : input;
    const report = await runWindowProject(project, reviewedRule, options.diagnose,
      targets.length ? targets : undefined);
    writeEngineeringJson(report, options.output);
    if (report.mode === 'preflight'
      ? report.results.some(row => row.state !== 'ready' && row.state !== 'not-applicable')
      : report.results.some(row => row.status === 'fail' || row.status === 'indeterminate')) process.exitCode = 1;
  }));

const study = program.command('engineering-study').description('Run, replay and compare fixed engineering benchmarks');
study.command('run <study>')
  .option('-o, --output <file>', 'Write a fixed input and report snapshot')
  .action((file, options) => engineeringAction(async () => {
    const input = JSON.parse(readFileSync(file, 'utf8'));
    const { WINDOW_STUDY_KIND, runWindowStudy } = await import('./engineering/window-study.js');
    if (input?.kind === WINDOW_STUDY_KIND) {
      const run = await runWindowStudy(input);
      writeEngineeringJson(run, options.output, true);
      if (!run.report.matched) process.exitCode = 1;
      return;
    }
    const { runEngineeringStudy } = await import('./engineering/study.js');
    writeEngineeringJson(runEngineeringStudy(input), options.output, true);
  }));
study.command('replay <snapshot>')
  .option('-o, --output <file>', 'Write replay and comparison')
  .action((file, options) => engineeringAction(async () => {
    const snapshot = JSON.parse(readFileSync(file, 'utf8'));
    const { WINDOW_STUDY_KIND, replayWindowStudy } = await import('./engineering/window-study.js');
    if (snapshot?.kind === WINDOW_STUDY_KIND) {
      const replay = await replayWindowStudy(snapshot);
      writeEngineeringJson(replay, options.output, true);
      if (replay.status !== 'match' || !replay.current.report.matched) process.exitCode = 1;
      return;
    }
    const { replayEngineeringStudy } = await import('./engineering/study.js');
    const result = replayEngineeringStudy(snapshot);
    writeEngineeringJson(result, options.output, true);
    if (result.status !== 'match') process.exitCode = 1;
  }));
study.command('compare <baseline> <candidate>')
  .option('-o, --output <file>', 'Write paired changes and regression metrics')
  .action((baseline, candidate, options) => engineeringAction(async () => {
    const before = JSON.parse(readFileSync(baseline, 'utf8'));
    const after = JSON.parse(readFileSync(candidate, 'utf8'));
    const { WINDOW_STUDY_KIND, compareWindowStudies } = await import('./engineering/window-study.js');
    if (before?.kind === WINDOW_STUDY_KIND || after?.kind === WINDOW_STUDY_KIND) {
      const comparison = compareWindowStudies(before, after);
      writeEngineeringJson(comparison, options.output, true);
      if (!comparison.candidateMatched) process.exitCode = 1;
      return;
    }
    const { compareEngineeringStudies } = await import('./engineering/study.js');
    writeEngineeringJson(compareEngineeringStudies(before, after), options.output, true);
  }));

const update = program.command('engineering-update').description('Validate versioned data, tool and program update records');

program.command('engineering-structural-concrete-grade <project> <input>')
  .alias('engineering-slab-concrete-grade')
  .description('Check the reviewed JG-07 structural design concrete grade or verify an export update')
  .option('--baseline <project>', 'Compare with a previous BIMDown export')
  .option('-o, --output <file>', 'Write JSON')
  .action((project, input, opts) => engineeringAction(async () => {
    const { captureExportedObservations } = await import('./engineering/project-catalog.js');
    const { evaluateSlabConcreteGrade, verifySlabConcreteGradeUpdate } = await import('./engineering/slab-concrete-grade.js');
    const { rule, scope, acceptance } = JSON.parse(readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
    const objects = scope.map((row: { object: { scope: string; table: string } }) => row.object) as { scope: string; table: string }[];
    const capture = (path: string) => captureExportedObservations(path, objects.map(row => row.scope), objects.map(row => row.table));
    const current = await capture(project);
    if (opts.baseline) {
      const result = verifySlabConcreteGradeUpdate(rule, scope, await capture(opts.baseline), current, acceptance);
      writeEngineeringJson(result, opts.output, true);
      if (!result.accepted) process.exitCode = 1;
    } else {
      const result = evaluateSlabConcreteGrade(rule, scope, current);
      writeEngineeringJson(result, opts.output, true);
      if (result.rows.some(row => row.status === 'fail' || row.status === 'indeterminate')) process.exitCode = 1;
    }
  }));

program.command('engineering-slab-cover <project> <input>')
  .description('Compare reviewed JG-07 slab cover design settings or verify an export update')
  .option('--baseline <project>', 'Compare with a previous BIMDown export')
  .option('-o, --output <file>', 'Write JSON')
  .action((project, input, opts) => engineeringAction(async () => {
    const { captureExportedObservations } = await import('./engineering/project-catalog.js');
    const { evaluateSlabCover, verifySlabCoverUpdate } = await import('./engineering/slab-cover.js');
    const { rule, scope, acceptance } = JSON.parse(readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
    const capture = (path: string) => captureExportedObservations(path, scope.map((row: { object: { scope: string } }) => row.object.scope), 'structure_slab');
    const current = await capture(project);
    if (opts.baseline) {
      const result = verifySlabCoverUpdate(rule, scope, await capture(opts.baseline), current, acceptance);
      writeEngineeringJson(result, opts.output, true);
      if (!result.accepted) process.exitCode = 1;
    } else {
      const result = evaluateSlabCover(rule, scope, current);
      writeEngineeringJson(result, opts.output, true);
      if (result.rows.some(row => row.status === 'fail' || row.status === 'indeterminate')) process.exitCode = 1;
    }
  }));

program.command('engineering-door-fire-preflight <project>')
  .description('Locate GG-12 fire door evidence gaps in a BIMDown directory or ZIP')
  .option('-o, --output <file>', 'Write the feasibility report as JSON')
  .action((project, opts) => engineeringAction(async () => {
    const { diagnoseDoorFireProject } = await import('./engineering/project-catalog.js');
    writeEngineeringJson(await diagnoseDoorFireProject(project), opts.output, true);
  }));

program.command('engineering-door-fire-rule <source>')
  .description('Freeze project-specific GG-12 fire door criteria')
  .option('--reviewer <name>', 'Record the reviewer of the project criteria and source')
  .option('-o, --output <file>', 'Write the frozen rule as JSON')
  .action((source, opts) => engineeringAction(async () => {
    const { freezeDoorFireRule } = await import('./engineering/door-fire-check.js');
    const criteria = JSON.parse(readFileSync(source, 'utf8'));
    writeEngineeringJson(await freezeDoorFireRule(criteria, opts.reviewer), opts.output, true);
  }));

program.command('engineering-door-fire-check <project> <rule> [review]')
  .description('Check reviewed GG-12 door design settings against frozen project criteria')
  .option('-o, --output <file>', 'Write the design check report as JSON')
  .option('--replay <file>', 'Write an offline replay bundle for this check')
  .action((project, rule, review, opts) => engineeringAction(async () => {
    const { captureDoorFireProjectText } = await import('./engineering/door-fire-preflight.js');
    const { openProjectText } = await import('./utils/project-package.js');
    const { evaluateDoorFireDesign } = await import('./engineering/door-fire-check.js');
    const { DOOR_FIRE_REVIEW_PATH, findDoorFireProjectReview, parseDoorFireReviewStore } =
      await import('./engineering/door-fire-review-store.js');
    const frozen = JSON.parse(readFileSync(rule, 'utf8'));
    const read = openProjectText(project);
    const capture = await captureDoorFireProjectText(read);
    const { preflight } = capture;
    const packet = review ? JSON.parse(readFileSync(review, 'utf8')) : findDoorFireProjectReview(
      parseDoorFireReviewStore(read(DOOR_FIRE_REVIEW_PATH) ?? null), preflight.modelVersion, frozen?.version);
    if (!packet) throw new Error('项目中没有与当前模型快照和规则版本匹配的 GG-12 复核包。');
    const report = await evaluateDoorFireDesign(frozen, packet, preflight);
    writeEngineeringJson(report, opts.output, true);
    if (opts.replay) {
      const { createDoorFireReplay } = await import('./engineering/door-fire-replay.js');
      writeEngineeringJson(await createDoorFireReplay(capture, packet, report), opts.replay, true);
    }
    if (report.rows.some(row => row.status === 'fail' || row.status === 'indeterminate')) process.exitCode = 1;
  }));

program.command('engineering-door-fire-replay <bundle>')
  .description('Recompute a GG-12 report from frozen inputs alone')
  .option('-o, --output <file>', 'Write the replay validation and recalculated design report')
  .action((bundle, opts) => engineeringAction(async () => {
    const { replayDoorFireDesign } = await import('./engineering/door-fire-replay.js');
    const result = await replayDoorFireDesign(readFileSync(bundle, 'utf8'));
    writeEngineeringJson(result, opts.output, true);
    if (result.status !== 'match') process.exitCode = 1;
  }));

program.command('engineering-door-fire-compare <baseline> <candidate>')
  .description('Compare verified GG-12 replay bundles by scoped door')
  .option('-o, --output <file>', 'Write paired results and differences as JSON')
  .action((baseline, candidate, opts) => engineeringAction(async () => {
    const { compareDoorFireReplays } = await import('./engineering/door-fire-comparison.js');
    const report = await compareDoorFireReplays(readFileSync(baseline, 'utf8'), readFileSync(candidate, 'utf8'));
    writeEngineeringJson(report, opts.output, true);
  }));

program.command('engineering-window-airtightness <project> <input>')
  .description('Check reviewed JN-02 window airtightness grade or verify an export update')
  .option('--baseline <project>', 'Compare with a previous BIMDown export and produce update-ledger events')
  .option('-o, --output <file>', 'Write JSON')
  .action((project, input, opts) => engineeringAction(async () => {
    const { captureWindowAirtightnessProject } = await import('./engineering/project-catalog.js');
    const { evaluateWindowAirtightness, verifyWindowAirtightnessUpdate } = await import('./engineering/window-airtightness.js');
    const { rule, scope, acceptance } = JSON.parse(readFileSync(input, 'utf8'));
    const current = await captureWindowAirtightnessProject(project, scope);
    if (opts.baseline) {
      const baseline = await captureWindowAirtightnessProject(opts.baseline, scope);
      const result = verifyWindowAirtightnessUpdate(rule, scope, baseline, current, acceptance);
      writeEngineeringJson(result, opts.output, true);
      if (!result.accepted) process.exitCode = 1;
    } else {
      const result = evaluateWindowAirtightness(rule, scope, current);
      writeEngineeringJson(result, opts.output, true);
      if (result.rows.some(row => row.status === 'fail' || row.status === 'indeterminate')) process.exitCode = 1;
    }
  }));
update.command('window-guard <study> <supplement>')
  .description('Reverify one reviewed window guard record against a frozen study')
  .option('-o, --output <file>', 'Write snapshots, paired results, ledger and rollback target')
  .action((studyFile, supplementFile, options) => engineeringAction(async () => {
    const { verifyWindowGuardUpdate } = await import('./engineering/window-guard-update.js');
    const report = await verifyWindowGuardUpdate(JSON.parse(readFileSync(studyFile, 'utf8')),
      JSON.parse(readFileSync(supplementFile, 'utf8')));
    writeEngineeringJson(report, options.output, true);
    if (!report.accepted) process.exitCode = 1;
  }));
update.command('door-fire-review <baseline> <candidate> <request>')
  .description('Verify a GG-12 data supplement and record acceptance or rejection')
  .option('--ledger <file>', 'Read a previous ledger version')
  .option('-o, --output <file>', 'Write acceptance, paired results, ledger and rollback target')
  .action((baseline, candidate, request, options) => engineeringAction(async () => {
    const { verifyDoorFireReviewUpdate } = await import('./engineering/door-fire-update.js');
    const ledger = options.ledger ? JSON.parse(readFileSync(options.ledger, 'utf8')) : undefined;
    const result = await verifyDoorFireReviewUpdate(readFileSync(baseline, 'utf8'), readFileSync(candidate, 'utf8'),
      JSON.parse(readFileSync(request, 'utf8')), ledger);
    writeEngineeringJson(result, options.output, true);
    if (!result.accepted) process.exitCode = 1;
  }));

update.command('append <event>')
  .option('--ledger <file>', 'Previous ledger version')
  .requiredOption('-o, --output <file>', 'Create a new ledger version')
  .action((event, options) => engineeringAction(async () => {
    const { appendEngineeringUpdate } = await import('./engineering/updates.js');
    const ledger = options.ledger ? JSON.parse(readFileSync(options.ledger, 'utf8')) : { version: 1, events: [] };
    const next = appendEngineeringUpdate(ledger, JSON.parse(readFileSync(event, 'utf8')));
    writeEngineeringJson(next, options.output, true);
  }));
update.command('status <ledger>')
  .action(file => engineeringAction(async () => {
    const { readEngineeringUpdates } = await import('./engineering/updates.js');
    writeEngineeringJson(readEngineeringUpdates(JSON.parse(readFileSync(file, 'utf8'))));
  }));

program
  .command('qto-diagnose <model>')
  .description('Run C2 pre-execution feasibility diagnosis for QTO / BOQ rules against a BIMDown directory or ZIP')
  .requiredOption('-r, --rules <file>', 'Reviewed QTO rule set JSON file')
  .option('-o, --output <file>', 'Write feasibility report JSON to file')
  .action(async (model: string, opts: { rules: string; output?: string }) => {
    const { qtoDiagnoseCommand } = await import('./qto/command.js');
    qtoDiagnoseCommand(model, opts);
  });

program
  .command('qto-run <model>')
  .description('Run verified QTO / BOQ extraction, deduction, conservation checks, and evidence graph generation')
  .requiredOption('-r, --rules <file>', 'Reviewed QTO rule set JSON file')
  .option('-o, --output <file>', 'Write QTO report to file')
  .option('-f, --format <format>', 'Output format: json | markdown | csv', 'json')
  .option('--allow-partial', 'Compute ready/derivable elements even when other elements are blocked')
  .option('--replay-bundle <file>', 'Write a self-contained SHA-256 verified offline replay bundle JSON')
  .action(async (model: string, opts: { rules: string; output?: string; format?: string; allowPartial?: boolean; replayBundle?: string }) => {
    const { qtoRunCommand } = await import('./qto/command.js');
    qtoRunCommand(model, opts);
  });

program
  .command('qto-diff <baseline> <candidate>')
  .description('Compare two QTO / BOQ reports across model revisions or measurement conventions')
  .option('-o, --output <file>', 'Write diff report to file')
  .option('-f, --format <format>', 'Output format: json | markdown', 'json')
  .action(async (baseline: string, candidate: string, opts: { output?: string; format?: string }) => {
    const { qtoDiffCommand } = await import('./qto/command.js');
    qtoDiffCommand(baseline, candidate, opts);
  });

program
  .command('qto-replay <bundle>')
  .description('Verify digests and replay a self-contained QTO offline replay bundle without the source model directory')
  .option('-o, --output <file>', 'Write replay verification JSON to file')
  .action(async (bundle: string, opts: { output?: string }) => {
    const { qtoReplayCommand } = await import('./qto/command.js');
    qtoReplayCommand(bundle, opts);
  });

program
  .command('qto-study <action> <file> [candidate]')
  .description('Run, replay, or compare QTO synthetic benchmark studies (action: run | replay | compare)')
  .option('-o, --output <file>', 'Write study output JSON to file')
  .action(async (action: string, file: string, candidate: string | undefined, opts: { output?: string }) => {
    const { qtoStudyCommand } = await import('./qto/command.js');
    qtoStudyCommand(action, file, candidate, opts);
  });

program.parse();

// ─── helpers ────────────────────────────────────────────

function printTable(columns: string[], rows: Record<string, unknown>[]) {
  if (rows.length === 0) {
    console.log('(empty result)');
    return;
  }

  // Calculate column widths
  const widths = columns.map((c) => c.length);
  for (const row of rows) {
    for (let i = 0; i < columns.length; i++) {
      const val = formatValue(row[columns[i]]);
      widths[i] = Math.max(widths[i], val.length);
    }
  }

  // Header
  const header = columns.map((c, i) => c.padEnd(widths[i])).join(' | ');
  console.log(header);
  console.log(widths.map((w) => '-'.repeat(w)).join('-+-'));

  // Rows
  for (const row of rows) {
    const line = columns
      .map((c, i) => formatValue(row[c]).padEnd(widths[i]))
      .join(' | ');
    console.log(line);
  }

  console.log(`\n(${rows.length} row(s))`);
}

function formatValue(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'bigint') return val.toString();
  return String(val);
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return Number(value);
  return value;
}
