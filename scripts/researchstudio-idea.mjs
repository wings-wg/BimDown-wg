import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const skills = join(root, '.agents', 'skills');
const venv = join(root, '.data', 'researchstudio-idea', 'venv');
const python = process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
const revision = 'd3a476b1263c34fe7e68a741d20d32ff9e0e63da';
const skillFolders = ['idea_spark', 'paper_search', 'scoop_check'];
const ideaEntry = join(skills, 'idea_spark', 'scripts', 'run.py');
const searchEntry = join(skills, 'paper_search', 'scripts', 'search_papers.py');

function run(executable, args) {
  const result = spawnSync(executable, args, {
    cwd: root,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    stdio: 'inherit',
  });
  if (result.error) throw new Error(`Could not run ${executable}: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function missingSkills() {
  return skillFolders.filter(folder => !existsSync(join(skills, folder, 'SKILL.md')));
}

function setup(args) {
  const { values } = parseArgs({ args, options: { python: { type: 'string' }, installer: { type: 'string' } } });
  const missing = missingSkills();
  const codex = process.env.CODEX_HOME || join(homedir(), '.codex');
  const installer = values.installer ? resolve(values.installer)
    : join(codex, 'skills', '.system', 'skill-installer', 'scripts', 'install-skill-from-github.py');
  if (missing.length && !existsSync(installer))
    throw new Error('Codex skill-installer was not found. Pass --installer with the path to install-skill-from-github.py.');

  if (!existsSync(python)) {
    const executable = values.python ? resolve(values.python) : process.platform === 'win32' ? 'python' : 'python3';
    run(executable, ['-m', 'venv', venv]);
  }
  if (missing.length) {
    mkdirSync(skills, { recursive: true });
    run(python, [installer, '--repo', 'microsoft/ResearchStudio', '--ref', revision, '--dest', skills,
      '--path', ...missing.map(folder => `ResearchStudio-Idea/skills/${folder}`)]);
  }
  run(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--no-input',
    'feedparser>=6.0.12', 'openreview-py>=2.2.3', 'beautifulsoup4>=4.13.0',
    'pymupdf>=1.26.0', 'scholarly>=1.7.11', 'requests>=2.31.0']);
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'setup') {
    setup(args);
  } else if (command === 'check' || command === 'paper-search' || command === 'idea-spark') {
    if (!existsSync(python) || missingSkills().length)
      throw new Error('Run npm run research:idea -- setup first.');
    if (command === 'check') {
      run(python, ['-m', 'pip', 'check']);
      run(python, [ideaEntry, 'check_connectors']);
    } else {
      run(python, [command === 'paper-search' ? searchEntry : ideaEntry, ...args]);
    }
  } else {
    console.log('Usage: npm run research:idea -- setup [--python PATH] [--installer PATH] | check | paper-search [args] | idea-spark [args]');
    if (command && command !== '--help') process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
