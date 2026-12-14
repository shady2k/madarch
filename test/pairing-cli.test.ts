import { expect, spyOn, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/product/cli.js';
import { pairingFixture, permitted, tenMinutes } from './pairing-fixture.js';

test('connect saves a private file or usable profile and reports rejection without exposing credentials', async () => {
  const f = await pairingFixture(true);
  let startsThroughProxy = 0;
  let refuseStarts = true;
  const second = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const starting = url.pathname === '/api/pairing/requests';
      if (starting) {
        startsThroughProxy += 1;
        if (refuseStarts) return new Response(null, { status: 429 });
      }
      const response = await fetch(new Request(new URL(url.pathname + url.search, f.origin), request));
      if (!starting || response.status !== 201) return response;
      // The server gives a live request an expiry that is already past on the client's clock.
      return Response.json({ ...await response.json(), expiresAt: new Date(f.now() - tenMinutes).toISOString() }, { status: 201 });
    },
  });
  const catalogue = fetch(f.product + '/api/graph/schema', { headers: f.person }).catch(() => undefined);
  const config = join(f.home, 'config');
  const names = ['XDG_CONFIG_HOME', 'MADARCH_TOKEN', 'MADARCH_RUN_TOKEN', 'MADARCH_API_URL'] as const;
  const previous = names.map(name => process.env[name]);
  process.env.XDG_CONFIG_HOME = config;
  delete process.env.MADARCH_TOKEN;
  delete process.env.MADARCH_RUN_TOKEN;
  delete process.env.MADARCH_API_URL;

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
    const credentialFolder = join(f.home, 'new', 'private');
    const file = join(credentialFolder, 'credential');
    const dir = join(config, 'madarch', 'cli-profiles');
    const active = join(dir, 'active.json');
    const secondProduct = new URL(new URL(f.product).pathname, second.url);
    for (const invalid of [' ', f.home]) {
      const result = await run(['connect', '--api-url', secondProduct.href, '--name', 'invalid', '--token-file', invalid]);
      expect(startsThroughProxy).toBe(0);
      expect(result.exit).toBe(1);
      expect(result.err).toContain('--token-file');
    }
    refuseStarts = false;
    for (const destination of ['file', 'profile', 'reject', 'expire']) {
      const targetProduct = destination === 'profile' ? secondProduct : new URL(f.product);
      const address = destination === 'reject' ? [] : ['--api-url', targetProduct.href, '--home', f.home];
      const { exit, out, err } = await run(['connect', ...address, '--name', destination,
        '--actions', 'read', '--product-scope', 'current', '--json',
        ...(destination === 'file' ? ['--token-file', file] : [])], async () => {
        const { data } = await (await f.pending()).json();
        const requestId = data.find((item: { proposedName: string }) => item.proposedName === destination)?.id;
        if (requestId === undefined) throw new Error(`The pending list did not include ${destination}.`);
        if (destination === 'expire') f.advance(tenMinutes + 1);
        else expect((await (destination === 'reject' ? f.reject(requestId) : f.approve(requestId))).status).toBe(200);
      });
      if (destination === 'file') expect(statSync(credentialFolder).mode & 0o777).toBe(0o700);
      if (destination === 'reject' || destination === 'expire') {
        expect(exit).toBe(1);
        expect(err).toContain(destination === 'expire' ? 'expired' : 'rejected');
        expect(out + err).not.toMatch(/md[dp]_[A-Za-z0-9_-]{43}/u);
        expect(JSON.parse(readFileSync(active, 'utf8'))).toEqual({ origin: secondProduct.origin });
        continue;
      }
      expect(exit, err).toBe(0);
      expect(JSON.parse(out)).toMatchObject({ origin: targetProduct.origin, access: { name: permitted.name } });
      expect(statSync(active).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(active, 'utf8'))).toEqual({ origin: targetProduct.origin });
      const profiles = readdirSync(dir).filter(name => name !== 'active.json');
      expect(profiles).toHaveLength(destination === 'file' ? 0 : 1);
      const target = destination === 'file' ? file : join(dir, profiles[0]!);
      expect(statSync(target).mode & 0o777).toBe(0o600);
      const saved = readFileSync(target, 'utf8').trim();
      const token = destination === 'file' ? saved : JSON.parse(saved).token;
      expect(token).toMatch(/^mdd_[A-Za-z0-9_-]{43}$/u);
      expect(out + err).not.toContain(token);
      expect(out + err).not.toMatch(/mdp_[A-Za-z0-9_-]{43}/u);
    }
    expect((await run(['auth', 'status', '--api-url', f.origin, '--token-file', file])).out).toContain('--token-file');
    refuseStarts = true;
    const stoppedHome = await run(['connect', '--home', join(f.home, 'stopped'), '--name', 'stopped']);
    expect(stoppedHome.exit).toBe(1);
    expect(stoppedHome.err).toContain('No madarch daemon is running for --home');
    expect(startsThroughProxy).toBe(2);
    expect((await run(['auth', 'status'])).out).toContain('saved profile');
    expect((await catalogue)?.status).toBe(200);
    const graph = await run(['graph', 'schema', '--include-empty', '--api-url', secondProduct.href, '--json']);
    expect(graph.exit, graph.out + graph.err).toBe(0);
    expect(JSON.parse(graph.out).data.kinds).toContainEqual(expect.objectContaining({ kind: 'note' }));
    expect((await run(['auth', 'logout', '--api-url', f.origin])).exit).toBe(0);
    expect(JSON.parse(readFileSync(active, 'utf8'))).toEqual({ origin: secondProduct.origin });
    expect((await run(['auth', 'logout', '--api-url', secondProduct.origin])).exit).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    for (const [index, name] of names.entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
    await second.stop();
    await f.close();
  }
}, 30_000);
