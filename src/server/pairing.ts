import { isIP } from 'node:net';
import { z } from 'zod';
import type { DelegatedAccess } from '../adapters/delegated-access.js';
import { failure } from '../operations/contract.js';
import { pairingWaitToken } from '../operations/credentials.js';
import { pairingStart } from '../pairing.js';
import { operationResponse } from './operations.js';
import { invalidRequest, issuePath, queryRefusal } from './request-validation.js';

const noStore = { 'cache-control': 'no-store' };
const invalidToken = () => refuse('INVALID_TOKEN', 'Supply a valid pairing wait token.');
const emptyBody = z.strictObject({});
const bodyLength = z.coerce.number().int().min(1).max(2048);

function refuse(code: Parameters<typeof failure>[0], message: string, path?: string): Response {
  const response = operationResponse(failure(code, message, path));
  response.headers.set('cache-control', 'no-store');
  return response;
}

async function readBody<T>(request: Request, schema: z.ZodType<T>, requireLength = false): Promise<T | Response> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    return refuse('UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.', '/content-type');
  }
  const statedLength = request.headers.get('content-length');
  if ((requireLength || statedLength !== null) && !bodyLength.safeParse(statedLength).success) {
    return invalidRequest('/content-length', 'Supply a JSON body between 1 and 2048 bytes.');
  }
  const reader = request.body?.getReader();
  if (reader === undefined) return invalidRequest('', 'Expected one JSON request body.');
  let input: unknown;
  try {
    const bytes = new Uint8Array(2048);
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.length > bytes.length) {
        await reader.cancel();
        return invalidRequest('/content-length', 'Supply a JSON body between 1 and 2048 bytes.');
      }
      bytes.set(chunk.value, length);
      length += chunk.value.length;
    }
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } catch { return invalidRequest('', 'Expected one JSON request body.'); }
  finally { reader.releaseLock(); }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return invalidRequest(issuePath(issue), issue.message);
  }
  return parsed.data;
}

function sourceAddress(peer: string | undefined): string {
  if (peer === undefined) return 'unknown';
  const address = peer.split('%')[0]!;
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return 'unknown';
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const mappedPrefix = '::ffff:';
  if (!canonical.startsWith(mappedPrefix)) return canonical;
  const [highWord, lowWord, extra] = canonical.slice(mappedPrefix.length).split(':');
  if (!highWord || !lowWord || extra !== undefined) return canonical;
  const high = Number.parseInt(highWord, 16);
  const low = Number.parseInt(lowWord, 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function pairingRoutes(store: DelegatedAccess['pairing'] | undefined) {
  return {
    async start(request: Request, url: URL, peer?: string): Promise<Response> {
      if (request.headers.has('authorization')) return invalidToken();
      const query = queryRefusal(url);
      if (query !== undefined) return query;
      const input = await readBody(request, pairingStart, true);
      if (input instanceof Response) return input;
      if (store === undefined) return refuse('OPERATION_UNAVAILABLE', 'Pairing is unavailable.');
      const started = await store.start(sourceAddress(peer), input);
      if (started === 'invalid-expiry') return invalidRequest('/expiresAt', 'The proposed token must expire in the future.');
      if (started === 'limited') return refuse('RATE_LIMITED', 'Too many pairing requests. Try again later.');
      return Response.json(started, { status: 201, headers: noStore });
    },
    async claim(request: Request, url: URL): Promise<Response> {
      const [scheme, value, extra] = request.headers.get('authorization')?.split(' ') ?? [];
      const token = pairingWaitToken.safeParse(value);
      if (scheme?.toLowerCase() !== 'bearer' || extra !== undefined || !token.success) return invalidToken();
      const query = queryRefusal(url);
      if (query !== undefined) return query;
      const input = await readBody(request, emptyBody);
      if (input instanceof Response) return input;
      const claim = await store?.claim(token.data);
      if (claim === undefined || claim === 'invalid') return invalidToken();
      if (claim === 'rejected') return refuse('FORBIDDEN', 'The person rejected this pairing request.');
      if (claim === 'expired') return refuse('PAIRING_EXPIRED', 'The pairing request expired.');
      return Response.json(claim, { status: claim.status === 'pending' ? 202 : 200, headers: noStore });
    },
  };
}
