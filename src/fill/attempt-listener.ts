import { failure } from '../operations/contract.js';
import { operationResponse } from '../server/operations.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SUBMISSION_MESSAGE_BYTES } from './agent-submit.js';
import type { AgentPhaseIdentity, AgentPhaseRecorder } from './agent-phase.js';

export interface FillRunEndpoint {
  readonly url: string;
  readonly runId: string;
  readonly unitId: string;
  readonly token: string;
}

/** The header the scoped CLI names the command line the agent typed with, so the record keeps the real argv. */
const ARGV_HEADER = 'x-madarch-argv';
/** The header a replay names the attempt its refusal ran under with; the listener checks it against its own. */
const ATTEMPT_HEADER = 'x-madarch-attempt';
/** The words one command line may name, and the characters one word may take: a longer line is left unrecorded. */
const MAX_ARGV_WORDS = 64;
const MAX_ARGV_WORD_CHARACTERS = 4_096;

/** The command line a client sent, base64url of a JSON array; a line this listener cannot read is no line at all. */
function argvOf(request: Request): readonly string[] | undefined {
  const raw = request.headers.get(ARGV_HEADER);
  if (raw === null || raw === '') return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (!Array.isArray(parsed) || parsed.length > MAX_ARGV_WORDS) return undefined;
    if (!parsed.every((word): word is string => typeof word === 'string' && word.length <= MAX_ARGV_WORD_CHARACTERS)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** The attempt a replay names, as base64url of one JSON object; a value this listener cannot read names no attempt. */
function attemptOf(request: Request): AgentPhaseIdentity | undefined {
  const raw = request.headers.get(ATTEMPT_HEADER);
  if (raw === null || raw === '') return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const held = parsed as Record<string, unknown>;
    if (typeof held['run'] !== 'string' || typeof held['unit'] !== 'string') return undefined;
    const generation = held['generation'];
    const attempt = held['attempt'];
    if (generation !== undefined && typeof generation !== 'number') return undefined;
    if (attempt !== undefined && typeof attempt !== 'number') return undefined;
    return {
      run: held['run'], unit: held['unit'],
      ...(generation === undefined ? {} : { generation }),
      ...(attempt === undefined ? {} : { attempt }),
    };
  } catch {
    return undefined;
  }
}

/** Whether a request names the very attempt this listener serves: the whole identity, and nothing else. */
function sameAttempt(served: AgentPhaseIdentity, named: AgentPhaseIdentity): boolean {
  return served.run === named.run && served.unit === named.unit &&
    served.generation === named.generation && served.attempt === named.attempt;
}

/** Record the attempt's HTTP response after the registered operation or fill command has answered. */
export async function observeAttemptCommand(
  phases: AgentPhaseRecorder | undefined, request: Request, command: string, tool: string,
  respond: () => Response | Promise<Response>, expectedPath = `/${command}`,
): Promise<Response> {
  if (phases === undefined) return await respond();
  const method = request.method === 'GET' ? 'GET' : 'POST';
  const url = new URL(request.url);
  // Path parameters may contain user text. The registry's route template is kept in the trace.
  const submission = tool === 'submit';
  const stdin = submission || expectedPath !== url.pathname ? undefined : method === 'GET'
    ? url.search : await request.clone().text().catch(() => '');
  const argv = submission ? undefined : argvOf(request);
  const event = phases.begin({ command, tool, method, ...(stdin === undefined ? {} : { stdin }), ...(argv === undefined ? {} : { argv }) });
  const response = await respond();
  const answer: unknown = await response.clone().json().catch(() => undefined);
  event.answer({ answer, status: response.status, isError: !response.ok });
  return response;
}

/** Each listener owns one fresh credential for one live attempt of the named run. */
export function startFillRunHttp(
  runId: string,
  unitId: string,
  signal: AbortSignal | undefined,
  api: (request: Request) => Response | Promise<Response>,
  phases?: AgentPhaseRecorder,
): FillRunEndpoint & { close(): Promise<void> } {
  if (runId.length === 0 || unitId.length === 0) throw new Error(`${import.meta.path}: an attempt requires run and unit identities.`);
  const token = createHmac('sha256', randomBytes(32)).update(JSON.stringify([runId, unitId])).digest('hex');
  const expected = Buffer.from(`Bearer ${token}`, 'utf8');
  let closing: Promise<void> | undefined;
  let pending = Promise.resolve();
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
      if (request.headers.has(ATTEMPT_HEADER)) {
        const named = attemptOf(request);
        const served = phases?.identity;
        if (named === undefined || served === undefined || served.run !== runId || served.unit !== unitId ||
          served.generation === undefined || served.attempt === undefined || !sameAttempt(served, named)) {
          return operationResponse(failure('ATTEMPT_MISMATCH', 'The attempt served here is not the one the recorded refusal ran under.'));
        }
      }
      const current = pending.then(async () => {
        if (closing !== undefined || signal?.aborted) return operationResponse(failure('ATTEMPT_ENDED', 'The fill attempt has ended.'));
        return await api(request);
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
  return { url: listener.url.origin, token, runId, unitId, close };
}
