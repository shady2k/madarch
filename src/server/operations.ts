import type { Hono } from 'hono';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import { failure, operationError, type Operation, type OperationContext } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { describeOperation, visibleOperations } from '../operations/registry.js';

const errorStatuses = {
  INVALID_ARGUMENT: 400, OPERATION_UNAVAILABLE: 404, ATTEMPT_ENDED: 410, INVALID_TOKEN: 401,
  INTERNAL: 500, FORBIDDEN: 403, UNSUPPORTED_MEDIA_TYPE: 415, REVISION_CONFLICT: 412, CONFLICT: 409, RESERVATION_REFUSED: 409, CURSOR_STALE: 409, TARGET_UNAVAILABLE: 404, CATALOGUE_UNAVAILABLE: 503,
} as const;

export function operationResponse(result: UnitToolAnswer, statusCode = 200): Response {
  if (!result.isError) return Response.json(result.answer, { status: statusCode });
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
  const entries = visibleOperations(scope).flatMap(entry => entry.http === undefined ? [] : [{ entry, http: entry.http }]);
  for (const { entry, http } of entries) app.on(http.method, http.path, async context => {
    const respond = async (): Promise<Response> => {
      try {
        const { raw } = context.req;
        const params = context.req.param();
        const bodyMethod = http.method !== 'GET';
        if (bodyMethod && (entry.permission === 'author' || entry.permission === 'work')) {
          const site = raw.headers.get('sec-fetch-site');
          if (site !== null && site !== 'same-origin' && site !== 'none') {
            return operationResponse(failure('FORBIDDEN', 'Use the product\u2019s own site to perform this operation.'));
          }
        }
        let input: Record<string, unknown>;
        if (bodyMethod) {
          if ((entry.permission === 'author' || entry.permission === 'work') && new URL(raw.url).search !== '') {
            return operationResponse(failure('INVALID_ARGUMENT', 'Supply operation fields in the JSON body.', ''));
          }
          if (raw.body === null && http.method === 'DELETE') input = {};
          else {
            const type = raw.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
            if ((entry.permission === 'author' || entry.permission === 'work') && type !== 'application/json') return operationResponse(failure('UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.'));
            let body: unknown;
            try { body = await context.req.json(); }
            catch { return operationResponse(failure('INVALID_ARGUMENT', 'Expected one JSON request body.', '')); }
            if (body === null || typeof body !== 'object' || Array.isArray(body)) {
              return operationResponse(failure('INVALID_ARGUMENT', 'Expected one JSON object.', ''));
            }
            input = body as Record<string, unknown>;
          }
          if (http.revision) {
            const match = raw.headers.get('if-match');
            if (match !== null) {
              if (match.length < 3 || !match.startsWith('"') || !match.endsWith('"') || Object.hasOwn(input, 'ifRevision')) {
                return operationResponse(failure('INVALID_ARGUMENT', 'Supply one quoted If-Match revision or ifRevision.', '/ifRevision'));
              }
              input.ifRevision = match.slice(1, -1);
            }
          }
        } else {
          input = Object.fromEntries(Object.entries(context.req.queries()).map(([key, values = []]) => {
            const type = http.query !== undefined && Object.hasOwn(http.query, key) ? http.query[key] : undefined;
            return [key, type === 'strings' ? values : values.length === 1 && type !== undefined ? decodeValue(values[0]!, type) : values];
          }));
        }
        for (const [name, value] of Object.entries(params)) {
          if (Object.hasOwn(input, name)) return operationResponse(failure('INVALID_ARGUMENT', 'Supply this field in the URL path.', '/' + name));
          input[name] = value;
        }
        const result = await entry.dispatch(scope, input);
        const response = operationResponse(result, http.successStatus ?? 200);
        if (!result.isError && entry.permission === 'author') {
          const revision = (result.answer as { entity?: { revision?: string } }).entity?.revision;
          if (revision !== undefined) response.headers.set('ETag', `"${revision}"`);
        }
        return response;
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
    for (const { entry, http } of entries) {
      const described = describeOperation(entry);
      const path = operationPath(http.path, name => `{${name}}`);
      const schemaRef = (name: 'input' | 'output' | 'error', schema = described[name]) => {
        const key = `${entry.id}.${name}`;
        const ref = `#/components/schemas/${key}`;
        schemas[key] = JSON.parse(JSON.stringify(schema, (property, value) =>
          property === '$ref' && typeof value === 'string' && value.startsWith('#') ? ref + value.slice(1) : value));
        return { $ref: ref };
      };
      const properties = described.input.properties;
      const required = described.input['required'] as string[] | undefined;
      const queryOrPath = Object.entries(properties ?? {}).filter(([name]) => http.method === 'GET' || path.includes(`{${name}}`));
      const bodyProperties = Object.fromEntries(Object.entries(properties ?? {}).filter(([name]) => !path.includes(`{${name}}`)));
      const bodyRequired = required?.filter(name => Object.hasOwn(bodyProperties, name)) ?? [];
      (paths[path] ??= {})[http.method.toLowerCase()] = {
        operationId: entry.id, description: entry.help,
        parameters: queryOrPath.map(([name, schema]) => ({
          name, in: path.includes(`{${name}}`) ? 'path' : 'query', required: path.includes(`{${name}}`) || (required?.includes(name) ?? false), schema,
        })),
        ...(http.method === 'GET' || (http.method === 'DELETE' && Object.keys(bodyProperties).length === 0) ? {} : {
          requestBody: {
            required: http.method !== 'DELETE' || bodyRequired.length > 0,
            content: { 'application/json': { schema: schemaRef('input', { ...described.input, properties: bodyProperties, required: bodyRequired }) } },
          },
        }),
        responses: {
          [http.successStatus ?? 200]: { description: 'Success', content: { 'application/json': { schema: schemaRef('output') } } },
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
