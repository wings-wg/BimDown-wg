import { fingerprint } from './fingerprint.js';
import type { ModelLevel } from './storey-height.js';

export * from './core/door-width-rule.js';

export const doorReviewFingerprint = (level: ModelLevel, row: Record<string, string>) => fingerprint([level, row]);
