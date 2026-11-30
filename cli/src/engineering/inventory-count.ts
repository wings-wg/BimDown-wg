/** Compare a scoped inventory with an independently confirmed total, including zero. */
export function checkInventoryCount(keys: readonly string[], expectedCount: unknown) {
  if (new Set(keys).size !== keys.length) return 'duplicate' as const;
  if (typeof expectedCount !== 'number' || !Number.isSafeInteger(expectedCount) || expectedCount < 0 ||
      keys.length !== expectedCount) return 'count-mismatch' as const;
  return undefined;
}

export function countClassifiedMembers(classifications: readonly (boolean | null)[]) {
  let qualifying = 0;
  let unresolved = 0;
  for (const classification of classifications) {
    if (classification === true) qualifying++;
    if (classification === null) unresolved++;
  }
  return { total: classifications.length, qualifying, unresolved };
}
