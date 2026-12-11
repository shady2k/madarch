import type { CommandDefinition } from "../fill/commands/types.js";

export const VERDICT_TOOL: CommandDefinition = {
  name: 'verdicts',
  description: 'Give one verdict and a one-line reason for each item below. Use only ids shown. Call exactly once with as many answers as you can decide.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['answers'],
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'verdict', 'reason'],
          properties: {
            id: { type: 'string', description: 'An id shown in this batch.' },
            verdict: { type: 'string', enum: ['valid', 'invalid', 'unsure'] },
            reason: { type: 'string', minLength: 1, description: 'One line saying why.' },
          },
        },
      },
    },
  },
};
