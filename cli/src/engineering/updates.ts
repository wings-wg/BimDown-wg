type EventBase = { id: string; requestId: string; actor: string; time: string };
export type EngineeringUpdateEvent = EventBase & (
  | { kind: 'request'; channel: 'data' | 'tool' | 'program'; baseline: string; trigger: string; acceptance: string }
  | { kind: 'change'; version: string; artifact: string; validation: string }
  | { kind: 'observation'; version: string; report: string; result: string }
  | { kind: 'rollback'; restoredVersion: string; reason: string }
  | { kind: 'reject'; reason: string }
);
export type EngineeringUpdateLedger = { version: 1; events: EngineeringUpdateEvent[] };
type UpdateState = {
  channel: 'data' | 'tool' | 'program';
  status: 'requested' | 'changed' | 'observed' | 'rolled-back' | 'rejected';
  baseline: string;
  version: string;
  lastTime: number;
};

const hasText = (text: unknown) => typeof text === 'string' && !!text.trim();

export function readEngineeringUpdates(ledger: EngineeringUpdateLedger) {
  if (ledger?.version !== 1 || !Array.isArray(ledger.events)) throw new Error('Invalid update ledger');
  const states = new Map<string, UpdateState>();
  const ids = new Set<string>();
  for (const event of ledger.events) {
    const time = Date.parse(event?.time);
    if (!event || ![event.id, event.requestId, event.actor, event.time].every(hasText) || !Number.isFinite(time) || ids.has(event.id))
      throw new Error('Invalid or duplicate update event');
    ids.add(event.id);
    const previous = states.get(event.requestId);
    if (event.kind === 'request') {
      if (previous || !['data', 'tool', 'program'].includes(event.channel) ||
          ![event.baseline, event.trigger, event.acceptance].every(hasText))
        throw new Error(`Invalid update request: ${event.requestId}`);
      states.set(event.requestId, {
        channel: event.channel, status: 'requested', baseline: event.baseline, version: event.baseline, lastTime: time,
      });
      continue;
    }
    if (!previous || time < previous.lastTime) throw new Error(`Missing request or out-of-order event: ${event.requestId}`);
    const active = previous.status === 'changed' || previous.status === 'observed';
    let next: UpdateState;
    if (event.kind === 'change' && previous.status === 'requested' && event.version !== previous.baseline &&
        [event.version, event.artifact, event.validation].every(hasText)) {
      next = { ...previous, version: event.version, status: 'changed', lastTime: time };
    } else if (event.kind === 'observation' && active && event.version === previous.version &&
               [event.report, event.result].every(hasText)) {
      next = { ...previous, status: 'observed', lastTime: time };
    } else if (event.kind === 'rollback' && active && event.restoredVersion === previous.baseline && hasText(event.reason)) {
      next = { ...previous, version: event.restoredVersion, status: 'rolled-back', lastTime: time };
    } else if (event.kind === 'reject' && previous.status === 'requested' && hasText(event.reason)) {
      next = { ...previous, status: 'rejected', lastTime: time };
    } else {
      throw new Error(`Invalid update transition: ${event.requestId} (${previous.status} → ${event.kind})`);
    }
    states.set(event.requestId, next);
  }
  return [...states].map(([requestId, { lastTime: _, ...state }]) => ({ requestId, ...state }));
}

/** Return a new validated version of the ledger. The caller owns publication. */
export function appendEngineeringUpdate(ledger: EngineeringUpdateLedger, event: EngineeringUpdateEvent) {
  if (ledger?.version !== 1 || !Array.isArray(ledger.events)) throw new Error('Invalid update ledger');
  const next = { version: 1 as const, events: [...ledger.events, event] };
  readEngineeringUpdates(next);
  return next;
}
