export interface ModelLevel {
  id: string;
  name: string;
  elevation?: number;
  usage?: string;
  elevationBasis?: string;
  elevationSource?: string;
  upperLevelId?: string;
}

export type StoreyChoice =
  | { mode: 'upper'; id: string }
  | { mode: 'manual'; height: string; source: string }
  | { mode: 'pending' | 'excluded' };

export function isRoofDatum(level: ModelLevel) {
  return level.usage === 'roof-datum' || !level.usage && /^(?:屋顶|屋面|机房顶|roof)$/i.test(level.name.trim());
}

export function architecturalStoreyNumber(name: string) {
  const match = /^A-F([1-9]\d*)(?:\([+-]?\d+(?:\.\d+)?\))?$/i.exec(name.normalize('NFKC').trim());
  const number = Number(match?.[1]);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function isStructuralStoreyDatum(level: ModelLevel) {
  return level.elevationBasis === 'structural' || !level.elevationBasis &&
    /^S-(?:[FB][1-9]\d*|RRF|RF)(?:\([+-]?\d+(?:\.\d+)?\))?$/i.test(level.name.normalize('NFKC').trim());
}

export function hasInterveningStoreyDatum(levels: ModelLevel[], lower: ModelLevel, upper: ModelLevel) {
  return levels.some(row => row.id !== lower.id && row.id !== upper.id && !isStructuralStoreyDatum(row) &&
    row.elevation !== undefined && row.elevation >= lower.elevation! && row.elevation <= upper.elevation!);
}

export function suggestStoreyChoices(levels: ModelLevel[]): Map<string, StoreyChoice> {
  const byElevation = new Map<number, string[]>();
  const byId = new Map(levels.map(level => [level.id, level]));
  for (const { elevation, id } of levels) {
    if (elevation === undefined || !Number.isFinite(elevation)) continue;
    const ids = byElevation.get(elevation) ?? [];
    ids.push(id);
    byElevation.set(elevation, ids);
  }
  const elevations = [...byElevation.keys()].sort((a, b) => a - b);
  const suggestions = new Map<string, StoreyChoice>();
  if (levels.some(level => architecturalStoreyNumber(level.name) !== undefined)) {
    const byFloor = new Map<number, ModelLevel[]>();
    for (const level of levels) {
      const number = architecturalStoreyNumber(level.name);
      if (number === undefined) continue;
      const group = byFloor.get(number) ?? [];
      group.push(level);
      byFloor.set(number, group);
    }
    for (const level of levels) {
      if (isRoofDatum(level) || isStructuralStoreyDatum(level)) continue;
      const number = architecturalStoreyNumber(level.name);
      const group = number === undefined ? undefined : byFloor.get(number + 1);
      const upper = level.upperLevelId ? byId.get(level.upperLevelId) :
        number !== undefined && byFloor.get(number)?.length === 1 && group?.length === 1 ? group[0] : undefined;
      if (upper && isStoreyPair(level, upper) &&
          (level.upperLevelId || !hasInterveningStoreyDatum(levels, level, upper)))
        suggestions.set(level.id, { mode: 'upper', id: upper.id });
    }
    return suggestions;
  }
  for (let i = 0; i + 1 < elevations.length; i++) {
    const lower = byElevation.get(elevations[i])!;
    const upper = byElevation.get(elevations[i + 1])!;
    if (lower.length !== 1) continue;
    const level = byId.get(lower[0])!;
    if (isRoofDatum(level)) continue;
    const upperId = level.upperLevelId ?? (upper.length === 1 ? upper[0] : undefined);
    const counterpart = upperId && byId.get(upperId);
    if (counterpart && isStoreyPair(level, counterpart)) suggestions.set(level.id, { mode: 'upper', id: counterpart.id });
  }
  return suggestions;
}

export function isStoreyPair(lower: ModelLevel, upper: ModelLevel) {
  const compatible = (level: ModelLevel) => !isStructuralStoreyDatum(level) &&
    (!level.elevationBasis || level.elevationBasis === 'architectural-finish');
  return lower.elevation !== undefined && upper.elevation !== undefined && Number.isFinite(lower.elevation) &&
    Number.isFinite(upper.elevation) && lower.elevation < upper.elevation &&
    compatible(lower) && compatible(upper);
}

export function storeyHeightMetres(lower?: number, upper?: number, scale?: number) {
  if (lower === undefined || upper === undefined || scale === undefined ||
      !Number.isFinite(lower) || !Number.isFinite(upper) || !Number.isFinite(scale) || upper <= lower) return undefined;
  // Subtract the decimal elevations before converting to Number. For example,
  // binary subtraction of 4.1 and 1.1 otherwise falls just below 3 metres.
  const from = decimalParts(lower);
  const to = decimalParts(upper);
  const unit = decimalParts(scale);
  const exponent = Math.min(from.exponent, to.exponent);
  const interval = to.coefficient * 10n ** BigInt(to.exponent - exponent) -
    from.coefficient * 10n ** BigInt(from.exponent - exponent);
  const metres = Number(`${interval * unit.coefficient}e${exponent + unit.exponent}`);
  return Number.isFinite(metres) && metres > 0 ? metres : undefined;
}

export function manualHeightMetres(value: string) {
  const height = Number(value);
  return Number.isFinite(height) && height > 0 ? height : undefined;
}
import { decimalParts } from './core/decimal.js';

