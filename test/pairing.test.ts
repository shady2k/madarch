import { createHash } from 'node:crypto';
import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationStoreOf } from '../src/adapters/browser-authorization.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { main } from '../src/product/cli.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { startServer } from '../src/server/http.js';
import { exchangeLocalSignIn } from '../scripts/local-sign-in.js';
import { issueBrowserCode, issueCliToken } from './browser-session.js';
import { authoredFixture } from './authored-fixture.js';
import { publishFixtureCatalogue } from './fill-publication-fixture.js';
import { retainTestStorePreparationOwner } from './prepared-server.js';

const startPath = '/api/pairing/requests';
const claimPath = '/api/pairing/claim';
const pendingPath = '/api/pairing-requests';
const tenMinutes = 600_000;
const permitted = { name: 'Approved label', productScope: 'current', actions: ['read'] };

function post(body: object, headers?: HeadersInit): RequestInit {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  return { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) };
}

const bearer = (token: string) => ({ authorization: 'Bearer ' + token });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function fixture(prepareGraph = false) {
  const home = mkdtempSync(join(tmpdir(), 'pairing-'));
  const closePreparation = prepareGraph ? await retainTestStorePreparationOwner() : undefined;
  if (prepareGraph) {
    const folder = await authoredFixture(home, 'example', false);
    const writer = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, knowledgeRootOf(home))) });
    try { await publishFixtureCatalogue(writer, folder); }
    finally { await writer.close(); }
  } else {
    const folder = join(home, 'example');
    mkdirSync(folder);
    writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
  }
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

test('approval records chosen rights and concurrent claims issue exactly one delegated token', async () => {
  const f = await fixture();
  try {
    const started = await f.start({ name: 'Proposed label', actions: ['update'], product: 'example' }, { cookie: f.person.cookie! });
    expect(started.status).toBe(201);
    expect(started.headers.get('cache-control')).toBe('no-store');
    const { requestId, waitToken, expiresAt } = await started.json();
    expect(waitToken).toMatch(/^mdp_[A-Za-z0-9_-]{43}$/u);
    expect(Date.parse(expiresAt)).toBe(f.now() + tenMinutes);
    const stored = await f.db.run(tx => tx.query('SELECT secret_hash, source_hash FROM auth_pairing_requests WHERE id = $1', [requestId]));
    expect(stored.rows).toEqual([{ secret_hash: hash(waitToken), source_hash: hash('127.0.0.1') }]);
    expect(await (await f.tokens()).json()).toMatchObject({ data: [] });
    const waiting = await f.claim(waitToken);
    expect(waiting.status).toBe(202);
    expect(await waiting.json()).toEqual({ status: 'pending', expiresAt });
    expect(await (await f.pending()).json()).toEqual({ data: [{
      id: requestId, proposedName: 'Proposed label', createdAt: new Date(f.now()).toISOString(), expiresAt,
      proposal: { product: 'example', actions: ['update'], kinds: null, expiresAt: null },
    }] });

    for (const missing of ['origin', 'x-madarch-csrf']) {
      const headers = new Headers(f.person);
      headers.delete(missing);
      expect((await f.approve(requestId, headers)).status).toBe(403);
      expect((await f.reject(requestId, headers)).status).toBe(403);
    }
    expect((await f.approve(requestId, f.person, { ...permitted, kinds: ['unknown.kind'] })).status).toBe(400);
    const approved = await f.approve(requestId);
    expect(approved.status).toBe(200);
    const decision = await approved.json();
    expect(decision).toEqual({
      id: requestId, name: 'Approved label', rights: { actions: ['read'], kinds: null, product: 'example' },
      approvedAt: expect.any(String),
    });
    expect(await (await f.tokens()).json()).toMatchObject({ data: [] });
    expect(await (await f.pending()).json()).toEqual({ data: [] });

    const results = await Promise.all(Array.from({ length: 4 }, () => f.claim(waitToken)));
    expect(results.map(response => response.status).sort()).toEqual([200, 401, 401, 401]);
    const { status, token, access } = await results.find(response => response.ok)!.json();
    expect(status).toBe('approved');
    expect(token).toMatch(/^mdd_[A-Za-z0-9_-]{43}$/u);
    expect(access).toMatchObject({ name: decision.name, rights: decision.rights, delegatedBy: expect.any(String) });
    for (const response of results.filter(item => !item.ok)) {
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });
    }
    expect((await f.db.run(tx => tx.query('SELECT secret_hash FROM auth_delegated_tokens'))).rows).toEqual([{ secret_hash: hash(token) }]);
    expect(await (await f.tokens()).json()).toMatchObject({ data: [access] });
    expect((await fetch(f.product + '/api/operations', { headers: bearer(token) })).status).toBe(200);
    expect((await fetch(f.product + '/api/operations', { headers: bearer(waitToken) })).status).toBe(401);
    expect((await f.pending(bearer(token))).status).toBe(403);
    expect((await f.approve(requestId, bearer(token))).status).toBe(403);
    expect((await f.reject(requestId, bearer(token))).status).toBe(403);

    const personalToken = await issueCliToken(f.origin, f.home);
    for (const credential of [personalToken, token, 'a'.repeat(64)]) {
      expect((await f.start({}, bearer(credential))).status).toBe(401);
      expect((await f.claim(credential)).status).toBe(401);
    }
    expect((await fetch(f.product + '/api/access-tokens/' + access.id, { method: 'DELETE', headers: f.person })).status).toBe(200);
    f.advance(3 * tenMinutes);
    expect((await f.claim(waitToken)).status).toBe(401);
  } finally { await f.close(); }
});

test('validation, rejection, expiry, cleanup and both rate limits preserve pairing state', async () => {
  const f = await fixture();
  try {
    for (const [body, path] of [
      [{ name: 'Label', extra: '' }, '/extra'],
      [{ name: '\0' }, '/name'],
      [{ name: 'Label', actions: ['write'] }, '/actions/0'],
      [{ name: 'Label', kinds: [''] }, '/kinds/0'],
      [{ name: 'Label', expiresAt: new Date(f.now()).toISOString() }, '/expiresAt'],
    ] as const) {
      const response = await f.start(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path } });
    }
    expect((await fetch(f.origin + claimPath, post({}))).status).toBe(401);
    expect((await f.claim('mdp_invalid')).status).toBe(401);
    expect((await fetch(f.origin + startPath, { method: 'POST', body: '{}' })).status).toBe(415);
    const starts = await Promise.all(Array.from({ length: 6 }, () => f.start()));
    expect(starts.map(response => response.status).sort()).toEqual([201, 201, 201, 201, 201, 429]);
    const [rejected, expired, abandoned] = await Promise.all(starts.filter(response => response.ok).slice(0, 3).map(response => response.json()));
    expect((await fetch(f.origin + claimPath + '?extra=1', post({}, bearer(expired.waitToken)))).status).toBe(400);
    expect((await fetch(f.origin + claimPath, post({ extra: true }, bearer(expired.waitToken)))).status).toBe(400);
    expect((await f.reject(rejected.requestId)).status).toBe(200);
    expect((await f.claim(rejected.waitToken)).status).toBe(403);
    expect((await f.approve(abandoned.requestId)).status).toBe(200);
    f.advance(tenMinutes + 1);
    for (const request of [expired, abandoned]) {
      expect((await f.claim(request.waitToken)).status).toBe(410);
      for (const response of [await f.approve(request.requestId), await f.reject(request.requestId)]) {
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: 'TARGET_UNAVAILABLE' } });
      }
    }
    expect(await (await f.pending()).json()).toEqual({ data: [] });
    expect(await (await f.tokens()).json()).toMatchObject({ data: [] });
    f.advance(24 * 60 * 60_000);
    await f.db.run(tx => tx.query(`
      INSERT INTO auth_pairing_requests (secret_hash, proposed_name, source_hash, created_at, expires_at)
      SELECT md5(i::text), 'Label', 'other-source', $1, $2 FROM generate_series(1, 100) AS i
    `, [new Date(f.now()), new Date(f.now() + tenMinutes)]));
    expect((await f.start()).status).toBe(429);
    expect((await f.claim(expired.waitToken)).status).toBe(401);
    expect((await f.db.run(tx => tx.query('SELECT count(*) AS count FROM auth_pairing_requests'))).rows).toEqual([{ count: 100 }]);
  } finally { await f.close(); }
});

test('connect saves a private file or usable profile and reports rejection without exposing credentials', async () => {
  const f = await fixture(true);
  const config = join(f.home, 'config');
  const names = ['XDG_CONFIG_HOME', 'MADARCH_TOKEN', 'MADARCH_RUN_TOKEN'] as const;
  const previous = names.map(name => process.env[name]);
  process.env.XDG_CONFIG_HOME = config;
  delete process.env.MADARCH_TOKEN;
  delete process.env.MADARCH_RUN_TOKEN;

  const run = async (args: string[], decide?: () => Promise<void>) => {
    const out: string[] = [];
    const err: string[] = [];
    const ready = Promise.withResolvers<boolean>();
    const stdout = spyOn(console, 'log').mockImplementation(value => { out.push(String(value)); });
    const stderr = spyOn(console, 'error').mockImplementation(value => {
      err.push(String(value));
      if (String(value).startsWith('Approve this request')) ready.resolve(true);
    });
    try {
      const command = main(args);
      if (decide !== undefined && await Promise.race([ready.promise, command.then(() => false)])) {
        try { await decide(); }
        catch (error) { f.advance(tenMinutes + 1); await command; throw error; }
      }
      return { exit: await command, out: out.join('\n'), err: err.join('\n') };
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  };

  try {
    const file = join(f.home, 'credential');
    for (const destination of ['file', 'profile', 'reject', 'expire']) {
      const { exit, out, err } = await run(['connect', '--api-url', f.product, '--name', destination,
        '--actions', 'read', '--product-scope', 'current', '--json',
        ...(destination === 'file' ? ['--token-file', file] : [])], async () => {
        const { data } = await (await f.pending()).json();
        const requestId = data.find((item: { proposedName: string }) => item.proposedName === destination)?.id;
        if (requestId === undefined) throw new Error(`The pending list did not include ${destination}.`);
        if (destination === 'expire') f.advance(tenMinutes + 1);
        else expect((await (destination === 'reject' ? f.reject(requestId) : f.approve(requestId))).status).toBe(200);
      });
      if (destination === 'reject' || destination === 'expire') {
        expect(exit).toBe(1);
        expect(err).toContain(destination === 'expire' ? 'expired' : 'rejected');
        expect(out + err).not.toMatch(/md[dp]_[A-Za-z0-9_-]{43}/u);
        continue;
      }
      expect(exit, err).toBe(0);
      expect(JSON.parse(out)).toMatchObject({ origin: f.origin, access: { name: permitted.name } });
      const dir = join(config, 'madarch', 'cli-profiles');
      const target = destination === 'file' ? file : join(dir, readdirSync(dir)[0]!);
      expect(statSync(target).mode & 0o777).toBe(0o600);
      const saved = readFileSync(target, 'utf8').trim();
      const token = destination === 'file' ? saved : JSON.parse(saved).token;
      expect(token).toMatch(/^mdd_[A-Za-z0-9_-]{43}$/u);
      expect(out + err).not.toContain(token);
      expect(out + err).not.toMatch(/mdp_[A-Za-z0-9_-]{43}/u);
    }
    expect((await run(['auth', 'status', '--api-url', f.origin, '--token-file', file])).out).toContain('--token-file');
    expect((await run(['auth', 'status', '--api-url', f.origin])).out).toContain('saved profile');
    const graph = await run(['graph', 'schema', '--include-empty', '--api-url', f.product, '--json']);
    expect(graph.exit, graph.out + graph.err).toBe(0);
    expect(JSON.parse(graph.out).data.kinds).toContainEqual(expect.objectContaining({ kind: 'note' }));
  } finally {
    for (const [index, name] of names.entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
    await f.close();
  }
}, 30_000);
