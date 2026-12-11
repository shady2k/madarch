import type { Hono } from 'hono';
import { stripEngineLocation } from './engine-location.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import { failure, operationError, type Operation, type OperationContext } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { describeOperation, visibleOperations } from '../operations/registry.js';

const errorStatuses = {
  INVALID_ARGUMENT: 400, OPERATION_UNAVAILABLE: 404, ATTEMPT_ENDED: 410, INVALID_TOKEN: 401,
  FILL_CONFLICT: 409, FILL_AGENT_REQUIRED: 409, ATTEMPT_MISMATCH: 409, CROSS_SITE: 403, UNSUPPORTED_MEDIA_TYPE: 415,
  INTERNAL: 500, CURSOR_STALE: 409, TARGET_UNAVAILABLE: 404, CATALOGUE_UNAVAILABLE: 503,
} as const;

export function operationResponse(result: UnitToolAnswer, success = 200): Response {
  if (!result.isError) return Response.json(result.answer, { status: success });
  const body = operationError.parse(result.answer);
  body.error.message = stripEngineLocation(body.error.message);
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
          const site = context.req.header('sec-fetch-site');
          if (scope.audience === 'published' && site !== undefined && site !== 'same-origin' && site !== 'none') {
            return operationResponse(failure('CROSS_SITE', 'This operation must be requested from the product’s own site.'));
          }
          const type = context.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
          if (entry.permission === 'fill' && context.req.raw.body === null) {
            input = {};
          } else {
            if (entry.permission === 'fill' && type !== 'application/json') {
              return operationResponse(failure('UNSUPPORTED_MEDIA_TYPE', 'Use Content-Type: application/json.'));
            }
            try { input = await context.req.json(); }
            catch {
              if (scope.invoke === undefined) return operationResponse(failure('INVALID_ARGUMENT', 'Expected one JSON request body.', ''));
            }
          }
        } else {
          const params = context.req.param();
          const queries = context.req.queries();
          const repeated = Object.keys(params).find(name => Object.hasOwn(queries, name));
          if (repeated !== undefined) {
            return operationResponse(failure('INVALID_ARGUMENT', 'Supply this parameter in the path.', '/' + repeated));
          }
          input = Object.fromEntries([
            ...Object.entries(queries).map(([key, values = []]) => {
              const type = entry.query !== undefined && Object.hasOwn(entry.query, key) ? entry.query[key] : undefined;
              return [key, type === 'strings' ? values : values.length === 1 && type !== undefined ? decodeValue(values[0]!, type) : values];
            }),
            ...Object.entries(params),
          ]);
        }
        return operationResponse(await entry.dispatch(scope, input, { params: context.req.param(), signal: context.req.raw.signal }), entry.success);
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
      const described = describeOperation(entry, scope);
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
      const pathParameters: { name: string; in: string; required: boolean; schema: unknown }[] = [];
      operationPath(entry.path, name => {
        pathParameters.push({ name, in: 'path', required: true, schema: properties?.[name] ?? { type: 'string', minLength: 1 } });
        return name;
      });
      (paths[path] ??= {})[entry.method.toLowerCase()] = {
        operationId: entry.id, description: entry.help,
        parameters: [...pathParameters, ...Object.entries(entry.method === 'GET' ? properties ?? {} : {})
          .filter(([name]) => !pathParameters.some(parameter => parameter.name === name))
          .map(([name, schema]) => ({ name, in: 'query', required: required?.includes(name) ?? false, schema }))],
        ...(entry.method === 'GET' ? {} : { requestBody: { required: entry.permission !== 'fill' || required !== undefined && required.length > 0 || properties === undefined, content: { 'application/json': { schema: schemaRef('input') } } } }),
        responses: {
          [entry.success ?? 200]: { description: 'Success', content: { 'application/json': { schema: schemaRef('output') } } },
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
