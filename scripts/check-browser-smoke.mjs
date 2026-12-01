import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../.bimeditor-local/package.json', import.meta.url));
const JSZip = require('jszip');
const { chromium } = await import(process.env.BIMDOWN_PLAYWRIGHT_MODULE || 'playwright');
const dist = resolve(root, '.bimeditor-local/app/dist');
const output = resolve(process.env.BIMDOWN_BROWSER_OUTPUT || resolve(tmpdir(), 'bimdown-check-browser'));
await mkdir(output, { recursive: true });
const source = { document: '公开合成浏览器验收', locator: '合成规则', text: '仅用于软件流程验收的人工配置' };
const base = (id, applicability) => ({ id, version: 'browser-1', reviewed: true, applicability, source: { ...source, locator: id } });
const height = 'space.finished-minimum-clear-height', slab = 'slab.cast-in-place-solid-structural-thickness', door = 'door.effective-clear-width';
const recipes = [height, slab, door].map(concept => ({ concept, operation: 'read', inputs: [concept] }));
recipes.push({ concept: slab, operation: 'difference', inputs: ['slab.structural-top-elevation', 'slab.structural-bottom-elevation'] });
const tools = recipes.map(recipe => ({ id: `pal.${recipe.concept}.${recipe.operation}@1`, version: 1, recipe, status: 'active',
  createdAt: '2026-01-01T00:00:00Z', approvedAt: '2026-01-01T00:00:00Z', origin: { model: 'synthetic-browser-test', clauseId: 'fixture' } }));
const scalar = (id, concept, table, threshold, operation = 'read') => ({ ...base(id, '合成适用范围'), concept, targetTable: table, unit: 'm', operator: '>=', threshold,
  registeredToolId: `pal.${concept}.${operation}@1` });
const rules = [
  { ...base('JT-01', '合成住宅楼层'), concept: 'storey.architectural-height', targetTable: 'level', unit: 'm', operator: '>=', threshold: 3 },
  { ...base('JT-12', '合成四类门'), kind: 'door-clear-width-by-use', thresholds: { entrance: 0.9, habitable: 0.8, kitchen: 0.8, bathroom: 0.7 }, registeredToolId: `pal.${door}.read@1` },
  { ...base('GG-07', '合成步行区域'), kind: 'component-minimum', profile: 'stair-headroom', thresholds: { flight: 2.2, landing: 2 } },
  { ...base('ZT-08', '合成整项目住房'), kind: 'dwelling-count-minimum', profile: 'accessible-dwellings', minimumCount: 1, minimumFraction: { numerator: 1, denominator: 2 } },
  { ...base('GG-02', '合成住宅单元'), kind: 'grouped-count-minimum', profile: 'stretcher-elevators', minimum: 1 },
  { ...base('ZT-09', '合成固定车位'), kind: 'grouped-count-minimum', profile: 'ev-ready-fixed-parking', minimum: 100 },
  { ...base('JT-08', '合成上层卫生间'), kind: 'space-projection-exclusion' },
  scalar('JT-03', height, 'space', 2.2), scalar('JG-03', slab, 'structure_slab', 0.1), scalar('JG-DIFF', slab, 'structure_slab', 0.1, 'difference'),
];
const polygon = (id, x = 0, y = 0) => ({ type: 'Feature', properties: { id, frame: 'synthetic-xy' }, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + 4, y], [x + 4, y + 5], [x, y + 5], [x, y]]] } });
const collection = features => JSON.stringify({ type: 'FeatureCollection', features });
const files = new Map([
  ['project_metadata.json', JSON.stringify({ format_version: '2', units: 'm', project_name: 'Synthetic check browser', project_number: 'BROWSER-P1', engineering_revision: 'browser-model-1' })],
  ['global/level.csv', 'id,name,number,elevation,elevation_basis\nlv-1,F1,1,0,architectural-finish\nlv-2,F2,2,3,architectural-finish'],
  ['lv-1/space.csv', 'id,name,number,x,y\nr-1,下层卧室,101,2,2.5\nr-2,下层其他,102,12,2.5'],
  ['lv-2/space.csv', 'id,name,number,x,y\nr-1,上层卫生间,201,2,2.5'],
  ['lv-1/space.geojson', collection([polygon('r-1'), polygon('r-2', 10)])], ['lv-2/space.geojson', collection([polygon('r-1')])],
  ['lv-1/door.csv', 'id,number,width,height\nd-1,合成户门,1.2,2.1\nd-2,合成居室门,1.2,2.1'],
  ['lv-1/structure_slab.csv', 'id,name,thickness\ns-1,合成楼板,0.3'], ['lv-1/structure_slab.geojson', collection([polygon('s-1')])],
  ['lv-1/stair.csv', 'id,name,width\nst-1,合成宿主楼梯,1.2'],
  ['lv-1/stair_run.csv', 'id,name,host_id\nsr-1,合成梯段,st-1'],
  ['lv-1/stair_landing.csv', 'id,name,host_id\nsl-1,合成平台,st-1'],
]);
const zip = new JSZip(); for (const [path, text] of files) zip.file(path, text);
const fixture = { name: 'synthetic-check.bimdown', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
const ruleFile = { name: 'synthetic-rules.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ rules })) };
const browser = await chromium.launch({ headless: true, ...(process.env.BIMDOWN_CHROMIUM_PATH && { executablePath: process.env.BIMDOWN_CHROMIUM_PATH }) });
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1600, height: 1000 }, locale: 'zh-CN' });
const page = await context.newPage(); const errors = []; const checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.origin !== 'https://bimdown.test') return route.abort();
  if (url.pathname === '/api/bimdown/model-qa/pal/library') return route.fulfill({ json: { tools } });
  if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { configured: false, tools: [] } });
  const file = resolve(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(dist + sep)) return route.abort();
  const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
  try { return await route.fulfill({ body: await readFile(file), contentType: types[extname(file)] || 'application/octet-stream' }); }
  catch { return route.fulfill({ status: 404, body: 'Not found' }); }
});
async function checkpoint(name) { checks.push(name); await page.screenshot({ path: resolve(output, `${String(checks.length).padStart(2, '0')}.png`), fullPage: true }); }
async function downloadJson(button) {
  const downloaded = page.waitForEvent('download'); await button.click(); const result = await downloaded;
  return JSON.parse(await readFile(await result.path(), 'utf8'));
}
try {
  await page.goto('https://bimdown.test/');
  await page.getByRole('button', { name: /Open Local ZIP|打开本地 ZIP/i }).waitFor();
  const chooser = page.waitForEvent('filechooser'); await page.getByRole('button', { name: /Open Local ZIP|打开本地 ZIP/i }).click();
  await (await chooser).setFiles(fixture);
  await page.getByRole('button', { name: '模型核查', exact: true }).click();
  const panel = page.locator('#model-check-panel');
  await panel.getByLabel('上传核查条款文件').setInputFiles(ruleFile);
  await panel.getByRole('heading', { name: '模型核查', exact: true }).waitFor();
  await panel.getByRole('group', { name: 'JT-01 · 建筑层高项目复核', exact: true }).waitFor();
  await checkpoint('synthetic model and ten reviewed rule bindings imported');
  const group = name => panel.getByRole('group', { name, exact: true });
  const select = (scope, name, value) => scope.getByLabel(name, { exact: true }).selectOption(value);
  const fill = (scope, name, value) => scope.getByLabel(name, { exact: true }).fill(value);
  const check = (scope, name) => scope.getByRole('checkbox', { name, exact: true }).check();
  async function save(scope, name, pattern = /已保存/) {
    await scope.getByRole('button', { name, exact: true }).click();
    await scope.getByRole('status').filter({ hasText: pattern }).waitFor();
    assert.equal(await scope.getByRole('alert').count(), 0, await scope.innerText());
  }
  async function refresh(scope, name) { await scope.getByRole('button', { name }).click(); }
  const heightForm = group('JT-01 · 建筑层高项目复核');
  await fill(heightForm, '本楼层适用性及层高取数依据', '合成建筑完成面剖面');
  await save(heightForm, '保存本楼层层高复核');
  await select(heightForm, '建筑层高复核楼层', 'lv-2');
  await select(heightForm, '本楼层层高复核方式', 'excluded');
  await fill(heightForm, '本楼层适用性及层高取数依据', '合成最高标高排除');
  await save(heightForm, '保存本楼层层高复核');
  await select(heightForm, '建筑层高复核楼层', 'lv-1');
  assert.equal(await heightForm.getByLabel('本楼层适用性及层高取数依据').inputValue(), '合成建筑完成面剖面');
  await checkpoint('storey pairing and exclusion saved and restored');

  const doorForm = group('门有效通行净宽复核');
  await refresh(doorForm, /重新读取门证据/);
  const doorKey = JSON.stringify(['lv-1', 'door', 'd-1']);
  await select(doorForm, '复核门', doorKey);
  await select(doorForm, '门净宽条款适用性', 'applies');
  await fill(doorForm, '门适用性依据', '合成户门范围'); await select(doorForm, '复核门用途', 'entrance');
  await fill(doorForm, '有效通行净宽', '899'); await select(doorForm, '门净宽单位', 'mm');
  await fill(doorForm, '复核开启角（度）', '90'); await fill(doorForm, '实际净宽测线编号', '门测线A');
  await fill(doorForm, '门用途与开启状态依据', '合成开启节点'); await fill(doorForm, '净宽量测来源', '合成实测');
  await save(doorForm, '保存本门复核');
  await select(doorForm, '复核门', JSON.stringify(['lv-1', 'door', 'd-2']));
  await select(doorForm, '复核门', doorKey);
  assert.equal(await doorForm.getByLabel('有效通行净宽', { exact: true }).inputValue(), '899');
  await checkpoint('door width and setup saved and restored across selections');

  const stairForm = group('楼梯分部位净空复核');
  await refresh(stairForm, /重新读取楼梯构件证据/);
  await select(stairForm, '复核楼梯构件', JSON.stringify(['lv-1', 'stair_run', 'sr-1']));
  await select(stairForm, '楼梯净空条款适用性', 'applies'); await fill(stairForm, '楼梯适用性依据', '合成梯段范围');
  await fill(stairForm, '最低垂直净高', '2200'); await select(stairForm, '楼梯净高单位', 'mm');
  await fill(stairForm, '最低净高测点编号', '剖面A'); await fill(stairForm, '净高量测来源', '合成净空量测');
  await check(stairForm, '已复核适用步行区域的结构障碍覆盖'); await check(stairForm, '已复核适用步行区域的风管及其他管线障碍覆盖');
  await fill(stairForm, '障碍覆盖复核依据', '合成覆盖剖面'); await save(stairForm, '保存本构件复核');
  await checkpoint('stair boundary height and complete obstruction coverage saved');

  const housing = group('ZT-08 · 整项目无障碍住房复核');
  await refresh(housing, /重新读取住房证据/); await select(housing, '住房配建条款适用性', 'applies');
  await fill(housing, '项目适用性依据', '合成整项目适用'); await fill(housing, '配建依据及采用版本', '合成条件v1');
  await check(housing, '已核对配建依据及以上限值在本项目的适用性');
  await fill(housing, '整项目覆盖范围依据', '合成全项目范围'); await fill(housing, '独立核定住宅总户数', '2');
  await fill(housing, '总户数核定来源', '独立总表');
  await housing.getByText('粘贴逐户清单', { exact: true }).click();
  await fill(housing, '住房清单文本', '幢号\t户号\t无障碍分类\t来源\nA\t101\t是\t合成套型A\nB\t101\t否\t合成套型B');
  await housing.getByRole('button', { name: '将粘贴记录追加为待确认住户', exact: true }).click();
  assert.equal(await housing.getByRole('checkbox', { name: '已复核该户分类', exact: true }).first().isChecked(), false);
  await housing.getByRole('button', { name: '确认全清单中已有分类及来源的住户', exact: true }).click();
  await check(housing, '已核对清单覆盖整项目且与独立核定总户数一致'); await save(housing, '保存整项目住房复核');
  await checkpoint('housing paste stays pending until explicit confirmation and scoped households save');

  for (const parking of [false, true]) {
    const form = group(parking ? 'ZT-09 · 固定车位充电条件清单复核' : 'GG-02 · 担架电梯配置清单复核');
    await refresh(form, /重新读取分组证据/);
    await select(form, parking ? '固定车位充电条件条款适用性' : '担架电梯配置条款适用性', 'applies');
    await fill(form, '分组核查适用性依据', '合成适用性'); await fill(form, '整项目覆盖范围依据', '合成项目范围');
    await fill(form, '独立核定分组总数', '1'); await fill(form, '分组总数来源', '独立分组台账');
    if (!parking) {
      await form.getByRole('button', { name: '添加住宅单元', exact: true }).click();
      await fill(form, '住宅单元所在幢号', 'A'); await fill(form, '住宅单元编号', 'U1');
    }
    const member = parking ? '固定车位' : '电梯';
    await fill(form, `本组独立核定${member}总数`, '1'); await fill(form, '本组成员总数来源', '独立成员清单');
    await form.getByText(`粘贴本组${member}清单`, { exact: true }).click();
    const header = parking ? '作用域\t编号\t已建充电设施\t具备安装预留条件\t配电容量条件\t桥架余量条件\t来源' : '作用域\t编号\t轿厢条件\t井道条件\t开门净宽条件\t来源';
    await fill(form, '本组成员清单文本', header + (parking ? '\nF1\t1\t不满足\t满足\t满足\t满足\t合成预留条件' : '\nA\t1\t满足\t满足\t满足\t合成电梯复核'));
    await form.getByRole('button', { name: '追加为待确认成员', exact: true }).click();
    await form.getByRole('button', { name: '确认本组已有标识及来源的成员记录', exact: true }).click();
    await check(form, '已核对本组完整清单与独立成员总数'); await check(form, '已确认分组清单覆盖整项目并与独立分组总数一致');
    await save(form, `保存${parking ? '固定车位充电条件' : '担架电梯配置'}复核`);
  }
  await checkpoint('elevator and parking profiles save independently with reviewed counts');

  for (const [id, label, numeric] of [['JT-03', '房间完成面最低净高', '2.2'], ['JG-03', '现浇实心楼板结构层厚度', '0.1'], ['JG-DIFF', '现浇实心楼板结构层厚度', null]]) {
    const form = group(`${id} · ${label}复核`); await refresh(form, /重新读取量测证据/);
    await select(form, '复核量测对象', JSON.stringify(['lv-1', id === 'JT-03' ? 'space' : 'structure_slab', id === 'JT-03' ? 'r-1' : 's-1']));
    await select(form, '量测条款适用性', 'applies'); await fill(form, '量测适用性依据', '合成口径及适用性');
    if (numeric) { await fill(form, label, numeric); await fill(form, `${label}复核来源`, '合成量测记录'); }
    else {
      await fill(form, '结构层顶面高程', '100'); await select(form, '结构层顶面高程单位', 'mm'); await fill(form, '结构层顶面高程复核来源', '合成顶高程');
      await fill(form, '结构层底面高程', '0'); await fill(form, '结构层底面高程复核来源', '合成底高程');
      await fill(form, '共同测点及高程基准编号（必填）', '结构测点A');
    }
    await save(form, '保存本对象已复核量测');
  }
  await checkpoint('direct and mixed-unit difference measurement reviews saved');

  const overlap = group('JT-08 · 跨层空间叠合复核'); await refresh(overlap, /重新读取叠合证据/);
  for (const [floor, id, use] of [['lv-1', 'r-1', 'bedroom'], ['lv-1', 'r-2', 'other'], ['lv-2', 'r-1', 'bathroom']]) {
    await select(overlap, '叠合复核房间楼层', floor); await select(overlap, '叠合复核房间', id);
    await select(overlap, '本房间作为上层对象的适用性', floor === 'lv-2' ? 'applies' : 'does-not-apply');
    await fill(overlap, '房间适用性依据', '合成叠合范围'); await select(overlap, '实际房间用途', use);
    await fill(overlap, '房间轮廓坐标基准', 'synthetic-xy'); await fill(overlap, '房间用途及轮廓来源', '合成房间图');
    await check(overlap, '已复核该房间用途、轮廓及坐标基准'); await save(overlap, '保存本房间叠合复核');
  }
  await overlap.getByText('上下层配对与下层清单完整性', { exact: true }).click();
  await select(overlap, '叠合复核上层', 'lv-2'); await select(overlap, '已复核下层', 'lv-1');
  await fill(overlap, '上下层公共平面坐标基准', 'synthetic-xy'); await fill(overlap, '配对及下层完整清单复核来源', '合成上下层完整清单');
  await check(overlap, '已核对上下层关系、公共坐标基准及下层全部房间清单'); await save(overlap, '保存上下层叠合配对');
  await checkpoint('overlap room uses and lower inventory pairing saved separately');

  async function runReport() {
    await panel.getByRole('checkbox', { name: /^我已核对可执行条款/ }).check();
    await panel.getByRole('button', { name: '运行已就绪条款', exact: true }).click();
    await panel.getByRole('heading', { name: '核查结果', exact: true }).waitFor();
    return downloadJson(panel.getByRole('button', { name: '下载核查报告', exact: true }));
  }
  let report = await runReport();
  const find = (data, ruleId, id) => data.results.find(row => row.ruleId === ruleId && (id === undefined || row.object?.id === id));
  for (const [ruleId, id, expected] of [['JT-01', 'lv-1', 'pass'], ['JT-01', 'lv-2', 'not-applicable'], ['JT-12', 'd-1', 'fail'], ['GG-07', 'sr-1', 'pass'], ['ZT-08', undefined, 'pass'], ['GG-02', undefined, 'pass'], ['ZT-09', undefined, 'pass'], ['JT-03', 'r-1', 'pass'], ['JG-03', 's-1', 'pass'], ['JG-DIFF', 's-1', 'pass'], ['JT-08', 'r-1', 'not-applicable']]) {
    assert.equal(find(report, ruleId, id)?.status, expected, JSON.stringify({ ruleId, id, report: report.results }, null, 2));
  }
  assert.equal(report.results.find(row => row.ruleId === 'JT-08' && row.object?.scope === 'lv-2')?.status, 'fail');
  await checkpoint('ten-rule report preserves passes, failures, exclusions and missing-evidence results');
  await refresh(doorForm, /重新读取门证据/); await select(doorForm, '复核门', doorKey);
  await fill(doorForm, '有效通行净宽', '900'); await save(doorForm, '保存本门复核'); report = await runReport();
  assert.equal(find(report, 'JT-12', 'd-1').status, 'pass');
  await checkpoint('door boundary update reruns from fail to pass');
  await panel.getByText('离线复算包', { exact: true }).click();
  const packet = await downloadJson(panel.getByRole('button', { name: '下载本次离线复算包', exact: true }));
  await panel.getByLabel('导入并复算快照').setInputFiles({ name: 'captured-replay.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(packet)) });
  await panel.getByText('快照复算与原报告指纹一致。', { exact: true }).waitFor();
  const replayed = await downloadJson(panel.getByRole('button', { name: '下载快照复算结果', exact: true }));
  assert.equal(replayed.status, 'match'); assert.equal(replayed.report.modelVersion, report.modelVersion);
  await checkpoint('captured snapshot replays in browser and matches complete report');
  assert.equal(errors.length, 0, errors.join('\n'));
  await writeFile(resolve(output, 'model-check-report.json'), JSON.stringify(report, null, 2));
  await writeFile(resolve(output, 'replay.json'), JSON.stringify(packet));
  await writeFile(resolve(output, 'result.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(JSON.stringify({ output, checks, errors }));
} catch (error) {
  await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true }).catch(() => {});
  await writeFile(resolve(output, 'failure.txt'), String(error) + '\n' + await page.locator('body').innerText().catch(() => '') + '\n' + errors.join('\n'));
  throw error;
} finally { await context.close(); await browser.close(); }
