import { accessOperations } from './access.js';
import { accessAction } from '../delegated-access.js';
import { z } from 'zod';
import { credentialHelp } from './credentials.js';
import { attemptReadOperations } from './attempt-read.js';
import { attemptSubmit } from './attempt-submit.js';
import { pluginCheck, pluginRun } from './plugin.js';
import { pluginStdioOperations } from './plugin-stdio.js';
import { entityOperations } from './entity.js';
import { unitOperations } from './fill-unit.js';
import { workOperations } from './work.js';
import { fillOperations } from './fill.js';
import { graphSchema, graphSearch, graphShow, graphText } from './graph.js';
import { failure, operation, operationErrorCode, operationMethods, operationPermissions, type Operation, type OperationContext } from './contract.js';

const description = z.strictObject({
  id: z.string(), command: z.array(z.string()).optional(), method: z.enum(operationMethods).optional(), path: z.string().optional(), stdio: z.literal(true).optional(),
  help: z.string(), example: z.string(), permission: z.enum(operationPermissions), success: z.number(),
  delegation: z.strictObject({ action: accessAction, scope: z.enum(['all', 'kind', 'none']) }).optional(),
  input: z.record(z.string(), z.json()), output: z.record(z.string(), z.json()),
  error: z.record(z.string(), z.json()), errors: z.array(operationErrorCode),
});

const describe = operation({
  id: 'operations.list', command: ['describe'], method: 'GET', path: '/api/operations', permission: 'discover', stdio: {}, audiences: ['published', 'plugin', 'local'],
  delegation: { action: 'read', kinds: 'none' },
  help: 'List the operations available in this context. ' + credentialHelp, example: 'madarch describe --json',
  input: z.strictObject({}), output: z.strictObject({ data: z.array(description) }),
  async run(context) { return { isError: false, answer: { data: visibleOperations(context).map(entry => describeOperation(entry, context)) } }; },
});

const describeOne = operation({
  id: 'operations.describe', command: ['describe'], method: 'GET', path: '/api/operations/:operationId', permission: 'discover', stdio: {}, audiences: ['published', 'plugin', 'local'],
  delegation: { action: 'read', kinds: 'none' },
  help: 'Describe one operation available in this context. ' + credentialHelp, example: 'madarch describe graph.search --json',
  argument: { name: 'operationId', type: 'string', help: 'Stable operation ID' },
  input: z.strictObject({ operationId: z.string().min(1) }), output: z.strictObject({ data: description }),
  async run(context, { operationId }) {
    const found = visibleOperations(context).find(entry => entry.id === operationId);
    if (found === undefined) return failure('OPERATION_UNAVAILABLE', 'No visible operation has that ID.', '/operationId');
    return { isError: false, answer: { data: describeOperation(found, context) } };
  },
});

export const operations: readonly Operation[] = [graphSchema, graphSearch, graphShow, graphText, ...attemptReadOperations, attemptSubmit, ...fillOperations, ...unitOperations, ...entityOperations, ...accessOperations, ...workOperations, describe, describeOne, pluginCheck, pluginRun, ...pluginStdioOperations];

export function visibleOperations(context: OperationContext): readonly Operation[] {
  return operations.filter(entry => entry.allowed(context));
}

export function describeOperation(entry: Operation, context?: OperationContext) {
  return {
    id: entry.id, ...(context?.audience === 'plugin' ? { stdio: true as const } : { ...(entry.command === undefined ? {} : { command: [...entry.command] }), ...(context?.audience === 'local' ? {} : { method: entry.method, path: entry.path }) }),
    help: entry.help, example: context?.audience === 'plugin' ? JSON.stringify(entry.id === 'operations.describe' ? { operationId: 'operations.list' } : {}) : entry.example, permission: entry.permission, success: entry.successStatus ?? 200, errors: [...entry.errors],
    ...(entry.delegation === undefined ? {} : { delegation: entry.delegation }),
    input: entry.inputDescription(context),
    output: z.toJSONSchema(entry.output),
    error: z.toJSONSchema(entry.error),
  };
}
