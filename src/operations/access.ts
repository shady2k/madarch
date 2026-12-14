import { z } from 'zod';
import { accessActions, accessKinds, accessRights } from '../delegated-access.js';
import { delegatedAccessToken } from './credentials.js';
import { accessExpiry, clientName, pairingProposal, productScope } from '../pairing.js';
import { failure, operation, type OperationContext } from './contract.js';

const timestamp = accessExpiry;
export const accessMetadata = z.strictObject({
  id: z.uuid(), name: z.string(), rights: accessRights, delegatedBy: z.uuid().nullable(),
  createdAt: timestamp, expiresAt: timestamp, revokedAt: timestamp.nullable(), lastUsedAt: timestamp.nullable(),
});
const management = { permission: 'access', audiences: ['published'] } as const;
const managementPath = '/api/access-tokens';

const grantInput = z.strictObject({
  name: clientName, productScope, actions: accessActions, kinds: accessKinds.optional(), expiresAt: timestamp,
});
type GrantInput = z.infer<typeof grantInput>;

async function validateGrant({ access, product }: OperationContext, input: GrantInput) {
  if (Date.parse(input.expiresAt) <= access!.store.now()) {
    return failure('INVALID_ARGUMENT', 'The token must expire in the future.', '/expiresAt');
  }
  if (input.kinds !== undefined) {
    const catalogue = await product!.publishedAccessKinds();
    const invalid = input.kinds.findIndex(name => !catalogue.includes(name));
    if (invalid >= 0) return failure('INVALID_ARGUMENT', 'Choose a kind in the published catalogue.', '/kinds/' + invalid);
  }
}

function grantRights(product: string, input: GrantInput) {
  return { product: input.productScope === 'current' ? product : null, actions: input.actions, kinds: input.kinds ?? null };
}

const pairingPath = '/api/pairing-requests';
const pendingUnavailable = () => failure('TARGET_UNAVAILABLE', 'No pending pairing request has that ID.', '/id');

export const accessOperations = [
  operation({
    ...management, id: 'access.list', command: ['access', 'list'], method: 'GET', path: managementPath,
    help: 'List your delegated tokens and their rights', example: 'madarch access list --json',
    input: z.strictObject({}), output: z.strictObject({ data: z.array(accessMetadata), catalogueKinds: z.array(z.string()) }),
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
    input: grantInput,
    output: z.strictObject({ token: delegatedAccessToken, access: accessMetadata }),
    async run(context, input) {
      const refused = await validateGrant(context, input);
      if (refused !== undefined) return refused;
      const { access } = context;
      const issued = await access!.store.create(access!.owner, input.name, grantRights(access!.product, input), input.expiresAt);
      if (issued === undefined) return failure('FORBIDDEN', 'This person cannot issue the token.');
      return { isError: false, answer: issued };
    },
  }),
  operation({
    ...management, id: 'access.revoke', command: ['access', 'revoke'], method: 'DELETE', path: managementPath + '/:id',
    argument: { name: 'id', help: 'Token ID returned by access list', type: 'string', required: true },
    help: 'Revoke a token you issued', example: 'madarch access revoke 155f9750-6f70-440f-97c3-950256355101',
    input: z.strictObject({ id: z.uuid() }), output: accessMetadata, errors: ['TARGET_UNAVAILABLE'],
    async run({ access }, { id }) {
      const revoked = await access!.store.revoke(access!.owner, id);
      return revoked === undefined ? failure('TARGET_UNAVAILABLE', 'No token of yours has that ID.', '/id')
        : { isError: false, answer: revoked };
    },
  }),
  operation({
    ...management, id: 'access.pairing.list', method: 'GET', path: pairingPath,
    help: 'List pending client pairing requests', example: 'Open Access settings in the wiki.',
    input: z.strictObject({}),
    output: z.strictObject({ data: z.array(z.strictObject({
      id: z.uuid(), proposedName: clientName, proposal: pairingProposal.nullable(),
      createdAt: timestamp, expiresAt: timestamp,
    })) }),
    async run({ access }) {
      return { isError: false, answer: { data: await access!.store.pairing.list() } };
    },
  }),
  operation({
    ...management, id: 'access.pairing.approve', method: 'POST', path: pairingPath + '/:id',
    help: 'Approve a pending pairing request with the chosen rights', example: 'Approve a request in the wiki Access settings.',
    input: grantInput.extend({ id: z.uuid() }),
    output: z.strictObject({ id: z.uuid(), name: clientName, rights: accessRights, approvedAt: timestamp }),
    errors: ['TARGET_UNAVAILABLE'],
    async run(context, input) {
      const refused = await validateGrant(context, input);
      if (refused !== undefined) return refused;
      const { owner, product, store } = context.access!;
      const approved = await store.pairing.approve(input.id, owner, input.name, grantRights(product, input), input.expiresAt);
      if (approved === 'invalid-expiry') return failure('INVALID_ARGUMENT', 'The token must expire in the future.', '/expiresAt');
      return approved === undefined ? pendingUnavailable() : { isError: false, answer: approved };
    },
  }),
  operation({
    ...management, id: 'access.pairing.reject', method: 'POST', path: pairingPath + '/:id/reject',
    help: 'Reject a pending pairing request', example: 'Reject a request in the wiki Access settings.',
    input: z.strictObject({ id: z.uuid() }), output: z.strictObject({ id: z.uuid(), rejectedAt: timestamp }),
    errors: ['TARGET_UNAVAILABLE'],
    async run({ access }, { id }) {
      const rejected = await access!.store.pairing.reject(id);
      return rejected === undefined ? pendingUnavailable() : { isError: false, answer: rejected };
    },
  }),
];
