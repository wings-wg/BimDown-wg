import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const editor = join(root, '.bimeditor-local');
const revision = 'f0c2e2386bce098484026ac093c3f30f7b95b3b3';
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: editor, encoding: 'utf8' }).trim();
if (head !== revision) throw new Error(`Expected BimEditor revision ${revision}, found ${head}`);

const src = join(editor, 'app', 'src');
const area = join(src, 'area');
const check = join(src, 'check');
const qto = join(src, 'qto');
mkdirSync(join(area, 'core'), { recursive: true });
mkdirSync(join(check, 'core'), { recursive: true });
mkdirSync(join(check, 'geo'), { recursive: true });
mkdirSync(join(qto, 'core'), { recursive: true });
function copyChanged(from, to) {
  const next = readFileSync(from);
  if (existsSync(to) && readFileSync(to).equals(next)) return;
  writeFileSync(to, next);
}
for (const file of ['AreaWorkspace.tsx', 'AutomaticRooms.tsx', 'RoomAreaEvidence.tsx', 'room-area-evidence.ts',
  'room-area-evidence.test.ts', 'UnitRoomList.tsx', 'CommonRoomAllocations.tsx',
  'unit-list-order.ts', 'unit-list-order.test.ts', 'UnitRoomList.test.tsx',
  'common-room-allocation.ts', 'common-room-allocation.test.ts',
  'ManualRoomAssignment.tsx', 'manual-room-assignment.ts', 'manual-room-assignment.test.ts',
  'area-deletion.ts', 'area-deletion.test.ts', 'project-area-storage.ts', 'project-area-storage.test.ts', 'area.css',
  'ModelQuestionPanel.tsx', 'ModelQuestionSettings.tsx', 'model-qa-evidence.ts', 'model-qa-evidence.test.ts',
  'model-qa-types.ts', 'model-qa.css', 'AreaPalPlan.tsx', 'pal-client.ts', 'pal-intent.ts', 'editor-commands.ts',
  'DevelopmentFeedback.tsx', 'development-request.mts', 'ShanghaiPropertyArea.tsx', 'PropertyBoundaryReview.tsx',
  'property-boundary-review.ts', 'property-boundary-review.test.ts', 'property-room-use.ts', 'PropertyRoomUseReview.tsx',
  'property-building-ledger.ts', 'property-building-ledger.test.ts', 'PropertyBuildingLedger.tsx', 'RevitAreaPlanReview.tsx',
  'PropertyLocalReview.tsx', 'PropertySurveyReview.tsx', 'PropertySpecialUsePanel.tsx', 'PropertyProjectSummaryPanel.tsx',
  'PropertySurveyAttachments.tsx', 'PropertyMeasurementImport.tsx', 'ParcelSurveyAssembly.tsx', 'ParcelAllocationPanel.tsx', 'PropertySurveyHistory.tsx',
  'property-survey-storage.ts', 'property-survey-storage.test.ts'])
  copyChanged(join(root, 'web', 'area', file), join(area, file));
for (const file of ['autoRooms.ts', 'autoRooms.test.ts', 'planDoorAssignment.ts', 'planDoorAssignment.test.ts',
  'unitRoomView.ts', 'unitRoomView.test.ts', 'measurementOutlines.ts', 'measurementOutlines.test.ts', 'modelQaGeometry.ts',
  'floorAssignmentColors.ts', 'floorAssignmentColors.test.ts'])
  copyChanged(join(root, 'web', 'area', file), join(editor, 'editor', 'src', 'state', file));
copyChanged(join(root, 'web', 'area', 'FloorAssignmentOverlay.tsx'), join(editor, 'editor', 'src', 'components', 'FloorAssignmentOverlay.tsx'));
copyChanged(join(root, 'web', 'area', 'folderLoading.test.ts'), join(editor, 'editor', 'src', 'dataSources', 'folderLoading.test.ts'));
for (const file of ['model-qa-server.ts', 'model-qa-server.test.ts', 'pal-library-server.ts', 'development-jobs-server.ts',
  'development-jobs-server.test.ts', 'development-agent.mts'])
  copyChanged(join(root, 'web', 'area', file), join(editor, 'app', file));
for (const file of ['pruneRoomOutlines.ts', 'pruneRoomOutlines.test.ts'])
  copyChanged(join(root, 'web', 'area', file), join(editor, 'editor', 'src', 'utils', file));
for (const file of ['index.ts', 'factor.ts', 'project-input.ts', 'door-assignment.ts'])
  copyChanged(join(root, 'cli', 'src', 'area', file), join(area, 'core', file));
for (const file of ['ModelCheckPanel.tsx', 'DoorFirePreflightPanel.tsx', 'DoorFireDesignPanel.tsx', 'DoorFireReplayPanel.tsx', 'DoorFireReviewEditor.tsx', 'ModelCheckLibrary.tsx', 'RoomClearHeightFields.tsx', 'ProjectClearHeightFields.tsx',
  'clear-height-review.ts', 'clear-height-review.test.ts', 'check-room-model.ts', 'check-import.ts', 'check-import.test.ts', 'check-model.ts', 'check-xlsx.ts',
  'pal-plan.ts', 'pal-readiness.ts', 'pal-candidate-package.ts', 'pal-offline.test.ts', 'pal-offline-fixture.ts', 'tool-evidence.ts', 'tool-review-binding.ts', 'measurement-review.ts', 'measurement-review.test.ts', 'MeasurementReviewFields.tsx', 'door-width.ts', 'door-width-review.ts', 'door-width-review.test.ts', 'DoorWidthReviewFields.tsx', 'space-overlap.ts', 'space-overlap-review.ts', 'space-overlap-review.test.ts', 'SpaceOverlapReviewFields.tsx', 'export-feedback.ts', 'report-comparison.ts', 'check-replay.ts', 'check-replay.test.ts', 'CheckReplayPanel.tsx',
  'storey-height.ts', 'storey-height.test.ts', 'storey-height-review.ts', 'storey-height-review.test.ts', 'StoreyHeightReviewFields.tsx', 'check-run-fingerprint.ts', 'fingerprint.ts', 'check-evidence-fingerprint.ts', 'component-minimum.ts', 'stair-headroom.ts',
  'stair-headroom.test.ts', 'stair-headroom-review.ts', 'stair-headroom-review.test.ts', 'StairHeadroomReviewFields.tsx', 'dwelling-minimum.ts', 'dwelling-minimum-rule.ts', 'dwelling-minimum.test.ts', 'dwelling-review.ts', 'dwelling-review.test.ts', 'DwellingReviewFields.tsx',
  'grouped-count.ts', 'grouped-count-rule.ts', 'grouped-count.test.ts', 'project-review-evidence.ts',
  'grouped-review.ts', 'grouped-review.test.ts', 'GroupedReviewFields.tsx',
  'structural-design-life.ts', 'structural-design-life.test.ts', 'StructuralLifeReviewFields.tsx',
  'conditional-requirement.ts', 'window-sill-protection.ts', 'window-sill-protection.test.ts', 'window-sill-review.ts', 'WindowSillReviewFields.tsx',
  'room-placement.ts', 'room-placement-rule.ts', 'room-placement-review.ts', 'RoomPlacementFields.tsx', 'room-placement.test.ts', 'model-check.css'])
  copyChanged(join(root, 'web', 'check', file), join(check, file));
for (const file of ['index.ts', 'model-catalog.ts', 'project-capabilities.ts', 'feasibility.ts', 'rule-set.ts', 'clear-height.ts', 'decimal.ts', 'dwelling-count.ts', 'inventory-count.ts', 'tool-recipes.ts',
  'reviewed-evidence.ts', 'fingerprint.ts', 'rule-source.ts', 'rule-package.ts', 'conditional-requirement.ts', 'window-sill-protection.ts', 'evidence-graph.ts', 'feasibility-graph.ts', 'execution-plan.ts', 'execution-validation.ts', 'slab-thickness-rule.ts', 'slab-thickness-plan.ts', 'slab-model-candidate.ts', 'door-fire-check.ts', 'door-fire-review-store.ts', 'door-fire-replay.ts', 'door-fire-comparison.ts', 'door-width-rule.ts', 'stair-headroom-rule.ts', 'grouped-count-rule.ts'])
  copyChanged(join(root, 'cli', 'src', 'engineering', file), join(check, 'core', file));
for (const file of ['geojson-to-jsts.ts', 'jsts-exports.ts'])
  copyChanged(join(root, 'cli', 'src', 'geo', file), join(check, 'geo', file));
const doorFirePreflight = readFileSync(join(root, 'cli', 'src', 'engineering', 'door-fire-preflight.ts'), 'utf8')
  .replace("'../utils/csv-text.js'", "'../../area/core/csv-text.js'");
const doorFirePreflightPath = join(check, 'core', 'door-fire-preflight.ts');
if (!existsSync(doorFirePreflightPath) || readFileSync(doorFirePreflightPath, 'utf8') !== doorFirePreflight)
  writeFileSync(doorFirePreflightPath, doorFirePreflight);
const overlap = readFileSync(join(root, 'cli', 'src', 'engineering', 'overlap.ts'), 'utf8')
  .replace("'../area/index.js'", "'../../area/core/index.js'");
const overlapPath = join(check, 'core', 'overlap.ts');
if (!existsSync(overlapPath) || readFileSync(overlapPath, 'utf8') !== overlap) writeFileSync(overlapPath, overlap);
copyChanged(join(root, 'cli', 'src', 'utils', 'csv-text.ts'), join(area, 'core', 'csv-text.ts'));
for (const file of ['room-faces.ts', 'room-ring.ts'])
  copyChanged(join(root, 'cli', 'src', 'build', file), join(area, 'core', file));
copyChanged(join(root, 'cli', 'src', 'build', 'room-ring.ts'), join(editor, 'editor', 'src', 'state', 'room-ring.ts'));
for (const file of ['shanghai-property.ts', 'property-model-evidence.ts', 'property-room-evidence.ts', 'revit-area-plans.ts',
  'tiered-property-allocation.ts', 'local-residential-allocation.ts', 'property-survey-tolerance.ts', 'property-boundary-lengths.ts',
  'property-published-results.ts', 'property-special-use.ts', 'property-project-summary.ts', 'property-floor-coverage.ts',
  'property-balance-comparison.ts', 'property-survey-draft.ts', 'property-survey-attachments.ts', 'property-measurement-import.ts',
  'property-survey-bundle.ts', 'property-survey-history.ts', 'property-survey-replay.ts', 'parcel-allocation.ts', 'parcel-unit-allocation.ts']) {
  const next = readFileSync(join(root, 'cli', 'src', 'area', file), 'utf8')
    .replaceAll("'../engineering/", "'../../check/core/")
    .replaceAll("'../geo/", "'../../check/geo/")
    .replaceAll("'../build/", "'./")
    .replace("'../utils/csv-text.js'", "'./csv-text.js'");
  const dest = join(area, 'core', file);
  if (!existsSync(dest) || readFileSync(dest, 'utf8') !== next) writeFileSync(dest, next);
}
for (const file of ['QtoPanel.tsx', 'qto-browser-adapter.ts', 'qto.css', 'qto-browser.test.ts']) {
  const from = join(root, 'web', 'qto', file);
  if (existsSync(from)) copyChanged(from, join(qto, file));
}
for (const file of ['types.ts', 'rule-schema.ts', 'clause-compiler.ts', 'snapshot-builder.ts', 'quantity-evidence.ts', 'deduction-core.ts', 'slab-deduction.ts', 'quantity-core.ts', 'conservation.ts', 'diagnose.ts', 'execute.ts', 'diff.ts']) {
  const next = readFileSync(join(root, 'cli', 'src', 'qto', file), 'utf8')
    .replaceAll("'../engineering/", "'../../check/core/")
    .replaceAll("'../geo/", "'../../check/geo/")
    .replaceAll("'../utils/csv-text.js'", "'../../area/core/csv-text.js'");
  const dest = join(qto, 'core', file);
  if (!existsSync(dest) || readFileSync(dest, 'utf8') !== next) writeFileSync(dest, next);
}

const qtoDemoRoot = join(root, 'sample_data', 'qto-example', 'model');
const qtoDemoFiles = [
  'project_metadata.json',
  'global/level.csv',
  'types/wall_type.csv',
  'lv-1/wall.csv',
  'lv-1/structure_wall.csv',
  'lv-1/structure_slab.csv',
  'lv-1/structure_slab.geojson',
  'lv-1/structure_column.csv',
  'lv-1/beam.csv',
  'lv-1/door.csv',
  'lv-1/window.csv',
  'lv-1/opening.csv',
  'lv-1/opening.geojson',
  'lv-2/wall.csv',
  'lv-2/door.csv',
  'lv-2/structure_slab.csv',
  'lv-2/structure_slab.geojson',
];
const qtoSampleEntries = qtoDemoFiles
  .filter(rel => existsSync(join(qtoDemoRoot, rel)))
  .map(rel => [rel, readFileSync(join(qtoDemoRoot, rel), 'utf8')]);
const qtoSamplePath = join(qto, 'sample.ts');
const qtoSampleModule = `export const qtoSample = new Map<string, string>(${JSON.stringify(qtoSampleEntries)});\n`;
if (!existsSync(qtoSamplePath) || readFileSync(qtoSamplePath, 'utf8') !== qtoSampleModule) {
  writeFileSync(qtoSamplePath, qtoSampleModule);
}

edit('editor/src/dataSources/zip.ts', [[
  "'.ktx2', '.pdf', '.dxf']);",
  "'.ktx2', '.pdf', '.dxf', '.zip']);",
]]);

const demo = join(root, 'sample_data', 'area-example');
const roomGeometry = JSON.parse(readFileSync(join(demo, 'model', 'lv-1', 'space.geojson'), 'utf8'));
const feature = (id, type, coordinates) => ({ type: 'Feature', properties: { id }, geometry: { type, coordinates } });
for (const [id, x0, x1] of [['sp-102', 10, 13], ['sp-103', -3, 0]]) {
  roomGeometry.features.push(feature(id, 'Polygon', [[[x0, 0], [x1, 0], [x1, 8], [x0, 8], [x0, 0]]]));
}
for (const room of roomGeometry.features) room.properties.boundary_basis = 'wall-centerline';
const sampleWalls = [
  [[0, 0], [0, 8]], [[10, 0], [10, 8]], [[-3, 0], [-3, 8]], [[13, 0], [13, 8]],
  [[-3, 0], [0, 0]], [[0, 0], [10, 0]], [[10, 0], [13, 0]],
  [[-3, 8], [0, 8]], [[0, 8], [10, 8]], [[10, 8], [13, 8]],
];
const sampleEdge = (doorUuid, targetRoomUuid) => ({ doorUuid, targetRoomUuid, relation: 'door_adjacency' });
const sampleFiles = {
  'project_metadata.json': readFileSync(join(demo, 'model', 'project_metadata.json'), 'utf8'),
  'global/level.csv': 'id,name,elevation\nlv-1,示例一层,0\n',
  'lv-1/space.csv': 'id,name,number,x,y\nsp-101,客厅,101,5,4\nsp-102,卧室,102,11.5,4\nsp-103,公共走廊,103,-1.5,4\n',
  'lv-1/space.geojson': JSON.stringify(roomGeometry),
  'lv-1/wall.csv': 'id,thickness\n' + sampleWalls.map((_, i) => `w-${i + 1},0.2`).join('\n'),
  'lv-1/wall.geojson': JSON.stringify({ type: 'FeatureCollection',
    features: sampleWalls.map((line, i) => feature(`w-${i + 1}`, 'LineString', line)) }),
  'lv-1/door.csv': 'id,number,host_id,position,width,height\nd-1,入户门,w-1,4,0.9,2.1\nd-2,户内门,w-2,4,0.9,2.1\n',
  '_IdMap.csv': 'id,uuid,directory\nd-1,demo-entrance,lv-1\nd-2,demo-inner-door,lv-1\n' +
    'sp-101,demo-living,lv-1\nsp-102,demo-bedroom,lv-1\nsp-103,demo-hall,lv-1\n',
  'area_features.json': JSON.stringify({ version: 1, source: 'Synthetic demo', rooms: [
    { id: 'sp-101', uuid: 'demo-living', name: '客厅', phaseUuid: 'demo-phase',
      connections: [sampleEdge('demo-entrance', 'demo-hall'), sampleEdge('demo-inner-door', 'demo-bedroom')] },
    { id: 'sp-102', uuid: 'demo-bedroom', name: '卧室', phaseUuid: 'demo-phase',
      connections: [sampleEdge('demo-inner-door', 'demo-living')] },
    { id: 'sp-103', uuid: 'demo-hall', name: '公共走廊', phaseUuid: 'demo-phase', isCommon: true,
      connections: [sampleEdge('demo-entrance', 'demo-living')] },
  ] }),
  'project-config.json': readFileSync(join(demo, 'project-config.json'), 'utf8'),
};
const samplePath = join(area, 'sample.ts');
const sampleModule = `export const areaSample = new Map<string, string>(${JSON.stringify(Object.entries(sampleFiles))});\n`;
if (!existsSync(samplePath) || readFileSync(samplePath, 'utf8') !== sampleModule)
  writeFileSync(samplePath, sampleModule);

function edit(file, replacements) {
  const path = join(editor, file);
  const original = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  let content = original;
  for (const [before, after] of replacements) {
    if (after ? content.includes(after) : !content.includes(before)) continue;
    if (!content.includes(before)) throw new Error(`Cannot apply area integration to ${file}`);
    content = content.replace(before, after);
  }
  if (content !== original) writeFileSync(path, content);
}

edit('editor/src/annotation/rooms.ts', [
  [` * match the CLI's space.geojson (wall centre lines). The area shown is the
 * net area at the wall faces (geometry/roomArea.ts, the CLI's \`net_area\`);
 * the centre-line area is the gross area (the CLI's \`area\`).`,
   " * match the CLI's space.geojson (wall centre lines). Room labels use the centre-line area."],
  ['/** Net area of a room for tags and labels (memoised per render pass), or null without an outline. */\nexport function roomNetAreaFromCtx',
   '/** Wall-centre-line area for tags and labels, or null without an outline. */\nexport function roomCenterlineAreaFromCtx'],
  ['return ctx.memo<number>(`space-net-area:${space.id}`, () => roomAreasOf(poly, boundaryWallsFromCtx(ctx)).area);',
   'return ctx.memo<number>(`space-centerline-area:${space.id}`, () => polygonArea(poly));'],
]);
edit('editor/src/elements/tag.tsx', [
  ['import { roomNetAreaFromCtx }', 'import { roomCenterlineAreaFromCtx }'],
  ['room ? roomNetAreaFromCtx(host, ctx)', 'room ? roomCenterlineAreaFromCtx(host, ctx)'],
]);
edit('editor/src/elements/space.tsx', [
  ['boundaryWallsFromCtx, redundantRoomsFromCtx, roomAreasOf', 'polygonArea, redundantRoomsFromCtx'],
  ['Net area at the wall faces (polygon rooms)', 'Wall-centre-line area (polygon rooms)'],
  ['roomAreasOf(derived, boundaryWallsFromCtx(ctx)).area', 'polygonArea(derived)'],
  ['roomAreasOf(poly.vertices, boundaryWallsFromCtx(ctx)).area', 'polygonArea(poly.vertices)'],
]);
edit('editor/src/export/annotationExport.ts', [
  ["import { boundaryWalls, redundantRooms, roomPolygon } from '../annotation/rooms.ts';\nimport { roomAreas } from '../geometry/roomArea.ts';",
   "import { boundaryWalls, polygonArea, redundantRooms, roomPolygon } from '../annotation/rooms.ts';"],
  ['roomAreas(poly, walls, metre(unit)).area', 'polygonArea(poly)'],
  ['  metre, draft, add, sub, mul, mid, len, type Lookup,', '  draft, add, sub, mul, mid, len, type Lookup,'],
]);
edit('editor/src/export/drawing/plan.ts', [
  ['formatArea(roomAreas(f.vertices, walls, src.upm).area, src.unit)',
   'formatArea(roomAreas(f.vertices, walls, src.upm).grossArea, src.unit)'],
]);
edit('editor/src/export/drawing/plan.test.ts', [
  ["['客厅', '101', '10.64 m²', '1', 'A']", "['客厅', '101', '12.00 m²', '1', 'A']"],
  ["i.text === '10.64 m²'", "i.text === '12.00 m²'"],
]);
edit('editor/src/schedule/quantities.ts', [
  [` *   - room area / perimeter: net, at the wall faces (geometry/roomArea.ts, the
 *     CLI's \`net_area\`), of the boundary derived from wall centre lines of the
 *     level plus global/ walls (space.geojson); gross_area = the centre-line
 *     area (the CLI's \`area\`)`,
   ' *   - room area and gross_area use wall centre lines; perimeter follows wall faces'],
  ['      q.area = r.area;\n      q.gross_area = r.grossArea;', '      q.area = r.grossArea;\n      q.gross_area = r.grossArea;'],
]);
edit('editor/src/schedule/schedule.test.ts', [
  ['lists rooms on every level: net area / perimeter at the wall faces, centre-line gross area',
   'lists rooms on every level: centre-line area and wall-face perimeter'],
  ['expect(v[0][1]).toBeCloseTo(9.8 * 4.8, 9);', 'expect(v[0][1]).toBeCloseTo(50, 9);'],
  ['expect(v[1][1]).toBeCloseTo(5.8 * 4.8, 9);', 'expect(v[1][1]).toBeCloseTo(30, 9);'],
]);

edit('app/src/EditorView.tsx', [
  ["import { useCallback } from 'react';", "import { useCallback } from 'react';\nimport { AreaWorkspace } from './area/AreaWorkspace.tsx';"],
  ['  EditorShell,\n', ''],
  ['return <EditorShell />;', 'return <AreaWorkspace />;'],
  ['  useLiveProject(projectName);\n  return <AreaWorkspace />;', `  const status = useLiveProject(projectName);
  const { i18n } = useTranslation();
  if (status === 'ready') return <AreaWorkspace />;
  const zh = i18n.language === 'zh';
  return (
    <div className="flex h-full items-center justify-center px-6 text-sm text-[var(--text-secondary)]">
      {status === 'loading'
        ? <p role="status">{zh ? '正在读取项目楼层…' : 'Loading project floors…'}</p>
        : <p role="alert">{zh
          ? '无法读取项目楼层。请返回首页，重新打开含 global/level.csv 的项目目录或压缩包。'
          : 'Could not load the floors. Go back and reopen the project folder or archive containing global/level.csv.'}</p>}
    </div>
  );`],
  ["import { useTranslation } from 'react-i18next';", "import { useTranslation } from 'react-i18next';\nimport { AreaConfigInArchive } from './area/AreaWorkspace.tsx';\nimport { getProjectAreaStore } from './area/project-area-storage.js';"],
  ['  const handleDownloadZip = useCallback(async () => {\n    if (memoryHandle) {\n      await downloadProjectAsZip(memoryHandle.getFiles(), projectName);\n    }\n  }, [memoryHandle, projectName]);', `  const areaStore = getProjectAreaStore(ds);
  const zh = i18n.language === 'zh';
  const saveError = zh
    ? '无法保存项目。请在「面积测算与分摊」中查看保存状态，或下载配置备份。'
    : 'Could not save the project. Check the area panel for details or download a configuration backup.';

  const handleDownloadZip = useCallback(async () => {
    if (!memoryHandle) return;
    try {
      await areaStore.flush();
      await downloadProjectAsZip(memoryHandle.getFiles(), projectName);
    } catch {
      window.alert(saveError);
    }
  }, [areaStore, memoryHandle, projectName, saveError]);

  const handleBack = useCallback(async () => {
    try {
      await areaStore.flush();
    } catch {
      if (!window.confirm(zh ? '面积配置尚未保存，确定返回首页？' : 'The area configuration is unsaved. Return to the home page?')) return;
    }
    onBack();
  }, [areaStore, onBack, zh]);`],
  ['      const handle = await pickDirectory();\n      if (memoryHandle)', '      const handle = await pickDirectory();\n      await areaStore.flush();\n      if (memoryHandle)'],
  ['    } catch {\n      // User cancelled picker\n    }\n  }, [memoryHandle, onDataSourceChange]);', `    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) window.alert(saveError);
    }
  }, [areaStore, memoryHandle, onDataSourceChange, saveError]);`],
  ['            <EditorInner projectName={projectName} />', `            <AreaConfigInArchive.Provider value={Boolean(memoryHandle)}>
              <EditorInner projectName={projectName} />
            </AreaConfigInArchive.Provider>`],
  ['          onClick={onBack}', '          onClick={handleBack}'],
]);
if (!readFileSync(join(editor, 'app/src/App.tsx'), 'utf8').includes('onOpenQtoSample')) {
  edit('app/src/App.tsx', [
    ["import { createLocalDataSource } from 'bimdown-editor';", "import { createLocalDataSource } from 'bimdown-editor';\nimport { areaSample } from './area/sample.ts';"],
    ["import { areaSample } from './area/sample.ts';", "import { areaSample } from './area/sample.ts';\nimport { qtoSample } from './qto/sample.ts';"],
    ["input.accept = '.zip';", "input.accept = '.zip,.bimdown';"],
    ["file.name.replace(/\\.zip$/i", "file.name.replace(/\\.(zip|bimdown)$/i"],
    ['  const handleBack = useCallback(() => {',
      "  const handleOpenAreaSample = useCallback(() => {\n    const mem = createMemoryDataSource(areaSample);\n    setState({ view: 'editor', ds: mem.dataSource, name: '面积测算示例', memoryHandle: mem });\n  }, []);\n\n  const handleBack = useCallback(() => {"],
    ["    setState({ view: 'editor', ds: mem.dataSource, name: '面积测算示例', memoryHandle: mem });\n  }, []);",
      "    setState({ view: 'editor', ds: mem.dataSource, name: '面积测算示例', memoryHandle: mem });\n  }, []);\n\n  const handleOpenQtoSample = useCallback(() => {\n    const mem = createMemoryDataSource(qtoSample);\n    setState({ view: 'editor', ds: mem.dataSource, name: '工程量清单示例', memoryHandle: mem });\n  }, []);"],
    ['      onOpenSample={import.meta.env.DEV ? handleOpenSample : undefined}',
      '      onOpenSample={import.meta.env.DEV ? handleOpenSample : undefined}\n      onOpenAreaSample={handleOpenAreaSample}'],
    ['      onOpenAreaSample={handleOpenAreaSample}',
      '      onOpenAreaSample={handleOpenAreaSample}\n      onOpenQtoSample={handleOpenQtoSample}'],
  ]);
}
if (!readFileSync(join(editor, 'app/src/LandingPage.tsx'), 'utf8').includes('onOpenQtoSample')) {
  edit('app/src/LandingPage.tsx', [
    ["{t('landing.privacy', 'This editor runs entirely in your browser. No data is uploaded.')}",
      "{i18n.language === 'zh' ? '模型在浏览器本地打开。配置语言模型后，提问会发送所需证据。' : 'Open models locally. When a language model is configured, questions send matching evidence.'}"],
    ['  onOpenSample?: () => void;', '  onOpenSample?: () => void;\n  onOpenAreaSample: () => void;'],
    ['  onOpenAreaSample: () => void;', '  onOpenAreaSample: () => void;\n  onOpenQtoSample: () => void;'],
    ['onOpenUrl, onOpenSample }: LandingPageProps', 'onOpenUrl, onOpenSample, onOpenAreaSample }: LandingPageProps'],
    ['onOpenUrl, onOpenSample, onOpenAreaSample }: LandingPageProps', 'onOpenUrl, onOpenSample, onOpenAreaSample, onOpenQtoSample }: LandingPageProps'],
    ['          {onOpenSample && (',
      `          <button type="button" onClick={onOpenAreaSample}
            className="flex items-center gap-3 w-full px-4 py-3 rounded-lg border border-border bg-[var(--card)] hover:bg-[var(--bg-hover)] transition-colors text-left">
            <FileBox size={20} className="text-[var(--color-accent)] shrink-0" />
            <span>{i18n.language === 'zh' ? '打开面积测算样例' : 'Open area allocation sample'}</span>
          </button>
          {onOpenSample && (`],
    [`<span>{i18n.language === 'zh' ? '打开面积测算样例' : 'Open area allocation sample'}</span>
          </button>`,
      `<span>{i18n.language === 'zh' ? '打开面积测算样例' : 'Open area allocation sample'}</span>
          </button>
          <button type="button" onClick={onOpenQtoSample}
            className="flex items-center gap-3 w-full px-4 py-3 rounded-lg border border-border bg-[var(--card)] hover:bg-[var(--bg-hover)] transition-colors text-left">
            <FileBox size={20} className="text-[var(--color-accent)] shrink-0" />
            <span>{i18n.language === 'zh' ? '打开工程量清单样例' : 'Open QTO / BOQ sample'}</span>
          </button>`],
  ]);
}

// Keep imported attributes intact. Use the editor's existing display defaults
// when resolving hosted geometry from empty CSV dimensions.
edit('editor/src/model/parse.ts', [
  ["    const width = parseFloat(line.attrs.width ?? '0.9');",
    `    const importedWidth = parseFloat(line.attrs.width ?? '');
    const displayWidth = parseFloat(defaultAttrsForTable(line.tableName, '').width ?? '0.9');
    const width = Number.isFinite(importedWidth) && importedWidth > 0 ? importedWidth : displayWidth;
    if (!Number.isFinite(position) || !Number.isFinite(width) || width <= 0) continue;`],
]);

// Git for Windows can check a symlink out as a small file containing its target.
const hdr = join(editor, 'app', 'public', 'env.hdr');
const hdrStat = lstatSync(hdr);
if (hdrStat.isFile() && hdrStat.size < 128 &&
    readFileSync(hdr, 'utf8').trim() === '../../editor/public/env.hdr') {
  copyFileSync(join(editor, 'editor', 'public', 'env.hdr'), hdr);
}
edit('editor/src/components/Canvas.tsx', [
  ["import SVGLayers from './SVGLayers.tsx';",
    "import SVGLayers from './SVGLayers.tsx';\nimport { FloorAssignmentOverlay } from './FloorAssignmentOverlay.tsx';"],
  ['        {/* Lightweight overlays', '        <FloorAssignmentOverlay />\n\n        {/* Lightweight overlays'],
  [`    window.addEventListener('bimdown:zoom-fit', onFit);
    return () => window.removeEventListener('bimdown:zoom-fit', onFit);
  }, [applyZoomToFit]);`, `    const onZoomStep = (event: Event) => {
      const direction = (event as CustomEvent<unknown>).detail;
      const el = containerRef.current;
      if (!el || event.defaultPrevented || (direction !== 'in' && direction !== 'out')) return;
      const scale = transformRef.current.scale;
      applyZoomBy(direction === 'in' ? 1.2 : 1 / 1.2, el.clientWidth / 2, el.clientHeight / 2);
      if (transformRef.current.scale !== scale) event.preventDefault();
    };
    window.addEventListener('bimdown:zoom-fit', onFit);
    window.addEventListener('bimdown:zoom-step', onZoomStep);
    return () => {
      window.removeEventListener('bimdown:zoom-fit', onFit);
      window.removeEventListener('bimdown:zoom-step', onZoomStep);
    };
  }, [applyZoomToFit, applyZoomBy, transformRef]);`],
]);
edit('editor/src/three/SceneContent.tsx', [
  ['files="/env.hdr"', 'files="/env.hdr?bimdown-hdr=1"'],
  [`    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);`, `    const onZoomStep = (event: Event) => {
      const direction = (event as CustomEvent<unknown>).detail;
      if (!controls.enabled || !controls.enableZoom || event.defaultPrevented || (direction !== 'in' && direction !== 'out')) return;
      const distance = controls.getDistance();
      if (direction === 'in') controls.dollyIn(1 / 1.2);
      else controls.dollyOut(1 / 1.2);
      if (Math.abs(controls.getDistance() - distance) > 1e-8) event.preventDefault();
    };
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('bimdown:zoom-step', onZoomStep);
    return () => {
      canvas.removeEventListener('wheel', handleWheel);
      window.removeEventListener('bimdown:zoom-step', onZoomStep);
    };`],
  [` * far enough back that every corner is in view. Runs once per opened project
 * (an empty project is framed as soon as it gets content, e.g. the AI's first
 * build) and on the toolbar's zoom-to-fit (`, ` * far enough back that every corner is in view. Refits when the visible floors
 * change and on the toolbar's zoom-to-fit (`],
  [`  useEffect(() => {
    if (fittedFor.current !== modelName && fit()) fittedFor.current = modelName;
  }, [fit, modelName]);`, `  const floorScope = JSON.stringify([modelName, floor3DMode, floor3DMode === 'all' ? null : currentLevel]);
  useEffect(() => {
    if (fittedFor.current !== floorScope && fit()) fittedFor.current = floorScope;
  }, [fit, floorScope]);`],
  [`    if (enabled && bounds) {
      const planes = sectionBoxPlanes(bounds).map(() => new Plane());`, `    const floorPlanes = zRange ? [
      new Plane(new Vector3(0, 1, 0), -zRange[0]),
      new Plane(new Vector3(0, -1, 0), zRange[1]),
    ] : [];

    if (enabled && bounds) {
      const planes = sectionBoxPlanes(bounds).map(() => new Plane());`],
  ['      gl.clippingPlanes = planes;', '      gl.clippingPlanes = [...planes, ...floorPlanes];'],
  [`    if (!zRange) { gl.clippingPlanes = []; return; }
    gl.clippingPlanes = [
      new Plane(new Vector3(0, 1, 0), -zRange[0]),
      new Plane(new Vector3(0, -1, 0), zRange[1]),
    ];`, '    gl.clippingPlanes = floorPlanes;'],
]);
edit('editor/src/three/FloorGroup.tsx', [
  ['    if (doc && currentLevel) levelIds.add(currentLevel);',
    '    if (doc?.levelId === currentLevel) levelIds.add(currentLevel);'],
  ['      if (levelId === currentLevel && doc) {',
    '      if (levelId === currentLevel && doc?.levelId === currentLevel) {'],
  ['  const liveElements = liveDoc?.elements;',
    '  const liveElements = liveDoc?.levelId === currentLevel ? liveDoc.elements : undefined;'],
]);

edit('editor/src/i18n/zh.json', [
  ['  "levels.copySelectionHere":', '  "levels.showOnlyThisFloor": "仅显示该层",\n  "levels.copySelectionHere":'],
]);
edit('editor/src/i18n/en.json', [
  ['  "levels.copySelectionHere":', '  "levels.showOnlyThisFloor": "Show only this floor",\n  "levels.copySelectionHere":'],
]);
edit('editor/src/components/LeftPanel.tsx', [
  ['  x, y, onRename, onDuplicate, onCopyHere, onDelete, onClose,',
    '  x, y, editable, onShowOnly, onShowAll, onRename, onDuplicate, onCopyHere, onDelete, onClose,'],
  ['  x: number; y: number;\n  onRename:',
    '  x: number; y: number;\n  editable: boolean;\n  onShowOnly: () => void;\n  onShowAll?: () => void;\n  onRename:'],
  [`  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', handle);
    return () => window.removeEventListener('mousedown', handle);
  }, [onClose]);`, `  const ref = useRef<HTMLDivElement>(null);
  const itemClass = "flex w-full cursor-pointer items-center gap-2 border-none bg-transparent px-3 py-1.5 text-left text-[11px] hover:bg-accent";

  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', handle);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('mousedown', handle);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [onClose]);`],
  [`      <button
        className="flex w-full cursor-pointer items-center gap-2 border-none bg-transparent px-3 py-1.5 text-left text-[11px] text-foreground hover:bg-accent"
        onClick={() => { onRename(); onClose(); }}
      >
        {t('levels.edit')}…
      </button>
      <button
        className="flex w-full cursor-pointer items-center gap-2 border-none bg-transparent px-3 py-1.5 text-left text-[11px] text-foreground hover:bg-accent"
        data-testid="level-duplicate"
        onClick={() => { onDuplicate(); onClose(); }}
      >
        {t('levels.duplicate')}…
      </button>
      {onCopyHere && (
        <button
          className="flex w-full cursor-pointer items-center gap-2 border-none bg-transparent px-3 py-1.5 text-left text-[11px] text-foreground hover:bg-accent"
          data-testid="level-copy-here"
          onClick={() => { onCopyHere(); onClose(); }}
        >
          {t('levels.copySelectionHere')}
        </button>
      )}
      <button
        className="flex w-full cursor-pointer items-center gap-2 border-none bg-transparent px-3 py-1.5 text-left text-[11px] text-red-400 hover:bg-accent"
        onClick={() => { onDelete(); onClose(); }}
      >
        {t('panel.delete')}
      </button>`, `      <button type="button" className={cn(itemClass, 'text-foreground')} onClick={() => { onShowOnly(); onClose(); }}>
        {t('levels.showOnlyThisFloor')}
      </button>
      {onShowAll && (
        <button type="button" className={cn(itemClass, 'text-foreground')} onClick={() => { onShowAll(); onClose(); }}>
          {t('view.floor.allTitle')}
        </button>
      )}
      {editable && (
        <div className="mt-1 border-t border-border pt-1">
          <button type="button" className={cn(itemClass, 'text-foreground')} onClick={() => { onRename(); onClose(); }}>
            {t('levels.edit')}…
          </button>
          <button type="button" className={cn(itemClass, 'text-foreground')} data-testid="level-duplicate"
            onClick={() => { onDuplicate(); onClose(); }}>
            {t('levels.duplicate')}…
          </button>
          {onCopyHere && (
            <button type="button" className={cn(itemClass, 'text-foreground')} data-testid="level-copy-here"
              onClick={() => { onCopyHere(); onClose(); }}>
              {t('levels.copySelectionHere')}
            </button>
          )}
          <button type="button" className={cn(itemClass, 'text-red-400')} onClick={() => { onDelete(); onClose(); }}>
            {t('panel.delete')}
          </button>
        </div>
      )}`],
  ['  const { activeDiscipline, selectedIds, readonly, project } = editorState;',
    '  const { activeDiscipline, selectedIds, readonly, project, viewMode, floor3DMode } = editorState;'],
  ['              onClick={() => dispatch({ type: \'SET_LEVEL\', levelId: level.id })}',
    `              aria-current={currentLevel === level.id ? 'true' : undefined}
              onClick={() => {
                if (viewMode === '2d') dispatch({ type: 'SET_FLOOR_3D_MODE', mode: 'current' });
                dispatch({ type: 'SET_LEVEL', levelId: level.id });
              }}`],
  ['                if (!readonly) setContextMenu({ x: e.clientX, y: e.clientY, level });',
    '                setContextMenu({ x: e.clientX, y: e.clientY, level });'],
  ['          y={contextMenu.y}\n          onRename=', `          y={contextMenu.y}
          editable={!readonly}
          onShowOnly={() => {
            dispatch({ type: 'SET_FLOOR_3D_MODE', mode: 'current' });
            if (contextMenu.level.id !== currentLevel) dispatch({ type: 'SET_LEVEL', levelId: contextMenu.level.id });
            dispatch({ type: 'SET_VIEW_MODE', mode: '3d' });
          }}
          onShowAll={floor3DMode === 'all' ? undefined : () => {
            dispatch({ type: 'SET_FLOOR_3D_MODE', mode: 'all' });
            dispatch({ type: 'SET_VIEW_MODE', mode: '3d' });
          }}
          onRename=`],
]);
edit('editor/src/components/FloatingToolbar.tsx', [
  ["import { useEditorState, useEditorDispatch } from '../state/EditorContext.tsx';",
    "import { useEditorState, useEditorDispatch } from '../state/EditorContext.tsx';\nimport { requestDelete } from '../state/selectionOps.ts';\nimport { toElementId, toLevelId } from '../model/ids.ts';"],
  ['  const canUndo = state.history.undoStack.length > 0;', `  const canDelete = !state.readonly && !state.groupEdit && state.document?.levelId === state.currentLevel &&
    state.selectedIds.size > 0 && [...state.selectedIds].every(id =>
      (toLevelId(id) === null || toLevelId(id) === state.currentLevel) && state.document?.elements.has(toElementId(id)));
  const canUndo = state.history.undoStack.length > 0;`],
  ['      {/* Undo/Redo */}', `      <button type="button" disabled={!canDelete} onClick={() => requestDelete(state, dispatch)}
        className="flex min-w-11 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border-none bg-transparent px-0.5 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50">
        <span aria-hidden="true" className="text-base leading-none">⌫</span>
        <span className="whitespace-nowrap text-[9px] leading-none">{t('ctx.delete')}</span>
      </button>

      {/* Undo/Redo */}`],
]);
edit('editor/src/exports.ts', [
  ["import './elements/registerAll.ts';", "import './elements/registerAll.ts';\nexport { parseCsv } from './utils/loader.ts';"],
  ["export { parseCsv } from './utils/loader.ts';",
    "export { parseCsv } from './utils/loader.ts';\nexport { automaticRoomName, automaticRoomPatches, previewAutomaticRooms } from './state/autoRooms.ts';"],
  ["export { automaticRoomName, automaticRoomPatches, previewAutomaticRooms } from './state/autoRooms.ts';",
    "export { automaticRoomName, automaticRoomPatches, previewAutomaticRooms } from './state/autoRooms.ts';\nexport { previewPlanDoorAssignment } from './state/planDoorAssignment.ts';"],
  ["export { previewPlanDoorAssignment } from './state/planDoorAssignment.ts';",
    "export { previewPlanDoorAssignment } from './state/planDoorAssignment.ts';\nexport { unitRoomView } from './state/unitRoomView.ts';\nexport { ZOOM_TO_EVENT } from './components/SchedulePanel.tsx';"],
  ["export { ZOOM_TO_EVENT } from './components/SchedulePanel.tsx';",
    "export { ZOOM_TO_EVENT } from './components/SchedulePanel.tsx';\nexport { generateMeasurementOutlines } from './state/measurementOutlines.ts';"],
  ["export { generateMeasurementOutlines } from './state/measurementOutlines.ts';",
    "export { generateMeasurementOutlines } from './state/measurementOutlines.ts';\nexport { describeRoomBoundaries } from './state/modelQaGeometry.ts';"],
  ["export { describeRoomBoundaries } from './state/modelQaGeometry.ts';",
    "export { describeRoomBoundaries } from './state/modelQaGeometry.ts';\nexport { previewFloorDoorAssignments } from './state/planDoorAssignment.ts';"],
  ["export { previewFloorDoorAssignments } from './state/planDoorAssignment.ts';",
    "export { previewFloorDoorAssignments } from './state/planDoorAssignment.ts';\nexport { previewTransferredFloorDoors, stageTransferredDoorMarks } from './state/planDoorAssignment.ts';"],
]);
edit('editor/src/exports.ts', [
  ["export { previewTransferredFloorDoors, stageTransferredDoorMarks } from './state/planDoorAssignment.ts';",
    "export { previewTransferredFloorDoors, stageTransferredDoorMarks } from './state/planDoorAssignment.ts';\nexport { FloorAssignmentPreviewProvider, useFloorAssignmentPreview } from './components/FloorAssignmentOverlay.tsx';\nexport { floorAssignmentColors } from './state/floorAssignmentColors.ts';"],
]);
edit('editor/src/exports.ts', [
  ["export { floorAssignmentColors } from './state/floorAssignmentColors.ts';",
    "export { floorAssignmentColors } from './state/floorAssignmentColors.ts';\nexport { usePropertyBoundaryPreview } from './components/FloorAssignmentOverlay.tsx';"],
  ["export { usePropertyBoundaryPreview } from './components/FloorAssignmentOverlay.tsx';",
    "export { usePropertyBoundaryPreview } from './components/FloorAssignmentOverlay.tsx';\nexport { centerlineRoomMeasurementGeometry } from './state/measurementOutlines.ts';"],
  ["export { centerlineRoomMeasurementGeometry } from './state/measurementOutlines.ts';",
    "export { centerlineRoomMeasurementGeometry } from './state/measurementOutlines.ts';\nexport { inspectRoomMeasurementEvidence, type RoomMeasurementEvidence } from './state/measurementOutlines.ts';"],
]);
edit('app/vite.config.ts', [
  ["import fs from 'fs'", "import fs from 'fs'\nimport { modelQaPlugin } from './model-qa-server.ts'"],
  ['  plugins: [', '  plugins: [\n    modelQaPlugin(),'],
  ["    exclude: ['bimdown-editor'],", `    exclude: ['bimdown-editor'],
    // Avoid a dev-page reload when the lazy 3D canvas first discovers its dependencies.
    include: ['@react-three/drei', '@react-three/fiber', '@react-three/postprocessing', 'three-mesh-bvh', 'three-stdlib'],`],
]);
edit('editor/src/geometry/pickBoundary.ts', [
  ['\nfunction insidePoint(poly: Point[]): Point | null {', '\nexport function insidePoint(poly: Point[]): Point | null {'],
]);

edit('editor/src/model/specColumns.generated.ts', [
  ["'operation', 'hinge_position', 'swing_side', 'type_id'], geojson: [] },\n  door_type:",
    "'operation', 'hinge_position', 'swing_side', 'is_unit_entrance', 'type_id'], geojson: [] },\n  door_type:"],
  ["'pinned', 'x', 'y', 'name'], geojson: ['base_offset'] },\n  stair:",
    "'pinned', 'x', 'y', 'name', 'circulation_use'], geojson: ['base_offset'] },\n  stair:"],
]);
edit('editor/src/components/RightPanel.tsx', [
  ["import { toElementId } from '../model/ids.ts';", "import { toElementId, toLevelId } from '../model/ids.ts';"],
  ['  const handleChange = (key: string, value: string) => {', `  const selectedLevel = toLevelId(firstId);
  const editableCurrentInstance = !readonly && editableSelection && state.document?.levelId === state.currentLevel &&
    (selectedLevel === null || selectedLevel === state.currentLevel);

  const handleChange = (key: string, value: string) => {`],
  ['        <div className="py-0.5">', `        {isSingleSelection && firstData.tableName === 'door' && (
          <fieldset className="mx-3 mb-1 flex gap-3 py-1 text-[11px]" disabled={!editableCurrentInstance}>
            <legend className="text-muted-foreground">{t('prop.entranceRole')}</legend>
            <label className="flex items-center gap-1">
              <input type="radio" name="door-entrance-role" checked={csv.is_unit_entrance !== 'true'}
                onChange={() => handleChange('is_unit_entrance', '')} />
              {t('prop.ordinaryDoor')}
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="door-entrance-role" checked={csv.is_unit_entrance === 'true'}
                onChange={() => handleChange('is_unit_entrance', 'true')} />
              {t('prop.unitEntrance')}
            </label>
          </fieldset>
        )}
        {isSingleSelection && firstData.tableName === 'space' && (
          <label className="mx-3 mb-1 flex items-center justify-between gap-1 py-1 text-[11px]">
            {t('prop.circulationUse')}
            <select className="min-w-0 rounded border border-border bg-background p-1 text-foreground"
              value={csv.circulation_use ?? ''} disabled={!editableCurrentInstance}
              onChange={event => handleChange('circulation_use', event.target.value)}>
              <option value="">{t('prop.useRoomName')}</option>
              <option value="stairwell">{t('prop.stairwell')}</option>
              <option value="elevator_lobby">{t('prop.elevatorLobby')}</option>
              <option value="other">{t('prop.otherRoomUse')}</option>
            </select>
          </label>
        )}
        <div className="py-0.5">`],
]);
edit('editor/src/i18n/zh.json', [
  ['  "levels.copySelectionHere":', `  "prop.entranceRole": "门用途",
  "prop.ordinaryDoor": "普通门",
  "prop.unitEntrance": "入户门",
  "prop.circulationUse": "交通空间用途",
  "prop.useRoomName": "按房间名称",
  "prop.stairwell": "楼梯间",
  "prop.elevatorLobby": "电梯间",
  "prop.otherRoomUse": "其他房间",
  "levels.copySelectionHere":`],
]);
edit('editor/src/i18n/en.json', [
  ['  "levels.copySelectionHere":', `  "prop.entranceRole": "Door use",
  "prop.ordinaryDoor": "Ordinary",
  "prop.unitEntrance": "Dwelling entrance",
  "prop.circulationUse": "Circulation use",
  "prop.useRoomName": "Use room name",
  "prop.stairwell": "Stairwell",
  "prop.elevatorLobby": "Elevator lobby",
  "prop.otherRoomUse": "Other room",
  "levels.copySelectionHere":`],
]);

edit('editor/src/dataSources/fileSystem.ts', [
  [`/** Recursively collect all files under a directory handle, returning relative paths → mtime. */
async function collectFiles(
  dir: FileSystemDirectoryHandle,
  prefix: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();`,
  `async function* walkFiles(
  dir: FileSystemDirectoryHandle,
  prefix: string,
): AsyncGenerator<[string, FileSystemFileHandle]> {`],
  [`      const file = await (entry as FileSystemFileHandle).getFile();
      result.set(path, file.lastModified);
    } else if (entry.kind === 'directory') {
      const sub = await collectFiles(entry as FileSystemDirectoryHandle, path);
      for (const [k, v] of sub) result.set(k, v);
    }
  }
  return result;
}`, `      yield [path, entry as FileSystemFileHandle];
    } else if (entry.kind === 'directory') {
      yield* walkFiles(entry as FileSystemDirectoryHandle, path);
    }
  }
}

/** Read timestamps only for change detection. */
async function collectFiles(dir: FileSystemDirectoryHandle): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  for await (const [path, handle] of walkFiles(dir, '')) {
    try {
      result.set(path, (await handle.getFile()).lastModified);
    } catch (err) {
      if ((err as DOMException)?.name !== 'NotFoundError') throw err;
    }
  }
  return result;
}`],
  [`    async listFiles(): Promise<string[]> {
      try {
        return [...(await collectFiles(dirHandle, '')).keys()];
      } catch {
        return [];
      }
    },`, `    async listFiles(): Promise<string[]> {
      const paths: string[] = [];
      for await (const [path] of walkFiles(dirHandle, '')) paths.push(path);
      return paths;
    },`],
  ["collectFiles(dirHandle, '').then", 'collectFiles(dirHandle).then'],
  ["await collectFiles(dirHandle, '')", 'await collectFiles(dirHandle)'],
]);

edit('editor/src/utils/loader.ts', [
  ["  const text = await fetchIfPresent('global/level.csv');",
    "  const text = await fetchIfPresent('global/level.csv');\n  if (text === null && manifest?.has('global/level.csv')) throw new Error('Could not read global/level.csv');"],
]);
edit('editor/src/utils/persist.ts', [
  ["import type { DataSource } from './dataSource.ts';",
    "import type { DataSource } from './dataSource.ts';\nimport { persistRoomLayer } from './pruneRoomOutlines.ts';"],
  ['    saves.push(write(csvPath, csvContent));', `    if (tableName === 'space') {
      saves.push(persistRoomLayer(ds, levelId, groupElements.map(el => el.id), () => write(csvPath, csvContent)));
    } else {
      saves.push(write(csvPath, csvContent));
    }`],
]);
edit('editor/src/hooks/useLiveProject.ts', [
  ["import { useEffect, useRef } from 'react';", "import { useEffect, useRef, useState } from 'react';"],
  ['export function useLiveProject(model: string): void {', "export function useLiveProject(model: string): 'loading' | 'ready' | 'error' {"],
  ['  const ds = useDataSource();', "  const ds = useDataSource();\n  const [load, setLoad] = useState<{ ds: typeof ds; model: string; status: 'ready' | 'error' }>();"],
  [`      const [project, grids] = await Promise.all([loadProject(ds), loadGrids(ds)]);
      if (active) dispatch({ type: 'SET_PROJECT', model, project, grids });`, `      try {
        const [project, grids] = await Promise.all([loadProject(ds), loadGrids(ds)]);
        if (!active) return;
        dispatch({ type: 'SET_PROJECT', model, project, grids });
        setLoad({ ds, model, status: 'ready' });
      } catch (error) {
        if (!active) return;
        console.error('BimDown project load failed:', error);
        setLoad({ ds, model, status: 'error' });
      }`],
  ['  }, [dispatch, ds, model]);\n}', "  }, [dispatch, ds, model]);\n\n  return load?.ds === ds && load.model === model ? load.status : 'loading';\n}"],
]);

// Keep the live project and its shared editor context on the same module revision.
edit('app/vite.config.ts', [
  ["import { defineConfig } from 'vite'", "import { defineConfig, normalizePath } from 'vite'"],
  ["const sampleDataDir = path.resolve(__dirname, '..', 'sample_data')",
    "const sampleDataDir = path.resolve(__dirname, '..', 'sample_data')\nconst editorSrcDir = path.resolve(__dirname, '../editor/src')"],
  ["      name: 'watch-editor-src',", `      name: 'watch-editor-src',
      handleHotUpdate({ file, server }) {
        if (!normalizePath(file).startsWith(normalizePath(editorSrcDir) + '/')) return;
        server.ws.send({ type: 'full-reload' });
        return [];
      },`],
  ["server.watcher.add(path.resolve(__dirname, '../editor/src'));", 'server.watcher.add(editorSrcDir);'],
]);
