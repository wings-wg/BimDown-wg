const record = (value: any) => value && typeof value === 'object' && !Array.isArray(value);
const triple = (value: any) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function validateGrid(site: any, measured: boolean) {
  const grid = site.grid;
  if (!measured) {
    if (grid != null) throw new Error('缺少高度的空间携带网格');
    return;
  }
  if (['unavailable', 'extraction-failed'].includes(grid?.status)) {
    if (grid.boundsM != null || grid.samples != null) throw new Error('不可用网格携带样本');
    return;
  }
  if (grid?.status !== 'observed' || !Array.isArray(grid.boundsM) || grid.boundsM.length !== 4 ||
      !grid.boundsM.every(Number.isFinite) || !Array.isArray(grid.samples) || grid.samples.length !== 9)
    throw new Error('空间网格不完整');
  const [x, y, right, top] = grid.boundsM;
  if (right <= x || top <= y) throw new Error('空间网格范围无效');
  for (const [i, sample] of grid.samples.entries()) {
    const expected = [x + (right - x) * (i % 3 + 0.5) / 3, y + (top - y) * (Math.floor(i / 3) + 0.5) / 3, site.pointM[2]];
    if (!['inside', 'outside', 'extraction-failed'].includes(sample?.status) || !triple(sample.pointM) ||
        expected.some((v, axis) => !Number.isFinite(v) || Math.abs(v - sample.pointM[axis]) > 1e-6))
      throw new Error('空间网格坐标或状态无效');
  }
}

export function spatialSites(manifest: any) {
  const enabled = manifest.version >= 21 && manifest.linksEnabled && manifest.coverage?.execution?.space?.requested;
  if (!enabled) {
    if (manifest.spatialSites != null) throw new Error('未启用链接空间采样');
    return;
  }
  const sites = manifest.spatialSites;
  if (!record(sites) || !Array.isArray(manifest.phaseOrder)) throw new Error('链接空间目录缺失');
  const phases = new Map<string, number>(manifest.phaseOrder.map((id: string, i: number) => [id, i]));
  const eligible = new Map<string, any>();
  for (const [id, site] of Object.entries<any>(sites)) {
    const measured = ['inside', 'outside'].includes(site?.status);
    if (!id.trim() || !['room', 'mep-space'].includes(site?.kind) ||
        (site.phaseId !== null && !phases.has(site.phaseId)) ||
        (measured ? !site.phaseId || !triple(site.pointM) :
          !['unavailable', 'extraction-failed'].includes(site.status) || site.pointM !== null))
      throw new Error('链接空间采样记录无效');
    if (manifest.version >= 22) validateGrid(site, measured);
    if (site.status === 'inside') eligible.set(id, site);
  }
  return { slices: manifest.version >= 23, multi: manifest.version >= 22, phases, sites: new Map(Object.entries<any>(sites)), eligible };
}

export function verifySpatialLink(host: ReturnType<typeof spatialSites>, child: ReturnType<typeof spatialSites>, link: any) {
  const check = link.spatialCheck;
  if (!host) {
    if (check !== undefined) throw new Error('未请求链接空间核对');
    return;
  }
  if (!child || !record(check)) throw new Error('链接空间核对缺失');
  if (check.status === 'unavailable' || check.status === 'extraction-failed') {
    if (check.phaseMap !== undefined || check.probes !== undefined || check.grids !== undefined || (check.status === 'unavailable' && link.transform))
      throw new Error('不可用链接空间记录冲突');
    return { status: check.status as string };
  }
  const t = link.transform;
  if (check.status !== 'observed' || !t || !record(check.phaseMap) || !record(check.probes))
    throw new Error('链接空间映射无效');
  const mapping = new Map(Object.entries<string>(check.phaseMap));
  let previous = -1;
  for (const key of mapping.keys()) if (!host.phases.has(key)) throw new Error('宿主阶段无效');
  for (const key of host.phases.keys()) {
    if (!mapping.has(key)) continue;
    const i = child.phases.get(mapping.get(key)!);
    if (i === undefined || i < previous) throw new Error('链接阶段顺序无效');
    previous = i;
  }
  // A miss is only comparable when the mapped phase has a target of the required kind.
  const available = new Map<string, Set<string>>();
  for (const site of child.sites.values()) {
    if (!available.has(site.kind)) available.set(site.kind, new Set());
    if (site.phaseId) available.get(site.kind)!.add(site.phaseId);
  }
  const counts = () => ({
    roomToSpace: 0, spaceToRoom: 0, noHit: 0, noKnownTarget: 0, inconsistent: 0, failed: 0, unmapped: 0 });
  const verifyTransform = (point: number[], parent: number[]) => {
    const [x, y, z] = point;
    for (let i = 0; i < 3; i++) {
      const value = t.originM[i] + t.basisX[i] * x + t.basisY[i] * y + t.basisZ[i] * z;
      if (!Number.isFinite(value) || Math.abs(value - parent[i]) > 1e-6)
        throw new Error('链接空间坐标变换不一致');
    }
  };
  const outcomes = () => ({ both: 0, sourceOnly: 0, targetOnly: 0, neither: 0 });
  const slices = { sameHeight: 0, unavailable: 0, failed: 0, observed: 0, bothAtAllSamples: 0,
    midpoint: outcomes(), reference: outcomes() };
  const verifySlices = (probe: any, reference: number[] | null) => {
    const record = probe.slices;
    const [x, y, z] = probe.pointM;
    const expected = !reference ? 'unavailable' : Math.abs(z - reference[2]) <= 1e-6 ? 'same-height' : 'observed';
    if (!record || (record.status !== expected && record.status !== 'extraction-failed'))
      throw new Error('竖向切片与目标高度不一致');
    if (record.status !== 'observed') {
      if (record.midpoint !== undefined || record.reference !== undefined) throw new Error('未观测切片携带结果');
      if (record.status === 'same-height') slices.sameHeight++;
      else if (record.status === 'unavailable') slices.unavailable++;
      else slices.failed++;
      return;
    }
    slices.observed++;
    let both = true;
    for (const key of ['midpoint', 'reference'] as const) {
      const sample = record[key];
      const height = key === 'midpoint' ? (z + reference![2]) / 2 : reference![2];
      if (!triple(sample?.pointM) || !triple(sample.hostPointM) ||
          typeof sample.sourceInside !== 'boolean' || typeof sample.targetInside !== 'boolean' ||
          [x, y, height].some((v, i) => !Number.isFinite(v) || Math.abs(v - sample.pointM[i]) > 1e-6))
        throw new Error('竖向切片坐标或包含状态无效');
      verifyTransform(sample.pointM, sample.hostPointM);
      const outcome = sample.sourceInside ? (sample.targetInside ? 'both' : 'sourceOnly')
        : (sample.targetInside ? 'targetOnly' : 'neither');
      slices[key][outcome]++;
      if (outcome !== 'both') both = false;
    }
    if (both) slices.bothAtAllSamples++;
  };
  const validateProbe = (site: any, probe: any, summary: ReturnType<typeof counts>): string | undefined => {
    const phase = mapping.get(site.phaseId);
    if (!probe || (!phase && probe.status !== 'unmapped')) throw new Error('链接空间采样或阶段缺失');
    if (probe.status === 'unmapped' || probe.status === 'extraction-failed') {
      if (probe.pointM !== undefined || probe.targetId !== undefined || (phase && probe.status === 'unmapped'))
        throw new Error('链接空间失败记录冲突');
      if (phase) summary.failed++;
      else summary.unmapped++;
      return;
    }
    if (!triple(probe.pointM)) throw new Error('链接空间坐标无效');
    verifyTransform(probe.pointM, site.pointM);
    if (probe.status === 'no-hit' && probe.targetId === null) {
      const kind = site.kind === 'room' ? 'mep-space' : 'room';
      if (phase && available.get(kind)?.has(phase)) summary.noHit++;
      else summary.noKnownTarget++;
      return;
    }
    const target = child.sites.get(probe.targetId);
    if (!target || target.phaseId !== phase || target.kind === site.kind) throw new Error('链接空间目标或阶段冲突');
    if (probe.status === 'inconsistent') summary.inconsistent++;
    else if (probe.status !== 'hit') throw new Error('链接空间结果无效');
    else if (site.kind === 'room') summary.roomToSpace++;
    else summary.spaceToRoom++;
    return probe.status === 'hit' ? probe.targetId : undefined;
  };
  const summary = { status: 'observed', sourceSkipped: host.sites.size - host.eligible.size, ...counts() };
  const probes = new Map(Object.entries<any>(check.probes));
  if (probes.size !== host.eligible.size) throw new Error('链接空间采样数量不一致');
  for (const [id, site] of host.eligible) {
    if (probes.get(id)?.slices !== undefined) throw new Error('定位点不能携带网格切片');
    validateProbe(site, probes.get(id), summary);
  }
  if (!host.multi) return summary;
  if (!record(check.grids)) throw new Error('缺少链接空间网格');
  const grids = new Map(Object.entries<any>(check.grids));
  const grid = { ...counts(), unavailableSites: 0, failedSites: 0, outside: 0, failedPoints: 0,
    differentHeightPairs: 0, unknownHeightPairs: 0,
    noInteriorSamples: 0, mixedHitMiss: 0, multiTargetSources: 0, multiSourceTargets: 0, distinctPairs: 0 };
  // Multiple host phases may map to one linked phase. Keep their reverse counts separate.
  const reverse = new Map<string, number>();
  for (const [id, site] of host.sites) {
    if (site.grid?.status !== 'observed') {
      if (site.grid?.status === 'extraction-failed' || site.status === 'extraction-failed') grid.failedSites++;
      else grid.unavailableSites++;
      continue;
    }
    const results = grids.get(id);
    if (!Array.isArray(results) || results.length !== 9) throw new Error('链接网格结果缺失');
    grids.delete(id);
    const matches = new Map<string, Set<string>>();
    let interior = 0;
    const misses = grid.noHit;
    for (const [i, sample] of site.grid.samples.entries()) {
      if (sample.status !== 'inside') {
        if (results[i] !== null) throw new Error('源空间外或未知点不能携带链接结果');
        if (sample.status === 'outside') grid.outside++;
        else grid.failedPoints++;
        continue;
      }
      interior++;
      const target = validateProbe({ phaseId: site.phaseId, kind: site.kind, pointM: sample.pointM }, results[i], grid);
      if (results[i].slices !== undefined && (!target || !host.slices)) throw new Error('非命中点或旧版携带切片');
      if (target) {
        // Both coordinates are in the child frame, even for a tilted placement.
        const reference = child.sites.get(target).pointM;
        if (host.slices) verifySlices(results[i], reference);
        const state = !reference ? 'unknown' :
          Math.abs(results[i].pointM[2] - reference[2]) > 1e-6 ? 'different' : 'same';
        if (!matches.has(target)) matches.set(target, new Set());
        matches.get(target)!.add(state);
      }
    }
    if (!interior) grid.noInteriorSamples++;
    if (matches.size && grid.noHit > misses) grid.mixedHitMiss++;
    if (matches.size > 1) grid.multiTargetSources++;
    grid.distinctPairs += matches.size;
    for (const [target, heights] of matches) {
      if (heights.has('unknown')) grid.unknownHeightPairs++;
      else if (heights.has('different')) grid.differentHeightPairs++;
      const key = JSON.stringify([site.phaseId, target]);
      reverse.set(key, (reverse.get(key) ?? 0) + 1);
    }
  }
  if (grids.size) throw new Error('链接网格来源无效');
  grid.multiSourceTargets = [...reverse.values()].filter(n => n > 1).length;
  return { ...summary, grid, ...(host.slices ? { slices } : {}) };
}
