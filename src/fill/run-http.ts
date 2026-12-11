import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SUBMISSION_MESSAGE_BYTES } from './agent-submit.js';
import type { UnitToolAnswer } from './commands/types.js';
import type { AgentPhaseRecorder } from './agent-phase.js';

export interface FillRunEndpoint {
  readonly url: string;
  readonly token: string;
}

/** What the listener keeps beside the attempt it serves: the phase record of the commands it answers (ALX-3711). */
export interface FillRunHttpOptions {
  readonly phases?: AgentPhaseRecorder;
}

/** Each listener owns one fresh credential for one live attempt of the named run. */
export function startFillRunHttp(
  runId: string,
  signal: AbortSignal | undefined,
  dispatch: (command: string, input: unknown, inputError?: string, stdin?: string) => Promise<UnitToolAnswer>,
  options: FillRunHttpOptions = {},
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
      // The standard input is kept as the agent sent it, past the parse: a refusal's replay answers the same bytes
      // (ALX-3711), so the text is what the listener holds and the value is what the command reads.
      let stdin: string;
      try {
        stdin = await request.text();
      } catch {
        return refuse(400, 'The request body cannot be read.');
      }
      let input: unknown;
      let inputError: string | undefined;
      try {
        input = JSON.parse(stdin) as unknown;
      } catch {
        inputError = `${import.meta.path}:57: Expected one JSON value.`;
      }
      const command = `${group}/${name}`;
      const current = pending.then(async () => {
        if (closing !== undefined || signal?.aborted) return refuse(410, 'The fill attempt has ended.');
        const event = options.phases?.begin({ command, tool: name, stdin });
        try {
          const result = await dispatch(command, input, inputError, stdin);
          const body = result.note === undefined ? result.answer : { ...Object(result.answer), note: result.note };
          event?.answer({ answer: result.answer, isError: result.isError, ...(inputError === undefined ? {} : { inputError }) });
          return Response.json(body, { status: inputError !== undefined ? 400 : result.isError ? 422 : 200 });
        } catch (error) {
          event?.failed(error);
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
