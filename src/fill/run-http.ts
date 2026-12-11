import { failure } from '../operations/contract.js';
import { operationResponse } from '../server/operations.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SUBMISSION_MESSAGE_BYTES } from './agent-submit.js';
import type { UnitToolAnswer } from './commands/types.js';

export interface FillRunEndpoint {
  readonly url: string;
  readonly token: string;
}

/** Each listener owns one fresh credential for one live attempt of the named run. */
export function startFillRunHttp(
  runId: string,
  signal: AbortSignal | undefined,
  dispatch: (command: string, input: unknown, inputError?: string) => Promise<UnitToolAnswer>,
  api?: (request: Request) => Response | Promise<Response>,
): FillRunEndpoint & { close(): Promise<void> } {
  if (runId.length === 0) throw new Error(`src/fill/run-http.ts:16 (${import.meta.path}): A fill attempt requires a run identity.`);
  const token = createHmac('sha256', randomBytes(32)).update(runId).digest('hex');
  const expected = Buffer.from(`Bearer ${token}`, 'utf8');
  let closing: Promise<void> | undefined;
  let pending = Promise.resolve();
  function refuse(status: number, message: string) {
    return Response.json({ error: { message: `src/fill/run-http.ts:22 (${import.meta.path}): ${message}` } }, { status });
  }
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: SUBMISSION_MESSAGE_BYTES,
    async fetch(request) {
      if (closing !== undefined || signal?.aborted) return operationResponse(failure('ATTEMPT_ENDED', 'The fill attempt has ended.'));
      const authorization = request.headers.get('authorization') ?? '';
      const candidate = Buffer.from(authorization, 'utf8');
      if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
        return operationResponse(failure('INVALID_TOKEN', 'A valid token for this fill attempt is required.'));
      }
      const path = new URL(request.url).pathname;
      const current = pending.then(async () => {
        if (closing !== undefined || signal?.aborted) return operationResponse(failure('ATTEMPT_ENDED', 'The fill attempt has ended.'));
        if (path.startsWith('/api/') && api !== undefined) return await api(request);
        const [, group, name, trailing] = path.split('/');
        if (request.method !== 'POST' || group !== 'fill' || !name || trailing !== undefined) {
          return operationResponse(failure('OPERATION_UNAVAILABLE', 'There is no operation at this address.'));
        }
        let input: unknown;
        let inputError: string | undefined;
        try { input = await request.json(); }
        catch { inputError = `${import.meta.path}:41: Expected one JSON value.`; }
        try {
          const result = await dispatch(name, input, inputError);
          const body = result.note === undefined ? result.answer : { ...Object(result.answer), note: result.note };
          return Response.json(body, { status: inputError !== undefined ? 400 : result.isError ? 422 : 200 });
        } catch (error) {
          return refuse(500, error instanceof Error ? error.message : String(error));
        }
      });
      pending = current.then(() => undefined, () => undefined);
      return await current;
    },
  });
  const close = () => {
    if (closing !== undefined) return closing;
    signal?.removeEventListener('abort', abort);
    expected.fill(0);
    closing = Promise.resolve(listener.stop(true));
    return closing;
  };
  const abort = () => { void close(); };
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  return { url: listener.url.origin, token, close };
}
