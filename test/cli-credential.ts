import { randomBytes } from 'node:crypto';

export const fixtureCliToken = 'mda_' + randomBytes(32).toString('base64url');

/** Transport fixtures exercise an operation in isolation. The authorization suite exercises issuance and verification against PostgreSQL. */
export function serveCliFixture(fetchOperation: (request: Request) => Response | Promise<Response> = () => new Response(null, { status: 404 })) {
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      if (new URL(request.url).pathname === '/api/auth/status') {
        return new Response(null, { status: request.headers.get('authorization') === 'Bearer ' + fixtureCliToken ? 204 : 401 });
      }
      return fetchOperation(request);
    },
  });
}
