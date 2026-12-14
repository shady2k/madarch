import { expect, spyOn, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/product/cli.js';
import { pairingFixture, permitted, tenMinutes } from './pairing-fixture.js';

test('connect saves a private file or usable profile and reports rejection without exposing credentials', async () => {
  const f = await pairingFixture(true);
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
