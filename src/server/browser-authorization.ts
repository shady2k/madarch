import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { parse, serialize } from 'hono/utils/cookie';
import { z } from 'zod';
import { browserSessionMaxAge, type BrowserAuthorization } from '../adapters/browser-authorization.js';
import { readLoginApp, serveAppAssets } from './wiki-app.js';

const sessionName = 'madarch-session';
const csrfName = 'madarch-csrf';
const csrfHeader = 'x-madarch-csrf';
const credential = z.base64url().length(43);
const exchangeSchema = z.strictObject({ code: credential });
const daemonQuery = z.strictObject({ nonce: z.uuid() });
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

type MountedRoute = { method: string; path: string };
export type ClassifiedHttpRoute = MountedRoute & { access: 'pre-login' | 'authenticated' };

type Route = (request: Request, url: URL) => Promise<Response> | Response;

function refusal(status: number, code: string, message: string, field?: string): Response {
  return Response.json({ error: { code, message, ...(field === undefined ? {} : { field }) } }, {
    status, headers: { 'cache-control': 'no-store' },
  });
}

function unauthorized(): Response {
  return refusal(401, 'INVALID_TOKEN', 'Sign in using the link printed by madarch start or madarch login.');
}

function invalid(field: string): Response {
  return refusal(400, 'INVALID_ARGUMENT', 'Invalid sign-in request.', field);
}

function csrfToken(session: string): string {
  return createHmac('sha256', session).update('madarch:browser-csrf').digest('base64url');
}

function sameOrigin(request: Request, url: URL): boolean {
  return request.headers.get('origin') === url.origin;
}

function csrfMatches(request: Request, session: string): boolean {
  const token = credential.safeParse(request.headers.get(csrfHeader));
  return token.success && timingSafeEqual(Buffer.from(token.data), Buffer.from(csrfToken(session)));
}

function withSession(response: Response, session: string, secure: boolean): Response {
  const headers = new Headers(response.headers);
  const options = { path: '/', sameSite: 'Lax' as const, secure, maxAge: browserSessionMaxAge };
  headers.append('set-cookie', serialize(sessionName, session, { ...options, httpOnly: true }));
  headers.append('set-cookie', serialize(csrfName, csrfToken(session), options));
  headers.set('cache-control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * This exact method/path table is the whole pre-login surface. Its entries answer at the
 * boundary and never continue into either Hono app. Every other request is authenticated
 * before route matching, redirection, product selection, or the operation registry.
 */
export function createHttpAccess(options: {
  readonly appFolder: string | undefined;
  readonly authorization: BrowserAuthorization;
  readonly daemonToken: string | undefined;
  readonly publicOrigin?: URL;
}) {
  const login = readLoginApp(options.appFolder);
  const routes = new Map<string, Route>([
    ['GET /healthz', (_request, url) => url.search === '' ? new Response(null, { status: 204 }) : invalid('query')],
    ['GET /api/daemon', (_request, url) => {
      const token = options.daemonToken;
      const parsed = daemonQuery.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success || url.searchParams.size !== 1) return invalid('nonce');
      if (token === undefined || token === '') return new Response(null, { status: 404 });
      return Response.json({ proof: createHmac('sha256', token).update(parsed.data.nonce).digest('hex') }, {
        headers: { 'cache-control': 'no-store' },
      });
    }],
    ['GET /login', (_request, url) => {
      if (url.search !== '') return invalid('query');
      if (login.html === undefined) return refusal(503, 'INTERNAL', 'The sign-in screen is unavailable. Rebuild the wiki app.');
      return new Response(login.html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      });
    }],
    ['POST /api/login', async (request, url) => {
      if (url.search !== '') return invalid('query');
      if (!sameOrigin(request, url)) return refusal(403, 'FORBIDDEN', 'Confirm sign-in on this site.');
      if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        return refusal(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.', 'content-type');
      }
      const length = z.coerce.number().int().min(1).max(512).safeParse(request.headers.get('content-length'));
      if (!length.success) return invalid('content-length');
      const input = exchangeSchema.safeParse(await request.json().catch(() => undefined));
      if (!input.success) return invalid(input.error.issues[0]?.path.join('.') || 'body');
      const session = await options.authorization.exchange(input.data.code);
      if (session === undefined) return unauthorized();
      return withSession(new Response(null, { status: 204 }), session, url.protocol === 'https:');
    }],
  ]);
  for (const path of login.assets) routes.set('GET ' + path, (_request, url) => {
    if (url.search !== '') return invalid('query');
    return serveAppAssets(options.appFolder!, path) ?? new Response(null, { status: 404 });
  });

  return {
    routes(authenticated: readonly MountedRoute[]): ClassifiedHttpRoute[] {
      const preLogin = [...routes.keys()].map(key => {
        const split = key.indexOf(' ');
        return { method: key.slice(0, split), path: key.slice(split + 1), access: 'pre-login' as const };
      });
      return [...preLogin, ...authenticated.map(route => ({ ...route, access: 'authenticated' as const }))];
    },
    async fetch(request: Request, dispatch: (request: Request, ownerId: string) => Promise<Response> | Response, peer?: string): Promise<Response> {
      const url = new URL(request.url);
      const external = options.publicOrigin;
      const forwarded = external !== undefined && url.protocol === 'http:' &&
        URL.parse('https://' + (request.headers.get('host') ?? url.host))?.href === external.href &&
        peer !== undefined && (peer === '::1' || (isIP(peer) === 4 && peer.startsWith('127.'))) &&
        request.headers.get('x-forwarded-proto') === 'https';
      if (forwarded) {
        url.protocol = external.protocol;
        url.hostname = external.hostname;
        url.port = external.port;
      }
      const preLogin = routes.get(request.method + ' ' + url.pathname);
      if (preLogin !== undefined) return await preLogin(request, url);
      if (request.headers.has('authorization')) return unauthorized();
      const session = credential.safeParse(parse(request.headers.get('cookie') ?? '', sessionName)[sessionName]);
      if (!session.success) return unauthorized();
      const principal = await options.authorization.authenticate(session.data);
      if (principal === undefined) return unauthorized();
      if (!safeMethods.has(request.method) && (!sameOrigin(request, url) || !csrfMatches(request, session.data))) {
        return refusal(403, 'FORBIDDEN', 'Use this site and supply its browser session CSRF token.');
      }
      const authorizedRequest = forwarded ? new Request(url, request) : request;
      if (principal.renew) {
        await options.authorization.renew(session.data);
        return withSession(await dispatch(authorizedRequest, principal.ownerId), session.data, url.protocol === 'https:');
      }
      const response = await dispatch(authorizedRequest, principal.ownerId);
      if (!response.headers.has('cache-control')) response.headers.set('cache-control', 'private');
      return response;
    },
  };
}

export function warnInsecureNetworkListener(url: URL, log: (line: string) => void): void {
  const hostname = url.hostname.toLowerCase();
  const loopback = hostname === 'localhost' || hostname === '[::1]' || (isIP(hostname) === 4 && hostname.startsWith('127.'));
  if (url.protocol === 'http:' && !loopback) log('Warning: madarch is listening on the network without HTTPS.');
}
