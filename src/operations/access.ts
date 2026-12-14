import { z } from 'zod';
import { accessActions, accessKinds, accessRights } from '../delegated-access.js';
import { delegatedAccessToken } from './credentials.js';
import { failure, operation } from './contract.js';

const timestamp = z.iso.datetime({ offset: true });
const metadata = z.strictObject({
  id: z.uuid(), name: z.string(), rights: accessRights, delegatedBy: z.uuid().nullable(),
  createdAt: timestamp, expiresAt: timestamp, revokedAt: timestamp.nullable(), lastUsedAt: timestamp.nullable(),
});
const management = { permission: 'access', audiences: ['published'] } as const;
const managementPath = '/api/access-tokens';

export const accessOperations = [
  operation({
    ...management, id: 'access.list', command: ['access', 'list'], method: 'GET', path: managementPath,
    help: 'List your delegated tokens and their rights', example: 'madarch access list --json',
    input: z.strictObject({}), output: z.strictObject({ data: z.array(metadata), catalogueKinds: z.array(z.string()) }),
    async run({ access, product }) {
      const [data, catalogueKinds] = await Promise.all([access!.store.list(access!.owner), product!.publishedAccessKinds()]);
      return { isError: false, answer: { data, catalogueKinds } };
    },
  }),
  operation({
    ...management, id: 'access.create', command: ['access', 'create'], method: 'POST', path: managementPath,
    successStatus: 201,
    help: 'Issue a delegated token. Save its secret from this response.',
    example: 'madarch access create "Example client" --product-scope current --actions read --expires-at 2030-01-01T00:00:00Z --json',
    argument: { name: 'name', help: 'Label used to identify this client', type: 'string', required: true },
    options: [
      { name: 'productScope', type: 'string', help: 'current product or all reachable products' },
      { name: 'actions', type: 'strings', help: 'Comma-separated actions: read, create, update, delete' },
      { name: 'kinds', type: 'strings', help: 'Comma-separated catalogue kinds. Omit for all kinds.' },
      { name: 'expiresAt', type: 'string', help: 'Expiry as an ISO 8601 timestamp with an offset' },
    ],
    stdin: true,
    input: z.strictObject({
      name: z.string().trim().min(1).max(120).refine(value => !value.includes('\0') && Buffer.from(value, 'utf8').toString('utf8') === value, 'Supply a valid client label.'),
      productScope: z.enum(['current', 'all']),
      actions: accessActions,
      kinds: accessKinds.optional(),
      expiresAt: timestamp,
    }),
    output: z.strictObject({ token: delegatedAccessToken, access: metadata }),
    async run({ access, product }, input) {
      if (Date.parse(input.expiresAt) <= access!.store.now()) {
        return failure('INVALID_ARGUMENT', 'The token must expire in the future.', '/expiresAt');
      }
      if (input.kinds !== undefined) {
        const catalogue = await product!.publishedAccessKinds();
        const invalid = input.kinds.findIndex(name => !catalogue.includes(name));
        if (invalid >= 0) return failure('INVALID_ARGUMENT', 'Choose a kind in the published catalogue.', '/kinds/' + invalid);
      }
      const issued = await access!.store.create(access!.owner, input.name, {
        product: input.productScope === 'current' ? access!.product : null,
        actions: input.actions, kinds: input.kinds ?? null,
      }, input.expiresAt);
      if (issued === undefined) return failure('FORBIDDEN', 'This person cannot issue the token.');
      return { isError: false, answer: issued };
    },
  }),
  operation({
    ...management, id: 'access.revoke', command: ['access', 'revoke'], method: 'DELETE', path: managementPath + '/:id',
    argument: { name: 'id', help: 'Token ID returned by access list', type: 'string', required: true },
    help: 'Revoke a token you issued', example: 'madarch access revoke 155f9750-6f70-440f-97c3-950256355101',
    input: z.strictObject({ id: z.uuid() }), output: metadata, errors: ['TARGET_UNAVAILABLE'],
    async run({ access }, { id }) {
      const revoked = await access!.store.revoke(access!.owner, id);
      return revoked === undefined ? failure('TARGET_UNAVAILABLE', 'No token of yours has that ID.', '/id')
        : { isError: false, answer: revoked };
    },
  }),
];
