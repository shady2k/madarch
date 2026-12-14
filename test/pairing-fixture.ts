import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationStoreOf } from '../src/adapters/browser-authorization.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { startServer } from '../src/server/http.js';
import { exchangeLocalSignIn } from '../scripts/local-sign-in.js';
import { issueBrowserCode } from './browser-session.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';

export const startPath = '/api/pairing/requests';
export const claimPath = '/api/pairing/claim';
const pendingPath = '/api/pairing-requests';
export const tenMinutes = 600_000;
export const permitted = { name: 'Approved label', productScope: 'current', actions: ['read'] };

export function post(body: object, headers?: HeadersInit): RequestInit {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  return { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) };
}

export const bearer = (token: string) => ({ authorization: 'Bearer ' + token });

export async function pairingFixture(prepareGraph = false) {
  const home = mkdtempSync(join(tmpdir(), 'pairing-'));
  const folder = join(home, 'example');
  mkdirSync(folder);
  writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
  if (prepareGraph) {
    mkdirSync(join(folder, 'madarch'));
    writeFolderManifest(folder, `kinds:
  note:
    source: graph
    origin: person
    title: title
    fields:
      - name: title
        type: text
        producers: [person]
`);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, env: gitEnv() });
    git('init', '-q', '--initial-branch=main');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Declare fixture kind');
  }
  const closePreparation = prepareGraph ? await retainTestStorePreparationOwner() : undefined;
  const appFolder = join(home, 'app');
  mkdirSync(appFolder);
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Wiki</title>');
  let current = Date.now();
  const server = await startServer({ productHome: home, appFolder, port: 0, fillProcess: false, clock: { now: () => current }, log: () => {} });
  const origin = server.url;
  const product = origin + '/products/example';
  const code = await issueBrowserCode(home);
  const person = await exchangeLocalSignIn(new URL('/login#code=' + code, origin));
  const db = await createDatabaseOwner({ store: authorizationStoreOf(home), database: 'authorization', connectOnly: true });
  const start = (proposal: object = { name: 'Proposed label' }, headers?: HeadersInit) => fetch(origin + startPath, post(proposal, headers));
  const claim = (token: string) => fetch(origin + claimPath, post({}, bearer(token)));
  const approve = (id: string, headers: HeadersInit = person, grant: object = permitted) =>
    fetch(product + pendingPath + '/' + id, post({ expiresAt: new Date(current + 2 * tenMinutes).toISOString(), ...grant }, headers));
  const reject = (id: string, headers: HeadersInit = person) => fetch(product + pendingPath + '/' + id + '/reject', post({}, headers));
  const pending = (headers: HeadersInit = person) => fetch(product + pendingPath, { headers });
  const tokens = () => fetch(product + '/api/access-tokens', { headers: person });
  return {
    home, origin, product, person, db, start, claim, approve, reject, pending, tokens,
    now: () => current, advance: (ms: number) => { current += ms; },
    close: async () => {
      try { await db.close(); await server.stop(); }
      finally { await closePreparation?.(); }
    },
  };
}
