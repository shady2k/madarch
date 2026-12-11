import { z } from 'zod';
import { entityOperations } from './entity.js';
import { workOperations } from './work.js';
import { graphSchema, graphSearch, graphShow, graphText } from './graph.js';
import { failure, operation, operationErrorCode, operationMethods, operationPermissions, type Operation, type OperationContext } from './contract.js';

const description = z.strictObject({
  id: z.string(), command: z.array(z.string()), method: z.enum(operationMethods), path: z.string(),
  help: z.string(), example: z.string(), permission: z.enum(operationPermissions),
  input: z.record(z.string(), z.json()), output: z.record(z.string(), z.json()),
  error: z.record(z.string(), z.json()), errors: z.array(operationErrorCode),
});

const describe = operation({
  id: 'operations.list', command: ['describe'], method: 'GET', path: '/api/operations', permission: 'discover',
  help: 'List the operations available in this context', example: 'madarch describe --json',
  input: z.strictObject({}), output: z.strictObject({ data: z.array(description) }),
  async run(context) { return { isError: false, answer: { data: visibleOperations(context).map(describeOperation) } }; },
});

const describeOne = operation({
  id: 'operations.describe', command: ['describe'], method: 'GET', path: '/api/operations/:operationId', permission: 'discover',
  help: 'Describe one operation available in this context', example: 'madarch describe graph.search --json',
  argument: { name: 'operationId', type: 'string', help: 'Stable operation ID' },
  input: z.strictObject({ operationId: z.string().min(1) }), output: z.strictObject({ data: description }),
  async run(context, { operationId }) {
    const found = visibleOperations(context).find(entry => entry.id === operationId);
    if (found === undefined) return failure('OPERATION_UNAVAILABLE', 'No visible operation has that ID.', '/operationId');
    return { isError: false, answer: { data: describeOperation(found) } };
  },
});

export const operations: readonly Operation[] = [graphSchema, graphSearch, graphShow, graphText, ...entityOperations, ...workOperations, describe, describeOne];

export function visibleOperations(context: OperationContext): readonly Operation[] {
  return operations.filter(entry => entry.allowed(context));
}

export function describeOperation(entry: Operation) {
  return {
    id: entry.id, command: [...entry.command], method: entry.method, path: entry.path,
    help: entry.help, example: entry.example, permission: entry.permission, errors: [...entry.errors],
    input: z.toJSONSchema(entry.input, { io: 'input' }),
    output: z.toJSONSchema(entry.output),
    error: z.toJSONSchema(entry.error),
  };
}
