import { z } from 'zod';
import { submissionEnvelope, submissionInput } from '../model/agent-submission.js';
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

const exampleVertex = {
  kind: 'domain', key: { name: 'Orders' }, values: { description: 'Handles customer orders.' },
  evidence: { target: { kind: '<target kind>', key: { digest: '<digest>' } }, path: 'README.md', lineStart: 1, lineEnd: 2 },
};
const exampleBatch = {
  vertices: [
    exampleVertex,
    { ...exampleVertex, key: { name: 'Payments' }, values: { description: 'Processes payments.' }, factId: '<returned factId>' },
  ],
  end: { state: 'complete' },
} satisfies z.input<typeof submissionInput>;

const example = [
  "printf '%s\\n' '{",
  '  "vertices": [',
  exampleBatch.vertices.map(row => '    ' + JSON.stringify(row)).join(',\n'),
  '  ],',
  '  "end": ' + JSON.stringify(exampleBatch.end),
  "}' | madarch submit --stdin",
].join('\n');

export const attemptSubmit = operation({
  id: 'attempt.submit', command: ['submit'], method: 'POST', path: '/api/attempt/submit',
  audiences: ['attempt'], permission: 'submit', tool: 'submit', stdin: true, rawStdin: true,
  help: 'Discover with madarch ls and show, then read with madarch cat --json. Copy the returned evidenceBase into evidence and add the inclusive line range. For a new fact omit factId. To correct a rejection, resubmit the full corrected row with its returned factId. Include end only in the final batch. Run madarch describe attempt.submit --json for all fields and end states.',
  example,
  input: submissionEnvelope,
  documentedInput: submissionInput,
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
