import { z } from 'zod';
import { failure, operation } from './contract.js';

const local = ['local'] as const;
const word = z.string().min(1);

export const openBotOperations = [
  operation({
    id: 'openbot.issue', command: ['openbot', 'issue'], audiences: local, permission: 'local',
    help: 'Issue a creation-only OpenBot key for one local product. The secret is written to the local key file.',
    example: 'madarch openbot issue ./products/example --owner-name "Installation Owner"',
    argument: { name: 'folder', type: 'string', required: true, help: 'Product folder in the local products home' },
    options: [{ name: 'ownerName', type: 'string', help: 'Configure the installation owner’s display name on first issuance' }],
    input: z.strictObject({ folder: word, ownerName: word.optional() }),
    output: z.strictObject({ path: word, fingerprint: word }),
    async run(context, input) {
      if (context.localOpenBot === undefined) return failure('OPERATION_UNAVAILABLE', 'OpenBot administration requires a local installation.');
      try {
        return { isError: false, answer: await context.localOpenBot.issue(input) };
      } catch (error) {
        return failure('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error));
      }
    },
  }),
  operation({
    id: 'openbot.revoke', command: ['openbot', 'revoke'], audiences: local, permission: 'local',
    help: 'Revoke an OpenBot key by its fingerprint',
    example: 'madarch openbot revoke <fingerprint>',
    argument: { name: 'fingerprint', type: 'string', required: true, help: 'Fingerprint printed when the key was issued' },
    input: z.strictObject({ fingerprint: word }),
    output: z.strictObject({ fingerprint: word, revoked: z.literal(true) }),
    async run(context, input) {
      if (context.localOpenBot === undefined) return failure('OPERATION_UNAVAILABLE', 'OpenBot administration requires a local installation.');
      try {
        return { isError: false, answer: await context.localOpenBot.revoke(input) };
      } catch (error) {
        return failure('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error));
      }
    },
  }),
];
