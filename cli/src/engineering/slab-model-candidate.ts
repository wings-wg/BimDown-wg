type Face = { kind?: string; horizontalElevationM?: number; loopsM?: number[][][] };
type Side = { status?: string; faces?: Face[]; diagnostics?: unknown };
function faceEdges(face: Face) {
  if (!Array.isArray(face.loopsM) || !face.loopsM.length) return undefined;
  const edges: string[] = [];
  for (const loop of face.loopsM) {
    if (!Array.isArray(loop) || loop.length < 3 ||
      loop.some(point => !Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) return undefined;
    const points = loop.map(([x, y]) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`);
    for (let i = 0; i < points.length; i++) {
      const next = points[(i + 1) % points.length];
      if (points[i] !== next) edges.push([points[i], next].sort().join(':'));
    }
  }
  return edges.length >= 3 ? edges.sort().join(';') : undefined;
}

export function slabModelCandidate(facts: Record<string, unknown> | null | undefined) {
  const sample = facts?.structuralThicknessSample as {
    status?: string; source?: string; frame?: string; unit?: string; method?: string;
    upperM?: number; lowerM?: number; sampledThicknessM?: number; typeLayerWidthM?: number;
    measurementGroup?: string; pointXYM?: number[]; continuousSolid?: boolean;
  } | undefined;
  if (sample?.status === 'unreviewed' && sample.unit === 'm' && sample.frame === 'revit-host-internal-xyz' &&
      sample.method === 'vertical-segment-through-single-fixed-structural-layer' && sample.continuousSolid === true &&
      typeof sample.source === 'string' && sample.source.trim() &&
      typeof sample.measurementGroup === 'string' && sample.measurementGroup.trim() &&
      Array.isArray(sample.pointXYM) && sample.pointXYM.length === 2 && sample.pointXYM.every(Number.isFinite) &&
      Number.isFinite(sample.upperM) && Number.isFinite(sample.lowerM) &&
      Number.isFinite(sample.sampledThicknessM) && Number.isFinite(sample.typeLayerWidthM)) {
    const thickness = sample.upperM! - sample.lowerM!;
    if (thickness > 0 && Math.abs(thickness - sample.sampledThicknessM!) <= 1e-6 &&
        Math.abs(thickness - sample.typeLayerWidthM!) <= 1e-6)
      return { status: 'candidate' as const, upper: sample.upperM!, lower: sample.lowerM!, thickness,
        sample: { group: sample.measurementGroup, source: sample.source } };
  }
  const surfaces = facts?.physicalSurfaces as { unit?: string; frame?: string; top?: Side; bottom?: Side } | undefined;
  if (!surfaces) return { status: 'missing' as const };
  if (surfaces.top?.status === 'unavailable' || surfaces.bottom?.status === 'unavailable') {
    const diagnostics = [surfaces.top, surfaces.bottom].flatMap(side => Array.isArray(side?.diagnostics)
      ? side.diagnostics.filter(message => typeof message === 'string' && message.trim()) : []);
    return { status: 'missing' as const, diagnostics: [...new Set(diagnostics)] };
  }
  const layers = facts?.layers as { function?: string; typeLayerWidthM?: number }[] | undefined;
  if (surfaces.unit !== 'm' || surfaces.frame !== 'revit-host-internal-xyz')
    return { status: 'ambiguous' as const, reason: 'frame-or-unit' as const };
  if (!Array.isArray(layers) || layers.length !== 1 || layers[0]?.function !== 'Structure' ||
      facts?.variableLayerIndex !== -1 || !Number.isFinite(layers[0].typeLayerWidthM))
    return { status: 'ambiguous' as const, reason: 'structure-layer' as const };
  if (surfaces.top?.status !== 'available' || surfaces.bottom?.status !== 'available' ||
      surfaces.top.faces?.length !== 1 || surfaces.bottom.faces?.length !== 1)
    return { status: 'ambiguous' as const, reason: 'face-count-or-status' as const };
  const [top] = surfaces.top.faces, [bottom] = surfaces.bottom.faces;
  if (top?.kind !== 'horizontal' || bottom?.kind !== 'horizontal' ||
      !Number.isFinite(top.horizontalElevationM) || !Number.isFinite(bottom.horizontalElevationM))
    return { status: 'ambiguous' as const, reason: 'horizontal-elevation' as const };
  const edges = faceEdges(top);
  const upper = top.horizontalElevationM!, lower = bottom.horizontalElevationM!;
  const thickness = upper - lower;
  if (!edges || edges !== faceEdges(bottom))
    return { status: 'ambiguous' as const, reason: 'projection' as const };
  if (thickness <= 0 || Math.abs(thickness - layers[0].typeLayerWidthM!) > 1e-6)
    return { status: 'ambiguous' as const, reason: 'thickness' as const };
  return { status: 'candidate' as const, upper, lower, thickness };
}
