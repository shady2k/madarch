import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { issueCliToken } from './browser-session.js';
import { bearer, claimPath, pairingFixture, permitted, post, startPath, tenMinutes } from './pairing-fixture.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

test('approval records chosen rights and concurrent claims issue exactly one delegated token', async () => {
  const f = await pairingFixture();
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
  const f = await pairingFixture();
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
