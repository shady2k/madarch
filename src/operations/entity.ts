import { z } from 'zod';
import { operation, type OperationContext } from './contract.js';
import { productAnswer, productErrors } from './product-errors.js';

const kind = z.string().min(1);
const uid = z.string().min(1);
const values = z.record(z.string(), z.json()).optional();
const words = z.string().optional();
const ifRevision = z.string().min(1).refine(value => [...value].every(digit => digit >= '0' && digit <= '9')).optional();
const entity = z.strictObject({
  uid, id: z.string(), revision: z.string(), values: z.record(z.string(), z.json()), assertions: z.array(z.record(z.string(), z.json())),
});
const result = { kind, fields: z.array(z.record(z.string(), z.json())) };
const author = z.strictObject({ id: z.string(), label: z.string() });
const changedEntity = z.strictObject({ ...result, entity, author });
const published = ['published'] as const;
const uidArgument = { name: 'uid', type: 'string', required: true, help: 'Entity UID or short ID' } as const;
const kindArgument = { name: 'kind', type: 'string', required: true, help: 'A kind declared by this product' } as const;
const valueOptions = [
  { name: 'field', type: 'assignments', path: ['values'], help: 'Set a field as name=value (repeatable)', repeat: true },
  { name: 'words', type: 'string', help: 'Keep these exact words with the change' },
] as const;
const revisionOption = { name: 'ifRevision', type: 'string', help: 'Revision returned by the previous read' } as const;

function authored(context: OperationContext, action: 'list' | 'create' | 'update' | 'delete', { kind, ...args }: {
  kind: string; uid?: string; values?: Record<string, unknown>; words?: string; ifRevision?: string;
}) {
  if (context.product === undefined) throw new Error('Published entity operation requires a product.');
  return productAnswer(() => context.product!.authored(action, kind, args));
}

export const entityOperations = [
  operation({
    id: 'entity.list', cli: { command: ['entity', 'list'], argument: kindArgument }, http: { method: 'GET', path: '/api/entities', query: { kind: 'string' } }, permission: 'author', audiences: published,
    help: 'List authored entities of a declared kind', example: 'madarch entity list doc.term --json',
    errors: productErrors,
    input: z.strictObject({ kind }), output: z.strictObject({ ...result, entities: z.array(entity) }),
    run: (context, input) => authored(context, 'list', input),
  }),
  operation({
    id: 'entity.create', cli: { command: ['entity', 'create'], argument: kindArgument, options: valueOptions, stdin: true }, http: { method: 'POST', path: '/api/entities', successStatus: 201 }, permission: 'author', audiences: published,
    help: 'Create one authored entity', example: 'madarch entity create doc.term --field title=Queue',
    errors: productErrors,
    input: z.strictObject({ kind, values, words }), output: changedEntity, run: (context, input) => authored(context, 'create', input),
  }),
  operation({
    id: 'entity.update', cli: { command: ['entity', 'update'], argument: kindArgument, trailingArgument: uidArgument, options: [...valueOptions, revisionOption], stdin: true }, http: { method: 'PATCH', path: '/api/entities/:uid', revision: true }, permission: 'author', audiences: published,
    help: 'Update one authored entity', example: 'madarch entity update doc.term <uid> --field title=Queue --if-revision 10',
    errors: productErrors,
    input: z.strictObject({ uid, kind, values, words, ifRevision }), output: changedEntity, run: (context, input) => authored(context, 'update', input),
  }),
  operation({
    id: 'entity.delete', cli: { command: ['entity', 'delete'], argument: kindArgument, trailingArgument: uidArgument, options: [valueOptions[1], revisionOption], stdin: true }, http: { method: 'DELETE', path: '/api/entities/:uid', revision: true }, permission: 'author', audiences: published,
    help: 'Delete one authored entity', example: 'madarch entity delete doc.term <uid> --if-revision 10',
    errors: productErrors,
    input: z.strictObject({ uid, kind, words, ifRevision }), output: changedEntity, run: (context, input) => authored(context, 'delete', input),
  }),
  operation({
    id: 'entity.import', cli: { command: ['entity', 'import'] }, http: { method: 'POST', path: '/api/entities:import' }, permission: 'author', audiences: published,
    help: 'Import authored entities from the product’s declared Markdown sources', example: 'madarch entity import --json',
    input: z.strictObject({}), output: z.record(z.string(), z.json()), errors: productErrors,
    run: context => productAnswer(() => context.product!.importAuthored()),
  }),
];
