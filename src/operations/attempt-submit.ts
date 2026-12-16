import { z } from 'zod';
import { submissionInput } from '../model/agent-submission.js';
import { failure, operation } from './contract.js';

const item = z.strictObject({
  index: z.int().nonnegative(),
  list: z.enum(['vertices', 'edges', 'removals', 'edgeRemovals', 'problems']),
  factId: z.string().min(1),
  status: z.enum(['accepted', 'duplicate', 'held', 'rejected']),
  uid: z.string().optional(),
  code: z.string().optional(),
  path: z.string().optional(),
  reason: z.string().optional(),
  fixHint: z.string().optional(),
});

export const attemptSubmit = operation({
  id: 'attempt.submit', command: ['submit'], method: 'POST', path: '/api/attempt/submit',
  audiences: ['attempt'], permission: 'submit', tool: 'submit', stdin: true, rawStdin: true,
  help: 'Discover with madarch ls and show, read with madarch cat --json, submit a JSON batch, then correct with the same submit command using the returned factId. Copy evidenceBase and add the inclusive line range.',
  example: 'printf \'%s\\n\' \'{"end":{"state":"complete"}}\' | madarch submit --stdin',
  input: submissionInput,
  output: z.strictObject({
    requestId: z.string(), receipt: z.string(), committed: z.int().nonnegative(), duplicate: z.boolean(),
    items: z.array(item).default([]), dropped: z.array(z.string()).optional(),
    retractionsHeld: z.int().nonnegative().optional(), retractionsDropped: z.int().nonnegative().optional(),
    end: z.enum(['complete', 'partial', 'inapplicable']).optional(),
  }),
  errors: ['NOT_COMMITTED', 'TURN_CUT', 'UNIT_FINALIZED'],
  async run(context, input) {
    if (context.attempt?.submit === undefined) return failure('OPERATION_UNAVAILABLE', 'This attempt cannot submit facts.');
    return await context.attempt.submit(input);
  },
});
