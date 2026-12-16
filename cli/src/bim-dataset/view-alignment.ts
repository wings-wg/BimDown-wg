import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderLevel } from '../render.js';

export type PixelBox = [number, number, number, number]; // [xMin, yMin, xMax, yMax]

export interface AlignedViewObject {
  object: string;
  table: string;
  primitiveTag: string;
  localBboxM: [number, number, number, number];
  pixelBbox: PixelBox;
  normalizedBbox: PixelBox;
  occludedBy: string[];
  needsOcclusionReview: boolean;
}

export interface ViewAlignmentCandidate {
  kind: 'view-locate' | 'view-count' | 'view-overlap';
  evidence: object;
  question: string;
  answer: string | number | PixelBox;
}

export interface ViewAlignmentResult {
  manifest: {
    version: 1;
    method: 'bimdown-svg-plan-align@1';
    reviewStatus: 'pending-human-spot-check';
    viewBox: [number, number, number, number];
    imageSizePx: { width: number; height: number };
    pixelScale: number;
    svgSha256: string;
    visibleObjects: number;
    unmatchedPrimitives: number;
    occlusionFlagged: number;
    candidates: number;
  };
  objects: AlignedViewObject[];
  candidates: ViewAlignmentCandidate[];
  svg: string;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const r4 = (n: number) => Number(n.toFixed(4));
const r6 = (n: number) => Number(n.toFixed(6));

function collectCoords(geom: any, out: [number, number][]) {
  if (!geom) return;
  if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
    out.push([geom.coordinates[0], geom.coordinates[1]]);
  } else if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
    for (const p of geom.coordinates) out.push([p[0], p[1]]);
  } else if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
    for (const ring of geom.coordinates) for (const p of ring) out.push([p[0], p[1]]);
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    for (const poly of geom.coordinates) for (const ring of poly) for (const p of ring) out.push([p[0], p[1]]);
  }
}

function boxesOverlap(a: PixelBox, b: PixelBox): boolean {
  return a[0] < b[2] - 1e-6 && a[2] > b[0] + 1e-6 && a[1] < b[3] - 1e-6 && a[3] > b[1] + 1e-6;
}

/**
 * Align rendered SVG plan primitives for a level with exported GeoJSON objects.
 * Outputs de-identified local aliases, world/pixel/normalized bounding boxes,
 * occlusion spot-check flags, and visual grounding QA candidates.
 */
export function buildViewAlignment(
  projectDir: string,
  levelId: string,
  options: { imageSize?: number; svg?: string } = {},
): ViewAlignmentResult {
  const imageSize = options.imageSize ?? 1024;
  if (!Number.isInteger(imageSize) || imageSize < 64 || imageSize > 8192)
    throw new Error('图像尺寸须为 64–8192 的整数');

  const levelDir = join(projectDir, levelId);
  if (!existsSync(levelDir)) throw new Error('缺少楼层目录：' + levelId);

  const svg = options.svg ?? renderLevel(projectDir, levelId);
  const vbMatch = svg.match(/viewBox="([^"]+)"/);
  if (!vbMatch) throw new Error('SVG 缺少 viewBox');
  const vb = vbMatch[1].trim().split(/\s+/).map(Number);
  if (vb.length !== 4 || !vb.every(Number.isFinite) || vb[2] <= 0 || vb[3] <= 0)
    throw new Error('SVG viewBox 格式无效');
  const [vbX, vbY, vbW, vbH] = vb;

  // Aspect-preserving fit into imageSize x imageSize
  const pixelScale = Math.min(imageSize / vbW, imageSize / vbH);
  const width = Math.max(1, Math.round(vbW * pixelScale));
  const height = Math.max(1, Math.round(vbH * pixelScale));

  // Read all level GeoJSON features to obtain exact world bounding boxes per id
  const worldBboxes = new Map<string, { table: string; bbox: [number, number, number, number] }>();
  for (const file of readdirSync(levelDir).filter(f => f.endsWith('.geojson')).sort()) {
    const table = file.replace(/\.geojson$/, '');
    const fc = JSON.parse(readFileSync(join(levelDir, file), 'utf8'));
    if (fc?.type !== 'FeatureCollection' || !Array.isArray(fc.features)) continue;
    for (const feature of fc.features) {
      const id = feature?.properties?.id;
      if (typeof id !== 'string' || !id.trim()) continue;
      const pts: [number, number][] = [];
      collectCoords(feature.geometry, pts);
      if (!pts.length) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of pts) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      if (Number.isFinite(minX)) worldBboxes.set(id, { table, bbox: [minX, minY, maxX, maxY] });
    }
  }

  // Extract rendered primitives in paint order
  const primitiveRegex = /<(path|polygon|rect|circle|line|polyline)\b[^>]*\bid="([^"]+)"[^>]*>/g;
  const matched: { rawId: string; tag: string; table: string; bbox: [number, number, number, number] }[] = [];
  const seenIds = new Set<string>();
  let unmatchedPrimitives = 0;
  let m: RegExpExecArray | null;
  while ((m = primitiveRegex.exec(svg)) !== null) {
    const [, tag, rawId] = m;
    if (seenIds.has(rawId)) continue;
    const entry = worldBboxes.get(rawId);
    if (!entry) { unmatchedPrimitives++; continue; }
    seenIds.add(rawId);
    matched.push({ rawId, tag, table: entry.table, bbox: entry.bbox });
  }

  // De-identify world coordinates relative to first visible object's min corner
  const originX = matched.length ? matched[0].bbox[0] : 0;
  const originY = matched.length ? matched[0].bbox[1] : 0;

  // Map world (wx, wy) through <g transform="scale(1,-1)"> -> svg (wx, -wy) -> pixel
  const toPixel = (bbox: [number, number, number, number]): PixelBox => {
    const [wxMin, wyMin, wxMax, wyMax] = bbox;
    const pxMin = r4((wxMin - vbX) * pixelScale);
    const pxMax = r4((wxMax - vbX) * pixelScale);
    // Because of scale(1,-1), world yMax maps to smaller svgY (-wyMax), i.e., higher on image
    const pyMin = r4((-wyMax - vbY) * pixelScale);
    const pyMax = r4((-wyMin - vbY) * pixelScale);
    return [pxMin, pyMin, pxMax, pyMax];
  };

  const objects: AlignedViewObject[] = matched.map((item, idx) => {
    const pixelBbox = toPixel(item.bbox);
    const normalizedBbox: PixelBox = [
      r4(pixelBbox[0] / width),
      r4(pixelBbox[1] / height),
      r4(pixelBbox[2] / width),
      r4(pixelBbox[3] / height),
    ];
    return {
      object: 'V' + (idx + 1),
      table: item.table,
      primitiveTag: item.tag,
      localBboxM: [
        r6(item.bbox[0] - originX),
        r6(item.bbox[1] - originY),
        r6(item.bbox[2] - originX),
        r6(item.bbox[3] - originY),
      ],
      pixelBbox,
      normalizedBbox,
      occludedBy: [],
      needsOcclusionReview: false,
    };
  });

  // Later-painted primitives whose pixel bbox overlaps an earlier primitive are flagged for occlusion spot-check
  let occlusionFlagged = 0;
  for (let i = 0; i < objects.length; i++) {
    for (let j = i + 1; j < objects.length; j++) {
      if (boxesOverlap(objects[i].pixelBbox, objects[j].pixelBbox)) {
        objects[i].occludedBy.push(objects[j].object);
      }
    }
    if (objects[i].occludedBy.length > 0) {
      objects[i].needsOcclusionReview = true;
      occlusionFlagged++;
    }
  }

  // Generate de-identified visual grounding candidates
  const candidates: ViewAlignmentCandidate[] = [];
  for (const obj of objects) {
    candidates.push({
      kind: 'view-locate',
      evidence: { object: obj.object, table: obj.table, imageSizePx: { width, height }, pixelBbox: obj.pixelBbox },
      question: `在当前平面视图中，对象 ${obj.object}（类别 ${obj.table}）的像素包围盒 [xMin, yMin, xMax, yMax] 是多少？`,
      answer: obj.pixelBbox,
    });
  }
  const byTable = new Map<string, string[]>();
  for (const obj of objects) {
    const list = byTable.get(obj.table) ?? [];
    list.push(obj.object);
    byTable.set(obj.table, list);
  }
  for (const [table, ids] of byTable) {
    candidates.push({
      kind: 'view-count',
      evidence: { table, objects: ids },
      question: `当前平面视图中共对齐了多少个类别为 ${table} 的可见对象？`,
      answer: ids.length,
    });
  }
  for (const obj of objects) {
    if (!obj.occludedBy.length) continue;
    candidates.push({
      kind: 'view-overlap',
      evidence: { object: obj.object, pixelBbox: obj.pixelBbox, occludedBy: obj.occludedBy },
      question: `按绘制顺序，视图中与对象 ${obj.object} 像素包围盒重叠且后绘制的对象有几个？`,
      answer: obj.occludedBy.length,
    });
  }

  return {
    manifest: {
      version: 1,
      method: 'bimdown-svg-plan-align@1',
      reviewStatus: 'pending-human-spot-check',
      viewBox: [r6(vbX), r6(vbY), r6(vbW), r6(vbH)],
      imageSizePx: { width, height },
      pixelScale: r6(pixelScale),
      svgSha256: sha(svg),
      visibleObjects: objects.length,
      unmatchedPrimitives,
      occlusionFlagged,
      candidates: candidates.length,
    },
    objects,
    candidates,
    svg,
  };
}
