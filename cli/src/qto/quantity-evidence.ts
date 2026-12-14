import type { QtoElementRecord, QtoOpeningRecord, SourcedNumber } from './types.js';

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
function reference(value: unknown) {
  const { scope, table, id } = fields(value);
  if ([scope, table, id].every(part => typeof part === 'string' && part && !part.includes('/')))
    return `${scope}/${table}/${id}`;
}

function observed(raw: unknown, unit: 'm2' | 'm3', path: string): SourcedNumber | undefined {
  const { value, source, unit: actual } = fields(raw);
  if (unit === actual && typeof value === 'number' && Number.isFinite(value) && value >= 0 && text(source))
    return { value, unit, provenance: 'observed', sourceRef: path + ':' + source };
}

function adjacentRooms(q: Fields) {
  if (Array.isArray(q.adjacentSpaces)) return q.adjacentSpaces;
  const phases = fields(q.roomRelation).phases;
  if (!Array.isArray(phases) || !phases.length) return [];
  const pairs = phases.map(phase => [fields(phase).from, fields(phase).to]);
  const key = (pair: unknown[]) => JSON.stringify(pair.map(side => reference(fields(side).object) ?? fields(side).status));
  return pairs.every(pair => key(pair) === key(pairs[0])) ? pairs[0] : [];
}

export function applyQuantityEvidence(raw: string | undefined, revision: unknown,
  elements: QtoElementRecord[], openings: QtoOpeningRecord[]) {
  if (raw === undefined) return;
  const data = fields(JSON.parse(raw));
  if (!Array.isArray(data.observations)) return;
  const index = new Map<string, Fields>();
  for (const entry of data.observations) {
    const ref = reference(fields(entry).object);
    const qto = fields(entry).qto;
    if (!ref || qto == null) continue;
    if (data.version !== 1 || !text(revision) || data.modelRevision !== revision)
      throw new Error('算量证据与工程版本不匹配，请重新导出。');
    if (index.has(ref)) throw new Error('重复算量证据 ' + ref);
    index.set(ref, fields(qto));
  }
  // IFC topology also contains inferred junctions without a physical product.
  for (let i = elements.length - 1; i >= 0; i--) {
    if (elements[i].table === 'mep_node' && index.get(elements[i].ref)?.synthetic === true) elements.splice(i, 1);
  }
  const rooms = new Map(elements.filter(e => e.table === 'space').map(e => [e.ref, e]));
  for (const opening of openings) {
    const q = index.get(opening.ref);
    if (!q || opening.table === 'opening') continue;
    const linked = new Set<string>();
    for (const side of adjacentRooms(q)) {
      const ref = reference(fields(side).object);
      if (fields(side).status === 'bound' && ref) linked.add(ref);
    }
    if (linked.size > 2) continue;
    for (const ref of linked) {
      const room = rooms.get(ref);
      if (!room || room.scope !== opening.scope) continue;
      (room.openingLinks ??= []).push({ ref: opening.ref, width: positive(q.deductionWidthM),
        height: positive(q.deductionHeightM), source: text(q.deductionSource) });
    }
  }
  for (const element of elements) {
    const q = index.get(element.ref);
    if (!q) continue;
    const path = 'engineering_evidence.json#' + element.ref + '/qto';
    element.observedVolume = observed(q.volume, 'm3', path);
    element.observedArea = observed(q.area, 'm2', path);
    if (Array.isArray(q.materials) && q.materials.length === 1) element.material ??= text(q.materials[0]);
    const wallFunction = text(q.function);
    if (wallFunction && element.function && element.function.toLowerCase() !== wallFunction.toLowerCase())
      element.function = undefined;
    else element.function ??= wallFunction;
    element.subType ??= text(q.subType);
    if (element.table === 'mep_node') element.system = text(q.system) ?? element.systemType;
    for (const key of ['zone', 'pour', 'specification', 'pressureClass', 'connection'] as const)
      element[key] = text(q[key]);
    if (element.table !== 'space') continue;
    element.finishes = { floor: text(q.floorFinish), wall: text(q.wallFinish),
      base: text(q.baseFinish), ceiling: text(q.ceilingFinish) };
    const height = positive(q.finishHeightM);
    element.height = undefined;
    if (height && text(q.finishHeightSource)) element.height = {
      value: height, unit: 'm', provenance: 'observed', sourceRef: path + ':' + q.finishHeightSource,
    };
    // An explicit expected count distinguishes a doorless room from a missing export.
    const links = element.openingLinks ?? [];
    if (text(q.openingInventory) !== String(links.length)) continue;
    const doors = links.filter(link => link.ref.split('/')[1] === 'door');
    if (doors.every(link => link.width && link.source)) element.skirtingDeductLength ??= {
      value: doors.reduce((sum, link) => sum + link.width!, 0), unit: 'm', provenance: 'derived',
      sourceRef: path + ':openingInventory',
    };
    if (links.every(link => link.width && link.height && link.source)) element.openingDeductAreaM2 ??= {
      value: links.reduce((sum, link) => sum + link.width! * link.height!, 0), unit: 'm2', provenance: 'derived',
      sourceRef: path + ':openingInventory',
    };
  }
}
