import { z } from 'zod';
import { entityOperations } from './entity.js';
import { workOperations } from './work.js';
import { graphSchema, graphSearch, graphShow, graphText } from './graph.js';
import { pluginCheck, pluginRun } from './plugin.js';
import { pluginStdioOperations } from './plugin-stdio.js';
import { operationPermission, operationMethods, failure, operation, operationErrorCode, type Operation, type OperationContext } from './contract.js';

const description = z.strictObject({
  id: z.string(), command: z.array(z.string()).optional(), method: z.enum(operationMethods).optional(), path: z.string().optional(), stdio: z.literal(true).optional(),
  help: z.string(), example: z.string(), permission: operationPermission,
  input: z.record(z.string(), z.json()), output: z.record(z.string(), z.json()),
  error: z.record(z.string(), z.json()), errors: z.array(operationErrorCode),
});

const describe = operation({
  id: 'operations.list', cli: { command: ['describe'] }, http: { method: 'GET', path: '/api/operations' },
  stdio: {}, permission: 'discover', audiences: ['published', 'attempt', 'plugin', 'local'],
  help: 'List the operations available in this context', example: 'madarch describe --json',
  input: z.strictObject({}), output: z.strictObject({ data: z.array(description) }),
  async run(context) { return { isError: false, answer: { data: visibleOperations(context).map(entry => describeOperation(entry, context.audience)) } }; },
});

const describeOne = operation({
  id: 'operations.describe', http: { method: 'GET', path: '/api/operations/:operationId' },
  stdio: {}, permission: 'discover', audiences: ['published', 'attempt', 'plugin', 'local'],
  help: 'Describe one operation available in this context', example: 'madarch describe graph.search --json',
  cli: { command: ['describe'], argument: { name: 'operationId', type: 'string', help: 'Stable operation ID' } },
  input: z.strictObject({ operationId: z.string().min(1) }), output: z.strictObject({ data: description }),
  async run(context, { operationId }) {
    const found = visibleOperations(context).find(entry => entry.id === operationId);
    if (found === undefined) return failure('OPERATION_UNAVAILABLE', 'No visible operation has that ID.', '/operationId');
    return { isError: false, answer: { data: describeOperation(found, context.audience) } };
  },
});

export const operations: readonly Operation[] = [graphSchema, graphSearch, graphShow, graphText, ...entityOperations, ...workOperations, describe, describeOne, pluginCheck, pluginRun, ...pluginStdioOperations];

export function visibleOperations(context: OperationContext): readonly Operation[] {
  return operations.filter(entry => entry.allowed(context));
}

export function describeOperation(entry: Operation, audience: OperationContext['audience'] = 'published') {
  return {
    id: entry.id,
    ...(audience === 'plugin' ? { stdio: true as const } : entry.cli === undefined ? {} : { command: [...entry.cli.command] }),
    ...((audience === 'published' || audience === 'attempt') && entry.http !== undefined ? { method: entry.http.method, path: entry.http.path } : {}),
    help: entry.help, example: audience === 'plugin' && entry.permission === 'discover'
      ? JSON.stringify(entry.cli?.argument === undefined ? {} : { operationId: 'operations.list' }) : entry.example, permission: entry.permission, errors: [...entry.errors],
    input: z.toJSONSchema(entry.input, { io: 'input' }),
    output: z.toJSONSchema(entry.output),
    error: z.toJSONSchema(entry.error),
  };
}
