import { createHash } from 'node:crypto';
import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationStoreOf } from '../src/adapters/browser-authorization.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { startFillRunHttp } from '../src/fill/attempt-listener.js';
import { main } from '../src/product/cli.js';
import * as daemon from '../src/product/daemon.js';
import { startServer } from '../src/server/http.js';
import { issueBrowserCode } from './browser-session.js';

test('CLI signs in explicitly, selects one credential, and keeps fill credentials separate', async () => {
  const installation = mkdtempSync(join(tmpdir(), 'cli-auth-home-'));
  const home = join(installation, 'products');
  const config = mkdtempSync(join(tmpdir(), 'cli-auth-config-'));
  const appFolder = join(home, 'app');
  mkdirSync(appFolder, { recursive: true });
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Wiki</title>');
  const product = join(home, 'example');
  mkdirSync(product);
  writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
  const server = await startServer({ productHome: home, appFolder, port: 0, fillProcess: false, log: () => {} });
  const attempt = startFillRunHttp('run', 'unit', undefined, () => new Response(null, { status: 204 }));
  const env: NodeJS.ProcessEnv = { ...process.env, MADARCH_HOME: installation, XDG_CONFIG_HOME: config, MADARCH_API_URL: server.url };
  delete env.MADARCH_TOKEN;
  const run = async (args: string[], extra: NodeJS.ProcessEnv = {}, input?: string) => {
    const binary = process.env.MADARCH_TEST_RELEASE_BINARY;
    const commandEnv = { ...env, ...extra };
    if (binary === undefined && input === undefined) {
      const names = ['MADARCH_HOME', 'XDG_CONFIG_HOME', 'MADARCH_API_URL', 'MADARCH_TOKEN'] as const;
      const previous = names.map(name => process.env[name]);
      for (const name of names) {
        if (commandEnv[name] === undefined) delete process.env[name];
        else process.env[name] = commandEnv[name];
      }
      const out: string[] = [];
      const err: string[] = [];
      const stdout = spyOn(console, 'log').mockImplementation(value => { out.push(String(value)); });
      const stderr = spyOn(console, 'error').mockImplementation(value => { err.push(String(value)); });
      try {
        const exit = await main(args);
        return { exit, out: out.join('\n'), err: err.join('\n') };
      } finally {
        stdout.mockRestore();
        stderr.mockRestore();
        for (const [index, name] of names.entries()) {
          if (previous[index] === undefined) delete process.env[name];
          else process.env[name] = previous[index];
        }
      }
    }
    const entry = binary === undefined ? [process.execPath, 'scripts/madarch.ts'] : [binary];
    const child = Bun.spawn([...entry, ...args], {
      env: commandEnv, stdin: input === undefined ? 'ignore' : new Blob([input]), stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { exit, out, err };
  };
  const status = ['auth', 'status'];
  const headers = (token: string) => ({ authorization: 'Bearer ' + token });
  try {
    const data = ['describe', '--api-url', server.url + '/products/example', '--json'];
    expect((await run(data)).out).toContain('INVALID_TOKEN');
    expect((await run(['describe', '--home', home, '--product', product, '--json'], { MADARCH_API_URL: undefined })).exit).toBe(1);
    for (const flag of [['--token', 'credential-sentinel'], ['--token=credential-sentinel']]) {
      const refused = await run(['describe', ...flag]);
      expect(refused.exit).toBe(2);
      expect(refused.err).toContain('The --token flag is unavailable.');
      expect(refused.err).toContain('MADARCH_TOKEN');
      expect(refused.err).toContain('--token-file');
      expect(refused.err).toContain('saved profile');
      expect(refused.err).not.toContain('credential-sentinel');
    }
    const code = await issueBrowserCode(home);
    const login = await run(['auth', 'login', '--api-url', server.url], { MADARCH_API_URL: undefined }, server.url + '/login#code=' + code + '\n');
    expect(login.exit, login.err).toBe(0);
    const dir = join(config, 'madarch', 'cli-profiles');
    const activeFile = join(dir, 'active.json');
    expect(JSON.parse(readFileSync(activeFile, 'utf8'))).toEqual({ origin: server.url });
    const file = join(dir, readdirSync(dir).find(name => name !== 'active.json')!);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(activeFile).mode & 0o777).toBe(0o600);
    const { token } = JSON.parse(readFileSync(file, 'utf8')) as { token: string };
    expect(login.out + login.err).not.toContain(token);
    const active = await run(status);
    expect(active.out).toContain('saved profile');
    expect(active.out + active.err).not.toContain(token);
    const remembered = await run(status, { MADARCH_API_URL: undefined });
    expect(remembered.exit, remembered.err).toBe(0);
    expect(remembered.out).toContain('saved profile');
    const byActive = await run(['describe', '--product', 'example', '--json'], { MADARCH_API_URL: undefined });
    expect(byActive.exit, byActive.err).toBe(0);
    const byServerAndName = await run(['describe', '--api-url', server.url, '--product', 'example', '--json']);
    expect(byServerAndName.exit, byServerAndName.out + byServerAndName.err).toBe(0);
    const byOnlyProduct = await run(['describe', '--api-url', server.url, '--json']);
    expect(byOnlyProduct.exit, byOnlyProduct.out + byOnlyProduct.err).toBe(0);
    expect(JSON.parse(byOnlyProduct.out)).toEqual(JSON.parse(byServerAndName.out));
    expect((await run([...status, '--api-url', attempt.url])).exit).toBe(1);
    const first = token[4] === 'a' ? 'b' : 'a';
    const wrongToken = token.slice(0, 4) + first + token.slice(5);
    const refused = await run(data, { MADARCH_TOKEN: wrongToken });
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.out).error).toMatchObject({ code: 'INVALID_TOKEN', message: expect.stringContaining('MADARCH_TOKEN') });
    expect((await run(data)).exit).toBe(0);
    const malformed = await run(['graph', 'search', '--limit', '-1', '--json']);
    expect(JSON.parse(malformed.out).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/limit' });
    const fileToken = join(config, 'given-token');
    writeFileSync(fileToken, token + '\n', { mode: 0o600 });
    expect((await run([...status, '--token-file', fileToken])).out).toContain('--token-file');
    expect((await run([...status, '--token-file', '/missing'], { MADARCH_TOKEN: token })).out).toContain('MADARCH_TOKEN');
    expect((await run([...status, '--token-file', fileToken], { MADARCH_TOKEN: 'wrong' })).err).toContain('MADARCH_TOKEN');
    expect((await run([...status, '--token-file', '/missing'])).exit).toBe(1);
    expect((await fetch(server.url + '/api/products', { headers: headers(token) })).status).toBe(200);
    for (const { method, path } of server.routes().filter(route => route.method !== 'ALL' && !route.path.startsWith('/api/pairing/'))) {
      const address = server.url + path.replace(/\/:\w+(?=\/|$)/g, '/example');
      const options = { method, headers: { ...headers(token), 'content-type': 'application/json', origin: server.url } };
      const invalid = await fetch(address + '?unexpected=1', options);
      expect(invalid.status, method + ' ' + path).toBe(400);
      expect(['SCHEMA_INVALID', 'INVALID_ARGUMENT'], method + ' ' + path).toContain((await invalid.json()).error.code);
      if (method !== 'GET') {
        for (const field of ['author', 'initiator', 'client', 'delegatedBy', 'delegated_by']) {
          const invalid = await fetch(address, { ...options, body: JSON.stringify({ [field]: 'example' }) });
          expect(invalid.status, method + ' ' + path + ' ' + field).toBe(400);
          const error = (await invalid.json()).error;
          expect(['SCHEMA_INVALID', 'INVALID_ARGUMENT']).toContain(error.code);
          expect(error.path).toBe('/' + field);
        }
      }
    }
    for (const [path, field] of [
      ['/products/%20/api/products', 'product'],
      ['/products/example/api/operations/%20', 'operationId'],
      ['/products/example/api/fill-runs/%20', 'run'],
    ]) {
      const invalid = await fetch(server.url + path, { headers: headers(token) });
      expect(invalid.status, path).toBe(400);
      expect((await invalid.json()).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/' + field });
    }
    expect((await fetch(server.url + '/api/products', { headers: headers(attempt.token) })).status).toBe(401);
    expect((await fetch(attempt.url, { headers: headers(token) })).status).toBe(401);
    expect((await fetch(attempt.url, { headers: headers(attempt.token) })).status).toBe(204);
    const db = await createDatabaseOwner({ store: authorizationStoreOf(home), database: 'authorization', connectOnly: true });
    try {
      const second = join(home, 'other');
      mkdirSync(second);
      writeFileSync(join(second, 'workspace.yaml'), 'schemaVersion: 1\nid: other\nname: Other\n');
      expect((await fetch(server.url + '/products/other/api/product', { headers: headers(token) })).status).toBe(200);
      if (process.env.MADARCH_TEST_RELEASE_BINARY === undefined) {
        const localDaemon = spyOn(daemon, 'daemonUrl').mockReturnValue(server.url);
        const cwd = process.cwd();
        const cliEnv = { MADARCH_API_URL: undefined };
        try {
          process.chdir(product);
          const inProduct = await run(['describe', '--json'], cliEnv);
          expect(inProduct.exit, inProduct.out + inProduct.err).toBe(0);
          process.chdir(cwd);
          const byName = await run(['describe', '--home', home, '--product', 'example', '--json'], cliEnv);
          expect(byName.exit, byName.out + byName.err).toBe(0);
        } finally {
          process.chdir(cwd);
          localDaemon.mockRestore();
        }
      }
      const base = server.url + '/products/example';
      const access = (command: string, ...args: string[]) => run(['access', command, ...args, '--api-url', base, '--json']);
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      const issued = await access('create', 'Automation script', '--product-scope', 'current', '--actions', 'read', '--expires-at', expiresAt);
      expect(issued.exit, issued.err).toBe(0);
      const { token: delegated, access: grant } = JSON.parse(issued.out);
      const rights = { headers: headers(delegated) };
      for (const command of [['plugin', 'check', product], ['fill', '--probe-acp']]) {
        const local = await run([...command, '--api-url', base, '--json'], { MADARCH_TOKEN: delegated });
        expect(local.exit, command.join(' ')).toBe(1);
        expect(JSON.parse(local.out).error).toMatchObject({
          code: 'INVALID_TOKEN', message: expect.stringContaining('personal CLI credential'),
        });
      }
      const store = await db.run(tx => tx.query<{ secret_hash: string }>('SELECT secret_hash FROM auth_delegated_tokens WHERE id = $1', [grant.id]));
      expect(store.rows[0]?.secret_hash).toBe(createHash('sha256').update(delegated).digest('hex'));
      const listed = await access('list');
      expect(listed.exit, listed.err).toBe(0);
      expect(listed.out).not.toContain(delegated);
      expect(listed.out).not.toContain(store.rows[0]!.secret_hash);
      expect(JSON.parse(listed.out).data).toContainEqual(grant);
      expect((await run(data, { MADARCH_TOKEN: delegated })).exit).toBe(0);
      const discovered = await fetch(base + '/api/operations', rights);
      expect(discovered.status).toBe(200);
      const visible = (await discovered.json()).data.map((entry: { id: string }) => entry.id);
      expect(visible).toContain('graph.show');
      expect(visible).not.toContain('access.create');
      expect(visible).not.toContain('entity.create');
      const products = await fetch(server.url + '/api/products', rights);
      expect((await products.json()).products.map((item: { folder: string }) => item.folder)).toEqual(['example']);
      expect((await fetch(base + '/api/product', rights)).status).toBe(200);
      const refusedRoutes = await Promise.all([
        fetch(server.url + '/products/other/api/product', rights),
        fetch(server.url + '/products/other/graphql', { ...rights, method: 'POST' }),
        fetch(server.url + '/products/other/api/events', rights),
        fetch(server.url + '/products/other/render/diagram', rights),
        fetch(server.url + '/products/other/api/source', rights),
        fetch(base + '/api/access-tokens', rights),
        fetch(base + '/api/entities', { method: 'POST', headers: { ...rights.headers, 'content-type': 'application/json' }, body: '{"kind":"note"}' }),
        fetch(base + '/api/reset', { ...rights, method: 'POST' }),
      ]);
      expect(refusedRoutes.map(response => response.status)).toEqual(Array(8).fill(403));
      expect((await fetch(attempt.url, rights)).status).toBe(401);
      await db.run(tx => tx.query('UPDATE auth_principals SET local_owner = false WHERE id = $1', [grant.delegatedBy]));
      try {
        expect((await fetch(base + '/api/product', rights)).status).toBe(401);
      } finally {
        await db.run(tx => tx.query('UPDATE auth_principals SET local_owner = true WHERE id = $1', [grant.delegatedBy]));
      }
      const revoked = await access('revoke', grant.id);
      expect(revoked.exit, revoked.err).toBe(0);
      expect(JSON.parse(revoked.out)).toMatchObject({ id: grant.id, revokedAt: expect.any(String), lastUsedAt: expect.any(String) });
      expect((await fetch(base + '/api/product', rights)).status).toBe(401);

      const deleteOnly = await access('create', 'Maintenance script', '--product-scope', 'all', '--actions', 'delete', '--expires-at', expiresAt);
      expect(deleteOnly.exit, deleteOnly.err).toBe(0);
      const { token: maintenance, access: limited } = JSON.parse(deleteOnly.out);
      const maintenanceHeaders = headers(maintenance);
      expect((await fetch(base + '/api/product', { headers: maintenanceHeaders })).status).toBe(403);
      expect((await fetch(base + '/api/reset', { headers: maintenanceHeaders, method: 'POST' })).status).toBe(403);
      await db.run(tx => tx.query("UPDATE auth_delegated_tokens SET created_at = now() - interval '1 day', expires_at = now() - interval '1 second' WHERE id = $1", [limited.id]));
      expect((await fetch(base + '/api/product', { headers: maintenanceHeaders })).status).toBe(401);

      await db.run(tx => tx.query("UPDATE auth_access_tokens SET expires_at = now() - interval '1 second'"));
      expect(JSON.parse((await run(data)).out).error.code).toBe('INVALID_TOKEN');
      await db.run(tx => tx.query("UPDATE auth_access_tokens SET expires_at = now() + interval '1 hour', revoked_at = now()"));
      expect(JSON.parse((await run(data)).out).error.code).toBe('INVALID_TOKEN');
    } finally { await db.close(); }
    const logout = await run(['auth', 'logout'], { MADARCH_API_URL: undefined });
    expect(logout.exit, logout.err).toBe(0);
    expect(logout.out + logout.err).not.toContain(token);
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(join(config, 'madarch', 'cli-profiles', 'active.json'))).toBe(false);
  } finally {
    await attempt.close();
    await server.stop();
  }
});
