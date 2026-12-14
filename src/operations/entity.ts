import { delegatedAttribution } from '../delegated-access.js';
import { isCanonicalUuid } from '../graph/uid.js';
import { z } from 'zod';
import { operation, type OperationContext } from './contract.js';
import { productAnswer, productErrors } from './product-errors.js';

const kind = z.string().min(1);
const uid = z.string().min(1);
const values = z.record(z.string(), z.json()).optional();
const words = z.string().optional();
const ifRevision = z.string().min(1).refine(value => [...value].every(digit => digit >= '0' && digit <= '9')).optional();
const link = z.strictObject({
  edge: z.string().min(1),
  target: z.string().refine(isCanonicalUuid, 'Supply a canonical entity UID.'),
  side: z.enum(['from', 'to']).optional(),
  discriminator: z.string().min(1).optional(),
  values: z.record(z.string(), z.json()).optional(),
});
const links = z.array(link).optional();
const entity = z.strictObject({
  uid, id: z.string(), revision: z.string(), values: z.record(z.string(), z.json()), assertions: z.array(z.record(z.string(), z.json())),
});
const result = { kind, fields: z.array(z.record(z.string(), z.json())) };
const author = z.strictObject({ id: z.string(), label: z.string() });
const changedEntity = z.strictObject({ ...result, entity, author, delegation: delegatedAttribution.optional() });
const published = ['published'] as const;
const uidArgument = { name: 'uid', type: 'string', required: true, help: 'Entity UID or short ID' } as const;
const kindArgument = { name: 'kind', type: 'string', required: true, help: 'A kind declared by this product' } as const;
const valueOptions = [
  { name: 'field', type: 'assignments', path: ['values'], help: 'Set a field as name=value (repeatable)', repeat: true },
  { name: 'words', type: 'string', help: 'Keep these exact words with the change' },
] as const;
const revisionOption = { name: 'ifRevision', type: 'string', help: 'Revision returned by the previous read' } as const;
const linkOption = { name: 'link', type: 'string', path: ['links'], repeatJson: true, help: 'Link an existing entity through a declared edge as JSON (repeatable)' } as const;

function authored(context: OperationContext, action: 'list' | 'create' | 'update' | 'delete', { kind, ...args }: {
  kind: string; uid?: string; values?: Record<string, unknown>; words?: string; ifRevision?: string;
  keyEdges?: Record<string, string>; links?: { edge: string; target: string; side?: 'from' | 'to'; discriminator?: string; values?: Record<string, unknown> }[];
  catalogueRevision?: string;
}) {
  if (context.product === undefined) throw new Error('Published entity operation requires a product.');
  const grant = context.delegated;
  const delegation = grant === undefined || action === 'list' ? undefined : {
    kinds: grant.rights.kinds,
    attribution: { id: grant.tokenId, client: grant.clientName, delegatedBy: grant.ownerId, confirmedBy: 'delegated-token' as const },
  };
  return productAnswer(() => action === 'list'
    ? context.product!.authored(action, kind, args)
    : context.withOwnerName!(name => context.product!.authored(action, kind, args, name, delegation)));
}

export const entityOperations = [
  operation({
    id: 'entity.list', command: ['entity', 'list'], method: 'GET', path: '/api/entities', permission: 'author', audiences: published,
    delegation: { action: 'read', kinds: input => [input.kind] },
    help: 'List authored entities of a declared kind', example: 'madarch entity list doc.term --json',
    argument: kindArgument, query: { kind: 'string' }, errors: productErrors,
    input: z.strictObject({ kind }), output: z.strictObject({ ...result, entities: z.array(entity) }),
    run: (context, input) => authored(context, 'list', input),
  }),
  operation({
    id: 'entity.create', command: ['entity', 'create'], method: 'POST', path: '/api/entities', permission: 'author', audiences: published,
    delegation: { action: 'create', kinds: input => [input.kind] },
    help: 'Create one authored entity', example: 'madarch entity create doc.term --field title=Queue',
    argument: kindArgument, options: [...valueOptions,
      { name: 'keyEdge', type: 'assignments', path: ['keyEdges'], help: 'Set a published key edge as role=parent-uid (repeatable)', repeat: true },
      linkOption,
      { name: 'catalogueRevision', type: 'string', help: 'Require the catalogue revision returned by graph schema' },
    ], stdin: true, errors: productErrors, successStatus: 201,
    input: z.strictObject({
      kind, values, words, links,
      keyEdges: z.record(z.string().min(1), z.string().refine(isCanonicalUuid, 'Supply a canonical parent UID.')).optional(),
      catalogueRevision: z.string().min(1).optional(),
    }), output: changedEntity, run: (context, input) => authored(context, 'create', input),
  }),
  operation({
    id: 'entity.update', command: ['entity', 'update'], method: 'PATCH', path: '/api/entities/:uid', permission: 'author', audiences: published,
    delegation: { action: 'update', kinds: input => [input.kind] },
    help: 'Update one authored entity', example: 'madarch entity update doc.term <uid> --field title=Queue --if-revision 10',
    argument: kindArgument, trailingArgument: uidArgument, options: [...valueOptions, revisionOption, linkOption], stdin: true, revision: true, errors: productErrors,
    input: z.strictObject({ uid, kind, values, words, links, ifRevision }), output: changedEntity, run: (context, input) => authored(context, 'update', input),
  }),
  operation({
    id: 'entity.delete', command: ['entity', 'delete'], method: 'DELETE', path: '/api/entities/:uid', permission: 'author', audiences: published,
    delegation: { action: 'delete', kinds: input => [input.kind] },
    help: 'Delete one authored entity', example: 'madarch entity delete doc.term <uid> --if-revision 10',
    argument: kindArgument, trailingArgument: uidArgument, options: [valueOptions[1], revisionOption], stdin: true, revision: true, errors: productErrors,
    input: z.strictObject({ uid, kind, words, ifRevision }), output: changedEntity, run: (context, input) => authored(context, 'delete', input),
  }),
  operation({
    id: 'entity.import', command: ['entity', 'import'], method: 'POST', path: '/api/entities:import', permission: 'author', audiences: published,
    help: 'Import authored entities from the product’s declared Markdown sources', example: 'madarch entity import --json',
    input: z.strictObject({}), output: z.record(z.string(), z.json()), errors: productErrors,
    run: context => productAnswer(() => context.withOwnerName!(name => context.product!.importAuthored(name))),
  }),
];
