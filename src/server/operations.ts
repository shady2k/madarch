import type { Hono } from 'hono';
import { stripEngineLocation } from './engine-location.js';
import type { UnitToolAnswer } from '../fill/commands/types.js';
import { attemptUnitPathValue, failure, operationError, operationNoteHeader, operationPathValue, suppliedAuthorship, type Operation, type OperationContext } from '../operations/contract.js';
import { decodeValue, operationPath } from '../operations/http-values.js';
import { describeOperation, visibleOperations } from '../operations/registry.js';

const errorStatuses = {
  INVALID_ARGUMENT: 400, OPERATION_UNAVAILABLE: 404, ATTEMPT_ENDED: 410, INVALID_TOKEN: 401,
  FILL_CONFLICT: 409, FILL_PLAN_CHANGED: 409, FILL_AGENT_REQUIRED: 409, ATTEMPT_MISMATCH: 409, CROSS_SITE: 403,
  INTERNAL: 500, FORBIDDEN: 403, UNSUPPORTED_MEDIA_TYPE: 415, REVISION_CONFLICT: 412, CONFLICT: 409, PARENT_DELETE_RESTRICTED: 409, RESERVATION_REFUSED: 409, CURSOR_STALE: 409, TARGET_UNAVAILABLE: 404, CATALOGUE_UNAVAILABLE: 503,
  PAIRING_EXPIRED: 410, RATE_LIMITED: 429,
} as const;

export function operationResponse(result: UnitToolAnswer, statusCode = 200): Response {
  const response = result.isError ? refusalResponse(result.answer) : Response.json(result.answer, { status: statusCode });
  // The note rides a refusal as well as an answer: a turn that spent four fifths of its share and reads a refused path
  // must learn it should wrap up from that very answer. A note taken and dropped here is taken for good, and the agent
  // would only hear of the limit when the hard stop cuts it (review ALX-3897).
  if (result.note !== undefined) response.headers.set(operationNoteHeader, encodeURIComponent(result.note));
  return response;
}

/** The refusal of one operation, with the status, cache and retry hints its own code states. */
function refusalResponse(answer: unknown): Response {
  const body = operationError.parse(answer);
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
  resolveScope: (bindings: E['Bindings']) => OperationContext = () => scope,
  allowOpenApi: (bindings: E['Bindings']) => boolean = () => true,
): void {
  const entries = visibleOperations(scope).filter((entry): entry is typeof entry & { method: NonNullable<typeof entry.method>; path: string } => entry.method !== undefined && entry.path !== undefined);
  for (const entry of entries) app.on(entry.method, entry.path, async context => {
    const respond = async (): Promise<Response> => {
      try {
        const { raw } = context.req;
        const params = context.req.param();
        const bodyMethod = entry.method !== 'GET';
        const writesProduct = entry.permission === 'author' || entry.permission === 'work' || entry.permission === 'access';
        if (bodyMethod && scope.audience === 'published') {
          const site = raw.headers.get('sec-fetch-site');
          if (site !== null && site !== 'same-origin' && site !== 'none') {
            return operationResponse(failure(writesProduct ? 'FORBIDDEN' : 'CROSS_SITE', 'Use the product’s own site to perform this operation.'));
          }
        }
        for (const [name, value] of Object.entries(params)) {
          const pathValue = scope.audience === 'attempt' && name === 'unit' ? attemptUnitPathValue : operationPathValue;
          if (!pathValue.safeParse(value).success) {
            return operationResponse(failure('INVALID_ARGUMENT', 'Supply a valid path parameter.', '/' + name));
          }
        }
        const url = new URL(raw.url);
        let input: unknown;
        if (bodyMethod) {
          const selector = url.searchParams.keys().next().value;
          if (selector !== undefined) {
            return operationResponse(failure('INVALID_ARGUMENT', 'Supply operation fields in the JSON body.', '/' + selector));
          }
          if (raw.body === null && (entry.method === 'DELETE' || entry.permission === 'fill')) input = {};
          else {
            const type = raw.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
            if ((writesProduct || entry.permission === 'fill') && type !== 'application/json') {
              return operationResponse(failure('UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.'));
            }
            let body: unknown;
            try { body = await context.req.json(); }
            catch {
              if (scope.invoke === undefined) return operationResponse(failure('INVALID_ARGUMENT', 'Expected one JSON request body.', ''));
            }
            if (scope.invoke === undefined && (body === null || typeof body !== 'object' || Array.isArray(body))) {
              return operationResponse(failure('INVALID_ARGUMENT', 'Expected one JSON object.', ''));
            }
            input = body;
          }
          const authorship = suppliedAuthorship(input);
          if (authorship !== undefined) {
            return operationResponse(failure('INVALID_ARGUMENT', 'The server derives authorship from the credential.', '/' + authorship));
          }
          if (entry.revision) {
            const match = raw.headers.get('if-match');
            if (match !== null) {
              if (match.length < 3 || !match.startsWith('"') || !match.endsWith('"') || Object.hasOwn(input as Record<string, unknown>, 'ifRevision')) {
                return operationResponse(failure('INVALID_ARGUMENT', 'Supply one quoted If-Match revision or ifRevision.', '/ifRevision'));
              }
              (input as Record<string, unknown>).ifRevision = match.slice(1, -1);
            }
          }
        } else {
          const parameters = [...new Set(url.searchParams.keys())];
          const unknown = parameters.find(key => !Object.hasOwn(entry.query ?? {}, key));
          if (unknown !== undefined) return operationResponse(failure('INVALID_ARGUMENT', 'Unknown query parameter.', '/' + unknown));
          input = Object.fromEntries(parameters.map(key => {
            const values = url.searchParams.getAll(key);
            const type = entry.query !== undefined && Object.hasOwn(entry.query, key) ? entry.query[key] : undefined;
            return [key, type === 'strings' ? values : values.length === 1 && type !== undefined ? decodeValue(values[0]!, type) : values];
          }));
        }
        if (!bodyMethod || writesProduct) {
          const fields = input as Record<string, unknown>;
          for (const [name, value] of Object.entries(params)) {
            if (Object.hasOwn(fields, name)) return operationResponse(failure('INVALID_ARGUMENT', 'Supply this field in the URL path.', '/' + name));
            fields[name] = value;
          }
        }
        const result = await entry.dispatch(resolveScope(context.env), input, { params, signal: raw.signal });
        const response = operationResponse(result, entry.successStatus ?? 200);
        if (entry.permission === 'access') response.headers.set('cache-control', 'no-store');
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
    if (!allowOpenApi(context.env)) return operationResponse(failure('FORBIDDEN', 'This grant does not allow access to the full API document.'));
    const extra = new URL(context.req.url).searchParams.keys().next().value;
    if (extra !== undefined) return operationResponse(failure('INVALID_ARGUMENT', 'Unknown query parameter.', '/' + extra));
    const paths: Record<string, Record<string, unknown>> = {};
    const schemas: Record<string, unknown> = {};
    for (const entry of entries) {
      const described = describeOperation(entry, scope);
      const path = operationPath(entry.path, name => `{${name}}`);
      const schemaRef = (name: 'input' | 'output' | 'error', schema = described[name]) => {
        const key = `${entry.id}.${name}`;
        const ref = `#/components/schemas/${key}`;
        schemas[key] = JSON.parse(JSON.stringify(schema, (property, value) =>
          property === '$ref' && typeof value === 'string' && value.startsWith('#') ? ref + value.slice(1) : value));
        return { $ref: ref };
      };
      const properties = described.input.properties as Record<string, unknown> | undefined;
      const required = described.input.required as string[] | undefined;
      const pathParameters: { name: string; in: string; required: boolean; schema: unknown }[] = [];
      operationPath(entry.path, name => {
        pathParameters.push({ name, in: 'path', required: true, schema: properties?.[name] ?? { type: 'string', minLength: 1 } });
        return name;
      });
      const nonPath = Object.entries(properties ?? {}).filter(([name]) => !pathParameters.some(parameter => parameter.name === name));
      const bodyRequired = required?.filter(name => nonPath.some(([key]) => key === name)) ?? [];
      const bodySchema = properties === undefined ? described.input
        : { ...described.input, properties: Object.fromEntries(nonPath), ...(required === undefined ? {} : { required: bodyRequired }) };
      (paths[path] ??= {})[entry.method.toLowerCase()] = {
        operationId: entry.id, description: entry.help,
        parameters: [...pathParameters, ...(entry.method === 'GET' ? nonPath.map(([name, schema]) => ({
          name, in: 'query', required: required?.includes(name) ?? false, schema,
        })) : [])],
        ...(entry.method === 'GET' || (entry.method === 'DELETE' && nonPath.length === 0) ? {} : {
          requestBody: {
            required: entry.method !== 'DELETE' && (entry.permission !== 'fill' || bodyRequired.length > 0 || properties === undefined),
            content: { 'application/json': { schema: schemaRef('input', bodySchema) } },
          },
        }),
        responses: {
          [entry.successStatus ?? 200]: { description: 'Success', content: { 'application/json': { schema: schemaRef('output') } } },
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
