import { createJSONRPCErrorResponse, createJSONRPCSuccessResponse, JSONRPCServer, type JSONRPCResponse } from 'json-rpc-2.0';
import { z } from 'zod';
import { failure, operationError, type OperationContext } from '../operations/contract.js';
import { operations } from '../operations/registry.js';

const operationParams = z.strictObject({ unitId: z.string().min(1), input: z.unknown() });
export const pluginOperationFrame = z.strictObject({
  jsonrpc: z.literal('2.0'), id: z.union([z.string().min(1), z.int()]),
  method: z.string().min(1), params: operationParams,
});

const server = new JSONRPCServer<OperationContext>();
const unavailable = () => failure('OPERATION_UNAVAILABLE', 'This operation is unavailable in this context.');

function applicationResponse(id: string | number | null, result: Awaited<ReturnType<typeof operations[number]['dispatch']>>) {
  if (!result.isError) return createJSONRPCSuccessResponse(id, result.answer);
  const data = operationError.parse(result.answer);
  data.error.fixHint = 'Call operations.list over stdio for the available operation contracts.';
  return createJSONRPCErrorResponse(id, -32000, data.error.message, data);
}

const entries = new Map(operations.filter(entry => entry.stdio !== undefined).map(entry => [entry.id, entry]));
for (const entry of entries.values()) {
  server.addMethodAdvanced(entry.id, async (request, context) => {
    try {
      return applicationResponse(request.id!, await entry.dispatch(context, request.params.input));
    } catch {
      return applicationResponse(request.id!, failure('INTERNAL', 'The operation could not be completed.'));
    }
  });
}
server.handleMethodNotFound = async request => applicationResponse(request.id!, unavailable());

export async function receivePluginOperation(
  raw: unknown,
  scope: (unitId: string, recordsOutput: boolean) => OperationContext,
): Promise<JSONRPCResponse> {
  const parsed = pluginOperationFrame.safeParse(raw);
  if (!parsed.success || !Object.hasOwn(parsed.data.params, 'input')) {
    const id = raw !== null && typeof raw === 'object' && 'id' in raw ? raw.id : null;
    return createJSONRPCErrorResponse(typeof id === 'string' || typeof id === 'number' ? id : null, -32602, 'Expected operation parameters {unitId,input}.');
  }
  const request = parsed.data;
  const context = scope(request.params.unitId, entries.get(request.method)?.stdio?.recordsOutput === true);
  return (await server.receive(request, context))!;
}
