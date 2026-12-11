import type { Hono } from 'hono';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import { failure, operationError, type Operation, type OperationContext } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { describeOperation, visibleOperations } from '../operations/registry.js';

const success = 200;
const errorStatuses = {
  INVALID_ARGUMENT: 400, OPERATION_UNAVAILABLE: 404, ATTEMPT_ENDED: 410, INVALID_TOKEN: 401,
  INTERNAL: 500, CURSOR_STALE: 409, TARGET_UNAVAILABLE: 404, CATALOGUE_UNAVAILABLE: 503,
} as const;

export function operationResponse(result: UnitToolAnswer): Response {
  if (!result.isError) return Response.json(result.answer, { status: success });
  const body = operationError.parse(result.answer);
  const code = body.error.code;
  const status = Object.hasOwn(errorStatuses, code) ? errorStatuses[code as keyof typeof errorStatuses] : 422;
  const response = Response.json(body, { status });
  if (code === 'CATALOGUE_UNAVAILABLE') {
    response.headers.set('cache-control', 'no-store');
    if (body.error.retryable) response.headers.set('retry-after', '1');
  }
  return response;
}

export function mountOperations<E extends import('hono').Env>(
  app: Hono<E>, scope: OperationContext, report?: (error: unknown) => void,
  observe?: (entry: Operation, request: Request, respond: () => Promise<Response>) => Promise<Response>,
): void {
  const entries = visibleOperations(scope);
  for (const entry of entries) app.on(entry.method, entry.path, async context => {
    const respond = async (): Promise<Response> => {
      try {
        let input: unknown;
        if (entry.method === 'POST') {
          try { input = await context.req.json(); }
          catch { return operationResponse(failure('INVALID_ARGUMENT', 'Expected one JSON request body.', '')); }
        } else {
          input = Object.fromEntries([
            ...Object.entries(context.req.queries()).map(([key, values = []]) => {
              const type = entry.query !== undefined && Object.hasOwn(entry.query, key) ? entry.query[key] : undefined;
              return [key, type === 'strings' ? values : values.length === 1 && type !== undefined ? decodeValue(values[0]!, type) : values];
            }),
            ...Object.entries(context.req.param()),
          ]);
        }
        return operationResponse(await entry.dispatch(scope, input));
      } catch (error) {
        report?.(error);
        return operationResponse(failure('INTERNAL', 'The operation could not be completed.'));
      }
    };
    return await (observe === undefined ? respond() : observe(entry, context.req.raw, respond));
  });

  app.get('/api/openapi.json', context => {
    const paths: Record<string, Record<string, unknown>> = {};
    const schemas: Record<string, unknown> = {};
    for (const entry of entries) {
      const described = describeOperation(entry);
      const path = operationPath(entry.path, name => `{${name}}`);
      const schemaRef = (name: 'input' | 'output' | 'error') => {
        const key = `${entry.id}.${name}`;
        const ref = `#/components/schemas/${key}`;
        schemas[key] = JSON.parse(JSON.stringify(described[name], (property, value) =>
          property === '$ref' && typeof value === 'string' && value.startsWith('#') ? ref + value.slice(1) : value));
        return { $ref: ref };
      };
      const properties = described.input['properties'] as Record<string, unknown> | undefined;
      const required = described.input['required'] as string[] | undefined;
      (paths[path] ??= {})[entry.method.toLowerCase()] = {
        operationId: entry.id, description: entry.help,
        parameters: Object.entries(entry.method === 'GET' ? properties ?? {} : {}).map(([name, schema]) => ({
          name, in: path.includes(`{${name}}`) ? 'path' : 'query', required: required?.includes(name) ?? false, schema,
        })),
        ...(entry.method === 'GET' ? {} : { requestBody: { required: true, content: { 'application/json': { schema: schemaRef('input') } } } }),
        responses: {
          200: { description: 'Success', content: { 'application/json': { schema: schemaRef('output') } } },
          default: { description: 'Operation refused', content: { 'application/json': { schema: schemaRef('error') } } },
        },
      };
    }
    return context.json({
      openapi: '3.1.0', info: { title: 'madarch operations', version: '1.0.0' },
      // The document is under /api/, and the operation paths are relative to the product's base.
      servers: [{ url: '../' }], paths, components: { schemas },
    });
  });
}
