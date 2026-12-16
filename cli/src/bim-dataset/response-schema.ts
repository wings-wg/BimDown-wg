import { outcomes, states } from './dataset.js';

const string = { type: 'string' } as const;

// Shared vocabulary from the three pilot contracts. No value comes from a reference answer.
const ports = ['rule', 'object', 'admission', 'sill', 'threshold', 'guard', 'review', 'upper', 'lower', 'thickness'];
export const palResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['object', 'outcome', 'valueM', 'rationale', 'state', 'reasonCode', 'plan'],
  properties: {
    object: {
      type: 'object', required: ['scope', 'table', 'id'], additionalProperties: false,
      properties: { scope: string, table: string, id: string },
    },
    outcome: { enum: outcomes },
    valueM: { type: ['number', 'null'] },
    rationale: string,
    state: { enum: states },
    reasonCode: { type: ['string', 'null'] },
    plan: {
      type: 'array',
      items: {
        type: 'object', required: ['tool', 'inputs'], additionalProperties: false,
        properties: {
          tool: string,
          inputs: { type: 'object', additionalProperties: false,
            properties: Object.fromEntries(ports.map(port => [port, string])) },
        },
      },
    },
  },
} as const;
