import { withSpan } from '../src/obs/trace.js';

/** Exchange a one-time local sign-in link using the installation's public browser protocol. */
export async function exchangeLocalSignIn(link: URL): Promise<Record<string, string>> {
  const code = new URLSearchParams(link.hash.slice(1)).get('code');
  if (code === null) throw new Error('The local sign-in link has no code.');
  const { origin } = link;
  const session = await withSpan('net.fetch', { 'http.method': 'POST', 'http.url': origin + '/api/login' }, () =>
    fetch(origin + '/api/login', {
      method: 'POST', redirect: 'error', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    }));
  if (session.status !== 204) throw new Error(`The sign-in exchange answered HTTP ${session.status}.`);
  const cookies = session.headers.getSetCookie().map(cookie => cookie.split(';')[0]!);
  const csrf = cookies.find(cookie => cookie.startsWith('madarch-csrf='))?.slice('madarch-csrf='.length);
  if (csrf === undefined) throw new Error('The sign-in exchange did not return a CSRF token.');
  return { cookie: cookies.join('; '), origin, 'x-madarch-csrf': csrf };
}

/** Read the sign-in line printed by the installed command without echoing the credential. */
export function localSignInUrl(stdout: string, origin: string): URL {
  const line = stdout.split('\n').find(part => part.trim().startsWith(origin + '/login#'));
  if (line === undefined) throw new Error('The local sign-in link did not name the expected listener.');
  return new URL(line.trim());
}
