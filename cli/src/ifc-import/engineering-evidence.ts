import * as W from 'web-ifc';
import type { ImportContext, OutEl } from './context.js';
import type { EmitOptions } from './emit.js';
import { enumValue, str, num } from './model.js';
import { layerSet } from './materials.js';

const PLANAR_FRAME = 'ifc-import-xy';
const MATERIAL_TABLES = new Set(['wall', 'curtain_wall', 'structure_wall', 'slab', 'structure_slab',
  'roof', 'column', 'structure_column', 'beam', 'brace', 'foundation']);

export function emitEngineeringEvidence(
  ctx: ImportContext, options: EmitOptions, modelRevision: string, files: Record<string, string>,
): void {
  const { model } = ctx;
  const sourceObject = (expressId: number) => ({
    expressId, globalId: str(model.line(expressId)?.GlobalId), ifcClass: model.className(expressId),
  });
  const object = (element: OutEl) => ({ scope: ctx.directoryOf(element), table: element.table, id: element.id });
  const project = model.line(model.idsOfType(W.IFCPROJECT)[0]);
  const units = model.refs(model.ref(project?.UnitsInContext)?.Units);
  function measure(raw: unknown, explicit: unknown, dimension: 1 | 2 | 3) {
    const kind = ['','LENGTHUNIT','AREAUNIT','VOLUMEUNIT'][dimension];
    const choices = explicit ? [model.ref(explicit)] : units.filter(unit => enumValue(unit.UnitType) === kind);
    const unit = choices[0];
    const value = num(raw);
    if (choices.length !== 1 || value === null || value < 0 || !unit || enumValue(unit.UnitType) !== kind ||
        enumValue(unit.Name) !== ['', 'METRE', 'SQUARE_METRE', 'CUBIC_METRE'][dimension]) return;
    const prefix = enumValue(unit.Prefix);
    const scale = prefix ? new Map([['MILLI', .001], ['CENTI', .01], ['DECI', .1], ['KILO', 1000]]).get(prefix) : 1;
    if (scale && Number.isFinite(value * scale ** dimension)) return value * scale ** dimension;
  }
  function quantities(el: OutEl) {
    const sets = (model.psets.get(el.src) ?? []).map(id => model.line(id)).filter(Boolean);
    const props = sets.flatMap(set => model.refs(set.HasProperties));
    function field(name: string, dimension?: 1 | 2) {
      const matches = props.filter(p => str(p.Name) === 'BIMDown_' + name);
      if (matches.length !== 1) return;
      const p = matches[0];
      const type = p.NominalValue?.name?.toUpperCase();
      if (!dimension) return ['IFCTEXT', 'IFCLABEL', 'IFCIDENTIFIER'].includes(type) ? str(p.NominalValue)?.trim() : undefined;
      if (type === (dimension === 1 ? 'IFCLENGTHMEASURE' : 'IFCAREAMEASURE'))
        return measure(p.NominalValue, p.Unit, dimension);
    }
    function angle() {
      const matches = props.filter(p => str(p.Name) === 'BIMDown_DoorMeasuredOpeningAngle');
      if (matches.length !== 1 || matches[0].NominalValue?.name !== 'IFCPLANEANGLEMEASURE') return;
      const p = matches[0];
      const choices = p.Unit ? [model.ref(p.Unit)] : units.filter(u => enumValue(u.UnitType) === 'PLANEANGLEUNIT');
      const unit = choices[0];
      const value = num(p.NominalValue);
      if (choices.length !== 1 || value === null || enumValue(unit?.UnitType) !== 'PLANEANGLEUNIT') return;
      if (enumValue(unit.Name) === 'RADIAN' && !unit.Prefix) return value * 180 / Math.PI;
      const factor = model.ref(unit.ConversionFactor);
      const radians = model.ref(factor?.UnitComponent);
      const scale = num(factor?.ValueComponent);
      if (enumValue(radians?.Name) === 'RADIAN' && !radians.Prefix && scale && scale > 0)
        return value * scale * 180 / Math.PI;
    }
    const text = (key: string) => field(key) as string | undefined;
    const length = (key: string) => field(key, 1) as number | undefined;
    if (el.table === 'space') {
      const finish = (key: string) => {
        const matches = model.ownSingleProperties(el.src, 'Pset_SpaceCoveringRequirements', key);
        return matches.length === 1 && typeof matches[0].value === 'string' ? matches[0].value.trim() : undefined;
      };
      return { openingInventory: text('RoomOpeningInventory'), floorFinish: text('FloorFinish') ?? finish('FloorCovering'), baseFinish: text('BaseFinish') ?? finish('SkirtingBoard'),
        wallFinish: text('WallFinish') ?? finish('WallCovering'), ceilingFinish: text('CeilingFinish') ?? finish('CeilingCovering'),
        finishHeightM: length('RoomFinishHeight'), finishHeightSource: text('RoomFinishHeightSource'),
        roomClearHeightSample: { status: 'unreviewed', ownerExpressId: el.src, minimumHeightM: length('RoomMinimumFinishedClearHeight'),
          usableAreaM2: field('RoomUsableArea', 2), lowAreaM2: field('RoomLowClearanceArea', 2),
          belowHeightMetres: length('RoomLowClearanceThreshold'), boundaryRef: text('RoomClearHeightBoundary'),
          sourceReference: text('RoomClearHeightSource') } };
    }
    if (el.table === 'door' || el.table === 'window')
      return {
        doorClearWidthSample: el.table === 'door' && text('DoorClearWidthSource') ? {
          status: 'unreviewed', ownerExpressId: el.src, widthM: length('DoorEffectiveClearWidth'),
          openingAngleDeg: angle(), measurementLine: text('DoorClearWidthLine'), sourceReference: text('DoorClearWidthSource'),
        } : undefined,
        windowSillClearanceSample: el.table === 'window' && text('WindowSillSource') ? {
          status: 'unreviewed', ownerExpressId: el.src, heightM: length('WindowSillClearHeight'),
          measurementBasis: text('WindowSillBasis'), measurementLocation: text('WindowSillLocation'),
          sourceReference: text('WindowSillSource'),
        } : undefined,
        deductionWidthM: length('DeductionWidth'), deductionHeightM: length('DeductionHeight'), deductionSource: text('DeductionSource') };
    const type = model.typeOf.get(el.src);
    const material = model.material.get(el.src) ?? (type && model.material.get(type));
    const materials = material && model.className(material) === 'IfcMaterial' ? [str(model.line(material)?.Name)] : [];
    if (el.table === 'mep_node') return { materials, specification: text('Specification'), connection: text('Connection'),
      pressureClass: text('PressureClass'), system: el.attrs.system_type, subType: text('AccessoryKind') ?? el.attrs.kind ?? el.attrs.fitting ?? model.className(el.src) };
    if (!materials.length) {
      const layers = layerSet(model, el.src)?.layers ?? [];
      for (const layer of layers) if (layer.name && !materials.includes(layer.name)) materials.push(layer.name);
    }
    const base = sets.filter(set => /^(BaseQuantities|Qto_\w+BaseQuantities)$/.test(str(set.Name) ?? ''));
    function quantity(name: string, dimension: 2 | 3) {
      const matches = base.flatMap(set => model.refs(set.Quantities)).filter(q => str(q.Name) === name);
      if (matches.length !== 1) return;
      const q = matches[0];
      const value = measure(dimension === 2 ? q.AreaValue : q.VolumeValue, q.Unit, dimension);
      if (value !== undefined) return { value, unit: dimension === 2 ? 'm2' : 'm3', source: 'IfcElementQuantity.' + name + '#' + q.expressID };
    }
    const external = model.ownSingleProperties(el.src, 'Pset_WallCommon', 'IsExternal');
    const flag = external.length === 1 && external[0].type === 'IFCBOOLEAN' ? external[0].value : undefined;
    const areaName = el.table.includes('wall') ? 'NetSideArea' : el.table.includes('slab') ? 'NetArea' : 'NetSurfaceArea';
    return { type: type ? str(model.line(type)?.Name) : undefined, materials, zone: text('Zone'), pour: text('Pour'),
      function: typeof flag === 'boolean' ? (flag ? 'exterior' : 'interior') : undefined,
      area: quantity(areaName, 2), volume: quantity('NetVolume', 3) };
  }
  const observations = [];
  const storeys = new Map<number, number[]>();
  for (const [id, index] of ctx.storeyLevel) {
    const ids = storeys.get(index) ?? [];
    ids.push(id);
    storeys.set(index, ids);
  }
  const buildingOf = (storeyId: number): number | null => {
    let cur: number | undefined = storeyId;
    const visited = new Set<number>();
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const parent = model.parent.get(cur);
      if (parent === undefined) return null;
      if (model.className(parent) === 'IfcBuilding') return parent;
      cur = parent;
    }
    return null;
  };
  for (const [index, level] of ctx.levels.entries()) {
    const ids = storeys.get(index) ?? [];
    const buildings = new Set(ids.map(buildingOf).filter((id): id is number => id !== null));
    const buildingIfcObject = buildings.size === 1 ? sourceObject([...buildings][0]) : null;
    const buildingAmbiguous = buildings.size > 1;
    observations.push({
      object: { scope: 'global', table: 'level', id: level.id },
      ifcSourceObjects: ids.map(sourceObject),
      modelFacts: {
        source: ids.length ? 'IfcBuildingStorey placement or Elevation' : 'Generated default import level',
        exportedElevationM: level.elevation,
        candidateLowerLevelId: ctx.levels[index - 1]?.id ?? null,
        candidateUpperLevelId: ctx.levels[index + 1]?.id ?? null,
        ...(buildingIfcObject ? { buildingIfcObject } : {}),
        ...(buildingAmbiguous ? { buildingAmbiguous: true } : {}),
      },
      reviewRequired: ['Confirm storey grouping, the elevation datum and the real adjacent storey.'],
    });
  }

  const wallIds = new Set(ctx.out.filter(el => el.src && ['wall', 'structure_wall', 'curtain_wall'].includes(el.table)).map(el => el.src));
  const spaceWallBoundaries = new Map<number, Set<number>>();
  const spaceSet = new Set(options.spaceRefs.map(room => room.el.src));
  if (spaceSet.size && wallIds.size) {
    for (const relation of model.idsOfType(W.IFCRELSPACEBOUNDARY, true)) {
      const line = model.line(relation);
      const element = line?.RelatedBuildingElement?.value;
      const space = line?.RelatingSpace?.value;
      if (typeof element !== 'number' || !wallIds.has(element) || typeof space !== 'number' ||
          !spaceSet.has(space) || enumValue(line.PhysicalOrVirtualBoundary) === 'VIRTUAL') continue;
      const walls = spaceWallBoundaries.get(space) ?? new Set<number>();
      walls.add(element);
      spaceWallBoundaries.set(space, walls);
    }
  }

  const footprints = new Map<string, unknown[]>();
  const rooms = new Map(options.spaceRefs.map(room => [room.el.src, room.el]));
  for (const room of options.spaceRefs) {
    const ref = object(room.el);
    const { roomClearHeightSample, ...qto } = quantities(room.el);
    const features = footprints.get(ref.scope) ?? [];
    const boundaryBasis = 'ifc-space-footprint';
    const coordinates = [room.outline.outer, ...room.outline.holes].map(ring => {
      const points = ring.map(({ x, y }) => [x, y]);
      const first = points[0], last = points[points.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) points.push(first);
      return points;
    });
    features.push({
      type: 'Feature',
      properties: { id: ref.id, frame: PLANAR_FRAME, boundary_basis: boundaryBasis, boundary_approximation: room.method },
      geometry: { type: 'Polygon', coordinates },
    });
    footprints.set(ref.scope, features);
    const boundaryIfcExpressIds = [...(spaceWallBoundaries.get(room.el.src) ?? [])].sort((a, b) => a - b);
    observations.push({
      object: ref, qto, ifcSourceObjects: [sourceObject(room.el.src)],
      modelFacts: {
        roomClearHeightSample: roomClearHeightSample?.sourceReference ? roomClearHeightSample : undefined,
        source: 'IfcSpace geometry (largest planar component)',
        name: room.el.attrs.name, number: room.el.attrs.number, ifcFootprintAreaM2: room.ifcArea,
        footprintPath: `underlays/ifc/${ref.scope}/space.geojson`, boundaryBasis,
        ...(boundaryIfcExpressIds.length ? { boundaryIfcExpressIds } : {}),
      },
      reviewRequired: ['Confirm room use, measurement boundary and completeness of the IFC space footprint.'],
    });
  }
  for (const [scope, features] of footprints) {
    const content = JSON.stringify({ type: 'FeatureCollection', features }) + '\n';
    files[`${scope}/space.geojson`] = content;
    files[`underlays/ifc/${scope}/space.geojson`] = content;
  }

  for (const element of ctx.out) {
    if (!element.src && element.table === 'mep_node') {
      observations.push({ object: object(element), ifcSourceObjects: [], qto: { synthetic: true },
        modelFacts: { source: 'Generated network junction' }, reviewRequired: [] });
    }
    if (element.src && element.table === 'mep_node') observations.push({
      object: object(element), ifcSourceObjects: [sourceObject(element.src)], qto: quantities(element),
      modelFacts: { source: 'IFC physical fitting or accessory' }, reviewRequired: [],
    });
    if (!element.src || !MATERIAL_TABLES.has(element.table)) continue;
    const typeId = model.typeOf.get(element.src);
    const occurrenceMaterial = model.material.get(element.src);
    const typeMaterial = typeId ? model.material.get(typeId) : undefined;
    const layers = layerSet(model, element.src);
    observations.push({
      object: object(element), ifcSourceObjects: [sourceObject(element.src)], qto: quantities(element),
      modelFacts: {
        source: 'IFC material associations and converted geometry',
        typeName: typeId ? str(model.line(typeId)?.Name) : null,
        typeIfcObject: typeId ? sourceObject(typeId) : null,
        nominalThicknessM: typeof element.attrs.thickness === 'number' ? element.attrs.thickness : null,
        ifcMaterial: {
          occurrence: occurrenceMaterial ? sourceObject(occurrenceMaterial) : null,
          type: typeMaterial ? sourceObject(typeMaterial) : null,
          layerSet: layers ? { expressId: layers.setId,
            layers: layers.layers.map(({ name, thickness }) => ({ name, typeLayerWidthM: thickness })) } : null,
        },
      },
      reviewRequired: ['Confirm structural material, effective structural thickness and design specifications independently.'],
    });
  }

  const boundaries = new Map<number, { space: number; relation: number }[]>();
  const hosted = ctx.out.filter(el => el.src && (el.table === 'door' || el.table === 'window'));
  const boundarySources = new Set(hosted
    .flatMap(el => [el.src, model.fillOf.get(el.src)]));
  if (boundarySources.size) {
    for (const relation of model.idsOfType(W.IFCRELSPACEBOUNDARY, true)) {
      const line = model.line(relation);
      const host = line?.RelatedBuildingElement?.value;
      const space = line?.RelatingSpace?.value;
      if (typeof host !== 'number' || !boundarySources.has(host) || typeof space !== 'number' ||
          model.className(space) !== 'IfcSpace' || enumValue(line.PhysicalOrVirtualBoundary) === 'VIRTUAL') continue;
      const entries = boundaries.get(host) ?? [];
      entries.push({ space, relation });
      boundaries.set(host, entries);
    }
  }

  for (const element of hosted) {
    const line = model.line(element.src);
    const typeId = model.typeOf.get(element.src);
    const opening = model.fillOf.get(element.src);
    const host = opening === undefined ? undefined : model.voids.get(opening);
    const facts = {
      source: 'IFC OverallWidth/OverallHeight, type and opening relationships',
      typeName: typeId ? str(model.line(typeId)?.Name) : null,
      typeIfcObject: typeId ? sourceObject(typeId) : null,
      hostIfcObject: host ? sourceObject(host) : null,
      nominalWidthM: model.len(line?.OverallWidth),
      nominalHeightM: model.len(line?.OverallHeight),
      operation: element.attrs.operation,
    };
    const adjacent = [...(boundaries.get(element.src) ?? []), ...(boundaries.get(opening ?? 0) ?? [])];
    const adjacentSpaces = Array.from(new Set(adjacent.map(entry => entry.space)), space => {
      const room = rooms.get(space);
      return {
        status: room ? 'bound' : 'not-exported', object: room ? object(room) : null,
        ifcSourceObject: sourceObject(space),
        boundaryExpressIds: adjacent.filter(entry => entry.space === space).map(entry => entry.relation),
      };
    });
    const { doorClearWidthSample, windowSillClearanceSample, ...openingFacts } = quantities(element);
    const qto = { ...openingFacts, adjacentSpaces };
    let specificFacts;
    if (element.table === 'door') {
      const fireRating = property('Pset_DoorCommon', 'FireRating', 'IFCLABEL');
      const selfClosing = property('Pset_DoorCommon', 'SelfClosing', 'IFCBOOLEAN');
      specificFacts = {
        doorFireProtection: { fireRating, selfClosing },
        doorRoomRelation: {
          source: 'IfcRelSpaceBoundary on the door or its filling opening',
          status: adjacentSpaces.length ? 'unreviewed' : 'no-space-boundary',
          adjacentSpaces,
        },
      };
    } else {
      specificFacts = {
        windowFireRating: property('Pset_WindowCommon', 'FireRating', 'IFCLABEL'),
        ifcOpeningPlacement: {
          status: 'unreviewed', source: 'Current hosted window row; base_offset relative to the host base level',
          hostBaseOffsetM: element.attrs.base_offset ?? null,
        },
      };
    }
    observations.push({
      object: object(element), qto, ifcSourceObjects: [sourceObject(element.src)], modelFacts: { ...facts, ...specificFacts, doorClearWidthSample, windowSillClearanceSample },
      reviewRequired: ['Confirm applicability and the engineering measurement basis independently of the modeled dimensions.'],
    });

    function property(setName: string, propertyName: string, expectedType: 'IFCLABEL' | 'IFCBOOLEAN') {
      function read(owner: number) {
        const matches = model.ownSingleProperties(owner, setName, propertyName);
        const ids = matches.map(match => match.expressId);
        const match = matches[0];
        const usable = match?.type?.toUpperCase() === expectedType && (expectedType === 'IFCBOOLEAN'
          ? typeof match.value === 'boolean' : typeof match.value === 'string' && match.value.trim() !== '');
        const status = matches.length > 1 ? 'invalid' : match?.value == null ? 'missing' : usable ? 'observed' : 'invalid';
        return { status, ownerIfcObject: sourceObject(owner), propertyExpressIds: ids,
          value: status === 'observed' ? match.value : null };
      }
      const instance = read(element.src);
      const type = typeId ? read(typeId) : null;
      const normalize = (value: string | number | boolean | null) => typeof value === 'string' ? value.trim() : value;
      return { source: `${setName}.${propertyName}`, instance, type,
        conflict: instance.value != null && type?.value != null && normalize(instance.value) !== normalize(type.value) };
    }
  }

  files['engineering_evidence.json'] = JSON.stringify({
    version: 1, modelRevision, planarFrame: PLANAR_FRAME,
    ifcSource: { schema: model.schema, translationAppliedM: { x: -(options.offset?.x ?? 0), y: -(options.offset?.y ?? 0) } },
    ifcSpaceExport: { sourceSpaces: options.sourceSpaceCount, csvRows: rooms.size, footprints: rooms.size },
    measurements: [], applicability: [], observations,
  }, null, 2) + '\n';
}
