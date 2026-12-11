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
      if (closing !== undefined || signal?.aborted) return refuse(410, 'The fill attempt has ended.');
      const authorization = request.headers.get('authorization') ?? '';
      const candidate = Buffer.from(authorization, 'utf8');
      if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
        return refuse(401, 'A valid token for this fill attempt is required.');
      }
      const [, group, name, trailing] = new URL(request.url).pathname.split('/');
      if (request.method !== 'POST' || (group !== 'graph' && group !== 'fill') || !name || trailing !== undefined) return refuse(404, 'There is no command at this address.');
      let input: unknown;
      let inputError: string | undefined;
      try {
        input = await request.json();
      } catch {
        inputError = `${import.meta.path}:41: Expected one JSON value.`;
      }
      const command = `${group}/${name}`;
      const current = pending.then(async () => {
        if (closing !== undefined || signal?.aborted) return refuse(410, 'The fill attempt has ended.');
        try {
          const result = await dispatch(command, input, inputError);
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
