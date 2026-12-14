import { dirname } from 'node:path';
import type { Page } from 'puppeteer';
import { openBrowserAuthorization } from '../src/adapters/browser-authorization.js';
import { exchangeLocalSignIn } from '../scripts/local-sign-in.js';
import { productsHome } from '../src/product/home.js';
import { startServer, type ServerOptions, type StartedServer } from '../src/server/http.js';

export async function issueBrowserCode(home: string): Promise<string> {
  const authorization = await openBrowserAuthorization(home);
  try { return await authorization.issueCode(); }
  finally { await authorization.close(); }
}

async function exchangeBrowserLink(link: URL) {
  const session = await exchangeLocalSignIn(link);
  return { cookies: session.cookie!.split('; '), csrf: session['x-madarch-csrf']! };
}

function exchangeBrowserCode(origin: string, home: string) {
  return issueBrowserCode(home).then(code => exchangeBrowserLink(new URL('/login#code=' + code, origin)));
}

type FixtureSession = Awaited<ReturnType<typeof exchangeBrowserLink>>;

function browserRequest(origin: string, session: FixtureSession, address: URL | Request, init: RequestInit = {}): Promise<Response> {
  if (new URL(address instanceof Request ? address.url : address).origin !== origin) throw new Error('A fixture session can only be used on its own listener.');
  const headers = new Headers(init.headers ?? (address instanceof Request ? address.headers : undefined));
  headers.set('cookie', [session.cookies.join('; '), headers.get('cookie')].filter(Boolean).join('; '));
  if (!headers.has('origin')) headers.set('origin', origin);
  if (!headers.has('x-madarch-csrf')) headers.set('x-madarch-csrf', session.csrf);
  return fetch(address, { ...init, headers });
}

/** Sign in through the same exchange a browser uses, and supply its session on fixture requests. */
export async function browserSession(origin: string, home: string) {
  const session = await exchangeBrowserCode(origin, home);
  return (address: URL | string, init?: RequestInit) => browserRequest(origin, session, new URL(address, origin), init);
}

export async function browserSessionFromLink(link: URL) {
  const session = await exchangeBrowserLink(link);
  return (address: URL | string, init?: RequestInit) => browserRequest(link.origin, session, new URL(address, link.origin), init);
}

/** Only listeners registered by test fixtures receive credentials. */
const listeners = new Map<string, { signIn: () => Promise<FixtureSession>; session?: Promise<FixtureSession> }>();

export function registerBrowserListener(url: string, homeOrLink: string | URL): () => void {
  const origin = new URL(url).origin;
  if (homeOrLink instanceof URL && homeOrLink.origin !== origin) throw new Error('The sign-in link names a different listener.');
  const listener = {
    signIn: typeof homeOrLink === 'string'
      ? () => exchangeBrowserCode(origin, homeOrLink)
      : () => exchangeBrowserLink(homeOrLink),
  };
  listeners.set(origin, listener);
  return () => { if (listeners.get(origin) === listener) listeners.delete(origin); };
}

export async function startBrowserServer(options: ServerOptions): Promise<StartedServer> {
  const server = await startServer(options);
  const home = options.productHome ?? (options.productFolder === undefined
    ? productsHome(options.env ?? process.env) : dirname(options.productFolder));
  const close = registerBrowserListener(server.url, home);
  return { ...server, stop: async () => { close(); await server.stop(); } };
}

function fixtureSession(origin: string): Promise<FixtureSession> | undefined {
  const listener = listeners.get(origin);
  if (listener === undefined) return undefined;
  return listener.session ??= listener.signIn().catch((error: unknown) => {
    delete listener.session;
    throw error;
  });
}

export async function browserFetch(address: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(address instanceof Request ? address.url : address);
  const signingIn = fixtureSession(url.origin);
  if (signingIn === undefined) return fetch(address, init);
  return browserRequest(url.origin, await signingIn, address instanceof Request ? address : url, init);
}

export async function browserGoto(page: Page, address: string, options?: Parameters<Page['goto']>[1]) {
  const { origin, hostname, protocol } = new URL(address);
  const session = await fixtureSession(origin);
  if (session !== undefined) {
    await page.browserContext().setCookie(...session.cookies.map(cookie => {
      const separator = cookie.indexOf('=');
      const name = cookie.slice(0, separator);
      return { name, value: cookie.slice(separator + 1), domain: hostname, path: '/', secure: protocol === 'https:', httpOnly: name === 'madarch-session' };
    }));
  }
  return await page.goto(address, options);
}


/** Allow a real CLI process to consume the fixture's browser session without a production test flag. */
export async function withBrowserProxy<T>(origin: string, work: (address: string) => Promise<T>): Promise<T> {
  const session = await fixtureSession(origin);
  if (session === undefined) throw new Error(`Register the fixture listener before starting a CLI client on ${origin}.`);
  const proxy = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 255,
    fetch: request => {
      const incoming = new URL(request.url);
      const target = new URL(origin);
      target.pathname = incoming.pathname;
      target.search = incoming.search;
      const headers = new Headers(request.headers);
      headers.delete('host');
      return browserRequest(origin, session, new Request(target, request), { headers, redirect: 'manual' });
    },
  });
  try { return await work(proxy.url.origin); } finally { proxy.stop(true); }
}

/** Press Fill through the browser session and wait for that exact run. */
export async function completeBrowserFill(
  request: (address: string, init?: RequestInit) => Promise<Response>,
  productUrl: string,
  input: object,
  timeout: number,
): Promise<string> {
  const endpoint = `${productUrl}/api/fill-runs`;
  const deadline = Date.now() + timeout;
  let runId: string;
  for (;;) {
    const started = await request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    });
    const answer = await started.json() as { runId?: string; error?: { code?: string; retryable?: boolean } };
    if (started.status === 202 && answer.runId !== undefined) { runId = answer.runId; break; }
    if (answer.error?.code !== 'CATALOGUE_UNAVAILABLE' || answer.error.retryable !== true || Date.now() >= deadline) {
      throw new Error(`Fill at ${endpoint} answered HTTP ${started.status}: ${JSON.stringify(answer)}`);
    }
    await Bun.sleep(250);
  }
  while (Date.now() < deadline) {
    const response = await request(`${endpoint}/${encodeURIComponent(runId)}`, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
    const answer = await response.json() as { run?: { final?: boolean; state?: string }; error?: { retryable?: boolean } };
    if (!response.ok && answer.error?.retryable !== true) throw new Error(`Fill run ${runId} answered HTTP ${response.status}: ${JSON.stringify(answer)}`);
    if (answer.run?.state === 'succeeded') return runId;
    if (answer.run?.final) throw new Error(`Fill run ${runId} finished as ${answer.run.state}`);
    await Bun.sleep(250);
  }
  throw new Error(`Fill run ${runId} did not finish within ${timeout} ms`);
}
