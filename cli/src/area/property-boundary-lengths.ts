import { decimalParts, decimalSum } from '../engineering/decimal.js';

export const BOUNDARY_LENGTH_RULE = '沪房市场〔2022〕49号附件 1.2.1';

type Point = [number, number];

function integerSquareRoot(value: bigint) {
  if (value < 2n) return value;
  let root = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (root + value / root) / 2n;
    if (next >= root) return root;
    root = next;
  }
}

export function measurePropertyBoundaryLengths(rings: number[][][], scaleToMetres: number) {
  const scale = decimalParts(scaleToMetres);
  return rings.map((ring, ringIndex) => ({
    ring: ringIndex + 1,
    role: ringIndex === 0 ? 'outer' as const : 'hole' as const,
    segments: ring.slice(0, -1).map((start, index) => {
      const end = ring[index + 1];
      const dx = decimalSum([end[0], -start[0]]);
      const dy = decimalSum([end[1], -start[1]]);
      const exponentX = dx.exponent + scale.exponent;
      const exponentY = dy.exponent + scale.exponent;
      const exponent = Math.min(0, exponentX, exponentY);
      const denominator = 10n ** BigInt(-exponent);
      const x = dx.coefficient * scale.coefficient * 10n ** BigInt(exponentX - exponent);
      const y = dy.coefficient * scale.coefficient * 10n ** BigInt(exponentY - exponent);
      // Compare squared centimetre lengths with the exact half-centimetre boundary.
      const squared = (x * x + y * y) * 10_000n;
      const root = integerSquareRoot(squared);
      const floor = root / denominator;
      const midpoint = (2n * floor + 1n) * denominator;
      const adopted = 4n * squared >= midpoint * midpoint ? floor + 1n : floor;
      const rawLengthM = root * root === squared ? Number(`${root}e${exponent - 2}`)
        : Math.hypot(Number(`${x}e${exponent}`), Number(`${y}e${exponent}`));
      const adoptedLengthM = Number(adopted) / 100;
      return {
        segment: index + 1, startXYM: start.map(value => value * scaleToMetres) as Point,
        endXYM: end.map(value => value * scaleToMetres) as Point,
        rawLengthM, adoptedLengthM, roundingDifferenceM: decimalSum([adoptedLengthM, -rawLengthM]).raw,
        status: squared === 0n ? 'zero-length' as const : adopted === 0n ? 'rounds-to-zero' as const : 'measured' as const,
      };
    }),
  }));
}

type BoundaryAddress = {
  partId: string;
  source: string;
  field: string;
  geometry?: { level: string; id: string; path: string; frame: string };
};
export type PropertyBoundaryLengthItem = BoundaryAddress & (
  { status: 'measured'; rings: ReturnType<typeof measurePropertyBoundaryLengths> } |
  { status: 'unavailable'; reason: 'area-only' | 'tessellated-curve' }
);
