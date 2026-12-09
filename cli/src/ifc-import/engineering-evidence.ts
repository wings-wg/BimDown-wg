import * as W from 'web-ifc';
import type { ImportContext, OutEl } from './context.js';
import type { EmitOptions } from './emit.js';
import { enumValue, str } from './model.js';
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
  const observations = [];
  const storeys = new Map<number, number[]>();
  for (const [id, index] of ctx.storeyLevel) {
    const ids = storeys.get(index) ?? [];
    ids.push(id);
    storeys.set(index, ids);
  }
  for (const [index, level] of ctx.levels.entries()) {
    const ids = storeys.get(index) ?? [];
    observations.push({
      object: { scope: 'global', table: 'level', id: level.id },
      ifcSourceObjects: ids.map(sourceObject),
      modelFacts: {
        source: ids.length ? 'IfcBuildingStorey placement or Elevation' : 'Generated default import level',
        exportedElevationM: level.elevation,
        candidateLowerLevelId: ctx.levels[index - 1]?.id ?? null,
        candidateUpperLevelId: ctx.levels[index + 1]?.id ?? null,
      },
      reviewRequired: ['Confirm storey grouping, the elevation datum and the real adjacent storey.'],
    });
  }

  const footprints = new Map<string, unknown[]>();
  const rooms = new Map(options.spaceRefs.map(room => [room.el.src, room.el]));
  for (const room of options.spaceRefs) {
    const ref = object(room.el);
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
    observations.push({
      object: ref, ifcSourceObjects: [sourceObject(room.el.src)],
      modelFacts: {
        source: 'IfcSpace geometry (largest planar component)',
        name: room.el.attrs.name, number: room.el.attrs.number, ifcFootprintAreaM2: room.ifcArea,
        footprintPath: `underlays/ifc/${ref.scope}/space.geojson`, boundaryBasis,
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
    if (!element.src || !MATERIAL_TABLES.has(element.table)) continue;
    const typeId = model.typeOf.get(element.src);
    const occurrenceMaterial = model.material.get(element.src);
    const typeMaterial = typeId ? model.material.get(typeId) : undefined;
    const layers = layerSet(model, element.src);
    observations.push({
      object: object(element), ifcSourceObjects: [sourceObject(element.src)],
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
  const doorSources = new Set(hosted.filter(el => el.table === 'door')
    .flatMap(el => [el.src, model.fillOf.get(el.src)]));
  if (doorSources.size) {
    for (const relation of model.idsOfType(W.IFCRELSPACEBOUNDARY, true)) {
      const line = model.line(relation);
      const host = line?.RelatedBuildingElement?.value;
      const space = line?.RelatingSpace?.value;
      if (typeof host !== 'number' || !doorSources.has(host) || typeof space !== 'number' ||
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
    let specificFacts;
    if (element.table === 'door') {
      const fireRating = property('Pset_DoorCommon', 'FireRating', 'IFCLABEL');
      const selfClosing = property('Pset_DoorCommon', 'SelfClosing', 'IFCBOOLEAN');
      const adjacent = [...(boundaries.get(element.src) ?? []), ...(boundaries.get(opening ?? 0) ?? [])];
      const adjacentSpaces = Array.from(new Set(adjacent.map(entry => entry.space)), space => {
        const room = rooms.get(space);
        return {
          status: room ? 'bound' : 'not-exported', object: room ? object(room) : null,
          ifcSourceObject: sourceObject(space),
          boundaryExpressIds: adjacent.filter(entry => entry.space === space).map(entry => entry.relation),
        };
      });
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
      object: object(element), ifcSourceObjects: [sourceObject(element.src)], modelFacts: { ...facts, ...specificFacts },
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
