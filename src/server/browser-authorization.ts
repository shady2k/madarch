import type { DelegatedAccess } from '../adapters/delegated-access.js';
import type { DelegatedPrincipal } from '../delegated-access.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { parse, serialize } from 'hono/utils/cookie';
import { z } from 'zod';
import { browserSessionMaxAge, type BrowserAuthorization } from '../adapters/browser-authorization.js';
import { cliAccessToken, delegatedAccessToken, fillAccessToken, loginCode } from '../operations/credentials.js';
import { localSignInEnabled } from '../local-sign-in.js';
import { invalidRequest, issuePath, queryRefusal } from './request-validation.js';
import { pairingRoutes } from './pairing.js';
import { readLoginApp, serveAppAssets } from './wiki-app.js';

const sessionName = 'madarch-session';
const csrfName = 'madarch-csrf';
const csrfHeader = 'x-madarch-csrf';
const credential = loginCode;
const exchangeSchema = z.strictObject({ code: credential });
const daemonQuery = z.strictObject({ nonce: z.uuid() });
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export type HttpActor =
  | { readonly kind: 'person'; readonly ownerId: string }
  | { readonly kind: 'delegated'; readonly grant: DelegatedPrincipal };

type MountedRoute = { method: string; path: string };
export type ClassifiedHttpRoute = MountedRoute & { access: 'pre-login' | 'authenticated' };
type LoginApp = { readonly html?: string; readonly assets: ReadonlySet<string> };
/**
 * The path segments a data or asset surface owns: the first segment of the root path, and the
 * first segment after a product's prefix (`/products/<product>/`). A page whose own path happens
 * to hold a segment named `api` is still a page a person reads.
 */
const technicalSegments = new Set(['api', 'graphql', 'assets']);

type Route = (request: Request, url: URL, peer?: string) => Promise<Response> | Response;

function refusal(status: number, code: string, message: string, field?: string): Response {
  return Response.json({ error: { code, message, ...(field === undefined ? {} : { field }) } }, {
    status, headers: { 'cache-control': 'no-store' },
  });
}

function unauthorized(): Response {
  return refusal(401, 'INVALID_TOKEN', 'Sign in using the link printed by madarch start or madarch login.');
}

/** Whether a path names a data or asset surface rather than a page. */
function isDataSurface(pathname: string): boolean {
  const segments = pathname.split('/');
  const root = segments[1]?.toLowerCase() ?? '';
  if (technicalSegments.has(root)) return true;
  const product = segments[3]?.toLowerCase() ?? '';
  return root === 'products' && technicalSegments.has(product);
}

/** A plain browser navigation: a GET that names no credential, asks for a page, and reads no data surface. */
function isPageNavigation(request: Request, url: URL): boolean {
  if (request.method !== 'GET' || request.headers.get('authorization') !== null) return false;
  const accept = request.headers.get('accept');
  if (accept === null || !accept.toLowerCase().includes('text/html')) return false;
  return !isDataSurface(url.pathname);
}

/**
 * The unauthenticated answer to a browser navigation is the sign-in screen itself, the very
 * bytes `GET /login` serves. Every page path gets the same answer, so the response never
 * reveals whether a product or a route exists before the session is known, and a tree whose
 * `login.html` was never built keeps the strict JSON refusal instead of reporting the build.
 */
function signInScreen(request: Request, url: URL, login: LoginApp): Response | undefined {
  const html = login.html;
  if (html === undefined || !isPageNavigation(request, url)) return undefined;
  return new Response(html, {
    status: 401,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      vary: 'Accept',
    },
  });
}

function invalid(field: string): Response {
  return invalidRequest('/' + field, 'Invalid sign-in request.');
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
 *
 * `POST /api/login` spends a one-time code (the link `madarch login` prints, and the CLI's
 * exchange); `POST /api/auth/local` is the local one-click sign-in of the sign-in screen and
 * needs no code. Both require this site's Origin, and neither admits a Bearer credential.
 */
export function createHttpAccess(options: {
  readonly appFolder: string | undefined;
  readonly authorization: Pick<BrowserAuthorization, 'exchange' | 'authenticateBearer' | 'authenticate' | 'renew' | 'localSession'>;
  readonly delegated?: DelegatedAccess;
  readonly daemonToken: string | undefined;
  readonly publicOrigin?: URL;
}) {
  const login = readLoginApp(options.appFolder);
  const pairing = pairingRoutes(options.delegated?.pairing);
  const routes = new Map<string, Route>([
    ['GET /healthz', (_request, url) => queryRefusal(url) ?? new Response(null, { status: 204 })],
    ['GET /api/daemon', (_request, url) => {
      const token = options.daemonToken;
      const invalidQuery = queryRefusal(url, daemonQuery);
      if (invalidQuery !== undefined) return invalidQuery;
      if (token === undefined || token === '') return new Response(null, { status: 404 });
      return Response.json({ proof: createHmac('sha256', token).update(url.searchParams.get('nonce')!).digest('hex') }, {
        headers: { 'cache-control': 'no-store' },
      });
    }],
    ['GET /login', (_request, url) => {
      const invalidQuery = queryRefusal(url);
      if (invalidQuery !== undefined) return invalidQuery;
      if (login.html === undefined) return refusal(503, 'INTERNAL', 'The sign-in screen is unavailable. Rebuild the wiki app.');
      return new Response(login.html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      });
    }],
    ['POST /api/pairing/requests', pairing.start],
    ['POST /api/pairing/claim', pairing.claim],
    ['POST /api/login', (request, url) => exchange(request, url, 'browser')],
    ['POST /api/auth/local', (request, url) => localSignIn(request, url)],
    ['POST /api/auth/cli/exchange', (request, url) => exchange(request, url, 'cli')],
  ]);
  for (const path of login.assets) routes.set('GET ' + path, (_request, url) => {
    const invalidQuery = queryRefusal(url);
    if (invalidQuery !== undefined) return invalidQuery;
    return serveAppAssets(options.appFolder!, path) ?? new Response(null, { status: 404 });
  });

  async function localSignIn(request: Request, url: URL): Promise<Response> {
    const invalidQuery = queryRefusal(url);
    if (invalidQuery !== undefined) return invalidQuery;
    if (!localSignInEnabled()) return refusal(404, 'NOT_FOUND', 'This installation does not offer local sign-in.');
    if (!sameOrigin(request, url)) return refusal(403, 'FORBIDDEN', 'Confirm sign-in on this site.');
    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return refusal(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.', 'content-type');
    }
    const length = z.coerce.number().int().min(1).max(512).safeParse(request.headers.get('content-length'));
    if (!length.success) return invalid('content-length');
    const input = z.strictObject({}).safeParse(await request.json().catch(() => undefined));
    if (!input.success) return invalidRequest(issuePath(input.error.issues[0]!), 'Invalid sign-in request.');
    if (request.headers.get('authorization') !== null) return unauthorized();
    const session = await options.authorization.localSession();
    return withSession(new Response(null, { status: 204 }), session, url.protocol === 'https:');
  }

  async function exchange(request: Request, url: URL, audience: 'browser' | 'cli'): Promise<Response> {
    const invalidQuery = queryRefusal(url);
    if (invalidQuery !== undefined) return invalidQuery;
    const origin = request.headers.get('origin');
    if ((audience === 'browser' || origin !== null) && !sameOrigin(request, url)) {
      return refusal(403, 'FORBIDDEN', 'Confirm sign-in on this site.');
    }
    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return refusal(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.', 'content-type');
    }
    const length = z.coerce.number().int().min(1).max(512).safeParse(request.headers.get('content-length'));
    if (!length.success) return invalid('content-length');
    const input = exchangeSchema.safeParse(await request.json().catch(() => undefined));
    if (!input.success) {
      const issue = input.error.issues.find(item => item.code === 'unrecognized_keys') ?? input.error.issues[0]!;
      return invalidRequest(issuePath(issue), 'Invalid sign-in request.');
    }
    const session = await options.authorization.exchange(input.data.code, audience);
    if (session === undefined) return unauthorized();
    if (audience === 'cli') return Response.json({ token: session }, { headers: { 'cache-control': 'no-store' } });
    return withSession(new Response(null, { status: 204 }), session, url.protocol === 'https:');
  }

  return {
    routes(authenticated: readonly MountedRoute[]): ClassifiedHttpRoute[] {
      const preLogin = [...routes.keys()].map(key => {
        const split = key.indexOf(' ');
        return { method: key.slice(0, split), path: key.slice(split + 1), access: 'pre-login' as const };
      });
      return [...preLogin, { method: 'GET', path: '/api/auth/status', access: 'authenticated' }, ...authenticated.map(route => ({ ...route, access: 'authenticated' as const }))];
    },
    async fetch(request: Request, dispatch: (request: Request, actor: HttpActor) => Promise<Response> | Response, peer?: string): Promise<Response> {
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
      if (preLogin !== undefined) return await preLogin(request, url, peer);
      const authorizedRequest = forwarded ? new Request(url, request) : request;
      const authorization = request.headers.get('authorization');
      const status = request.method === 'GET' && url.pathname === '/api/auth/status';
      if (authorization !== null) {
        const [scheme, value, extra] = authorization.split(' ');
        const bearer = scheme?.toLowerCase() === 'bearer' && extra === undefined ? value : undefined;
        if (fillAccessToken.safeParse(bearer).success) {
          return refusal(401, 'INVALID_TOKEN', 'A fill attempt credential is only accepted by its fill listener.');
        }
        const delegated = delegatedAccessToken.safeParse(bearer);
        if (delegated.success) {
          const grant = await options.delegated?.authenticate(delegated.data);
          if (grant === undefined) return unauthorized();
          if (status) return queryRefusal(url) ?? new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
          const response = await dispatch(authorizedRequest, { kind: 'delegated', grant });
          response.headers.set('cache-control', 'no-store');
          return response;
        }
        const token = cliAccessToken.safeParse(bearer);
        if (!token.success) return unauthorized();
        const ownerId = await options.authorization.authenticateBearer(token.data);
        if (ownerId === undefined) return unauthorized();
        if (status) {
          return queryRefusal(url) ?? new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
        }
        const response = await dispatch(authorizedRequest, { kind: 'person', ownerId });
        if (!response.headers.has('cache-control')) response.headers.set('cache-control', 'private');
        return response;
      }
      if (status) return unauthorized();
      const session = credential.safeParse(parse(request.headers.get('cookie') ?? '', sessionName)[sessionName]);
      if (!session.success) return signInScreen(request, url, login) ?? unauthorized();
      const principal = await options.authorization.authenticate(session.data);
      if (principal === undefined) return signInScreen(request, url, login) ?? unauthorized();
      if (!safeMethods.has(request.method) && (!sameOrigin(request, url) || !csrfMatches(request, session.data))) {
        return refusal(403, 'FORBIDDEN', 'Use this site and supply its browser session CSRF token.');
      }
      if (principal.renew) {
        await options.authorization.renew(session.data);
        return withSession(await dispatch(authorizedRequest, { kind: 'person', ownerId: principal.ownerId }), session.data, url.protocol === 'https:');
      }
      const response = await dispatch(authorizedRequest, { kind: 'person', ownerId: principal.ownerId });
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
