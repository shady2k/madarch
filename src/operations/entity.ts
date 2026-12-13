import { z } from 'zod';
import { operation, type OperationContext } from './contract.js';
import { productAnswer, productErrors } from './product-errors.js';

const kind = z.string().min(1);
const uid = z.string().min(1);
const values = z.record(z.string(), z.json()).optional();
const words = z.string().optional();
const keyEdges = z.record(z.string(), z.string().min(1)).optional();
const ifRevision = z.string().min(1).refine(value => [...value].every(digit => digit >= '0' && digit <= '9')).optional();
const entity = z.strictObject({
  uid, id: z.string(), revision: z.string(), values: z.record(z.string(), z.json()), assertions: z.array(z.record(z.string(), z.json())),
});
const result = { kind, fields: z.array(z.record(z.string(), z.json())) };
const author = z.strictObject({ id: z.string(), label: z.string() });
const changedEntity = z.strictObject({ ...result, entity, author, initiator: author.optional() });
const published = ['published'] as const;
const uidArgument = { name: 'uid', type: 'string', required: true, help: 'Entity UID or short ID' } as const;
const kindArgument = { name: 'kind', type: 'string', required: true, help: 'A kind declared by this product' } as const;
const valueOptions = [
  { name: 'field', type: 'assignments', path: ['values'], help: 'Set a field as name=value (repeatable)', repeat: true },
  { name: 'words', type: 'string', help: 'Keep these exact words with the change' },
] as const;
const revisionOption = { name: 'ifRevision', type: 'string', help: 'Revision returned by the previous read' } as const;

function authored(context: OperationContext, action: 'list' | 'create' | 'update' | 'delete', { kind, ...args }: {
  kind: string; uid?: string; values?: Record<string, unknown>; words?: string; ifRevision?: string; keyEdges?: Record<string, string>;
}, authorization?: string | null) {
  if (context.product === undefined) throw new Error('Published entity operation requires a product.');
  return productAnswer(() => context.product!.authored(action, kind, args,
    action === 'list' ? undefined : { authorization: authorization ?? null }));
}

export const entityOperations = [
  operation({
    id: 'entity.list', command: ['entity', 'list'], method: 'GET', path: '/api/entities', permission: 'author', audiences: published,
    help: 'List authored entities of a declared kind', example: 'madarch entity list doc.term --json',
    argument: kindArgument, query: { kind: 'string' }, errors: productErrors,
    input: z.strictObject({ kind }), output: z.strictObject({ ...result, entities: z.array(entity) }),
    run: (context, input) => authored(context, 'list', input),
  }),
  operation({
    id: 'entity.create', command: ['entity', 'create'], method: 'POST', path: '/api/entities', permission: 'author', audiences: published,
    help: 'Create one authored entity with the product’s OpenBot key. Set MADARCH_OPENBOT_KEY_FILE to use a different key file.',
    example: "madarch entity create doc.use-case --field identifier=UC-1 --field 'name=Inspect a report'",
    argument: kindArgument, options: [...valueOptions,
      { name: 'keyEdge', type: 'assignments', path: ['keyEdges'], help: 'Set a declared key edge as role=parent-uid (repeatable)', repeat: true },
    ], stdin: true, errors: productErrors, successStatus: 201,
    input: z.strictObject({ kind, values, words, keyEdges }), output: changedEntity, run: (context, input, invocation) => authored(context, 'create', input, invocation.authorization),
  }),
  operation({
    id: 'entity.update', command: ['entity', 'update'], method: 'PATCH', path: '/api/entities/:uid', permission: 'author', audiences: published,
    help: 'Update one authored entity', example: 'madarch entity update doc.term <uid> --field title=Queue --if-revision 10',
    argument: kindArgument, trailingArgument: uidArgument, options: [...valueOptions, revisionOption], stdin: true, revision: true, errors: productErrors,
    input: z.strictObject({ uid, kind, values, words, ifRevision }), output: changedEntity, run: (context, input, invocation) => authored(context, 'update', input, invocation.authorization),
  }),
  operation({
    id: 'entity.delete', command: ['entity', 'delete'], method: 'DELETE', path: '/api/entities/:uid', permission: 'author', audiences: published,
    help: 'Delete one authored entity', example: 'madarch entity delete doc.term <uid> --if-revision 10',
    argument: kindArgument, trailingArgument: uidArgument, options: [valueOptions[1], revisionOption], stdin: true, revision: true, errors: productErrors,
    input: z.strictObject({ uid, kind, words, ifRevision }), output: changedEntity, run: (context, input, invocation) => authored(context, 'delete', input, invocation.authorization),
  }),
  operation({
    id: 'entity.import', command: ['entity', 'import'], method: 'POST', path: '/api/entities:import', permission: 'author', audiences: published,
    help: 'Import authored entities from the product’s declared Markdown sources', example: 'madarch entity import --json',
    input: z.strictObject({}), output: z.record(z.string(), z.json()), errors: productErrors,
    run: (context, _input, invocation) => productAnswer(async () => {
      context.product!.requireOpenBot(invocation.authorization ?? null, 'import');
      throw new Error('The import transport must not admit an OpenBot grant.');
    }),
  }),
];
