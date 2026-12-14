import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureCliToken, serveCliFixture } from './cli-credential.js';
import { API_URL_OPTION_HELP, PRODUCT_OPTION_HELP } from '../src/product/cli-authorization.js';
import { main } from '../src/product/cli.js';
import * as daemon from '../src/product/daemon.js';
import { cliProfilePath, deleteCliProfile, saveCliProfile } from '../src/product/home.js';

interface RecordedRequest {
  method: string;
  path: string;
}

async function runCli(args: readonly string[], options: { token?: string | null; apiUrl?: string } = {}): Promise<{ exit: number; out: string; err: string }> {
  const names = ['MADARCH_TOKEN', 'MADARCH_API_URL', 'MADARCH_RUN_TOKEN'] as const;
  const previous = names.map(name => process.env[name]);
  if (options.token === null) delete process.env.MADARCH_TOKEN;
  else process.env.MADARCH_TOKEN = options.token ?? fixtureCliToken;
  if (options.apiUrl === undefined) delete process.env.MADARCH_API_URL;
  else process.env.MADARCH_API_URL = options.apiUrl;
  delete process.env.MADARCH_RUN_TOKEN;
  const out: string[] = [];
  const err: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(value => { out.push(String(value) + '\n'); });
  const error = spyOn(console, 'error').mockImplementation(value => { err.push(String(value) + '\n'); });
  const writeOut = spyOn(process.stdout, 'write').mockImplementation(value => { out.push(String(value)); return true; });
  const writeErr = spyOn(process.stderr, 'write').mockImplementation(value => { err.push(String(value)); return true; });
  try {
    const exit = await main(args);
    return { exit, out: out.join(''), err: err.join('') };
  } finally {
    log.mockRestore(); error.mockRestore(); writeOut.mockRestore(); writeErr.mockRestore();
    for (const [index, name] of names.entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
  }
}

function fixtureServer(products: readonly string[] | undefined) {
  const operations: RecordedRequest[] = [];
  const server = serveCliFixture(async request => {
    const url = new URL(request.url);
    if (url.pathname === '/api/products') {
      return products === undefined
        ? new Response(null, { status: 404 })
        : Response.json({ products: products.map(folder => ({ name: folder, folder })) });
    }
    operations.push({ method: request.method, path: url.pathname });
    if (url.pathname.endsWith('/api/graph/schema')) {
      return Response.json({ data: { kinds: [], total: 0 }, _meta: { catalogueRevision: 'rev', truncated: false } });
    }
    return Response.json({ error: { code: 'OPERATION_UNAVAILABLE', message: 'No such operation.' } }, { status: 404 });
  });
  return { server, operations };
}

test('--api-url server with --product resolves to the product route', async () => {
  const { server, operations } = fixtureServer(['shop']);
  try {
    const byName = await runCli(['graph', 'schema', '--api-url', server.url.origin, '--product', 'shop', '--json']);
    expect(byName.exit, byName.err).toBe(0);
    expect(operations).toEqual([{ method: 'GET', path: '/products/shop/api/graph/schema' }]);
  } finally { await server.stop(true); }
});

test('--product accepts a folder path and uses its product folder name', async () => {
  const { server, operations } = fixtureServer([]);
  try {
    const result = await runCli(['graph', 'schema', '--api-url', server.url.origin, '--product', '/srv/products/catalog', '--json']);
    expect(result.exit, result.err).toBe(0);
    expect(operations).toEqual([{ method: 'GET', path: '/products/catalog/api/graph/schema' }]);
  } finally { await server.stop(true); }
});

test('a product URL works with or without the same --product', async () => {
  const { server, operations } = fixtureServer([]);
  try {
    const address = server.url.origin + '/products/shop';
    const plain = await runCli(['graph', 'schema', '--api-url', address, '--json']);
    expect(plain.exit, plain.err).toBe(0);
    const named = await runCli(['graph', 'schema', '--api-url', address, '--product', 'shop', '--json']);
    expect(named.exit, named.err).toBe(0);
    expect(operations.map(item => item.path)).toEqual([
      '/products/shop/api/graph/schema',
      '/products/shop/api/graph/schema',
    ]);
  } finally { await server.stop(true); }
});

test('a product URL with another --product is an explicit conflict', async () => {
  const { server, operations } = fixtureServer([]);
  try {
    const result = await runCli(['graph', 'schema', '--api-url', server.url.origin + '/products/shop', '--product', 'other', '--json']);
    expect(result.exit).toBe(2);
    const error = JSON.parse(result.out).error as { code: string; message: string };
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('conflicts');
    expect(error.message).toContain('shop');
    expect(error.message).toContain('other');
    expect(operations).toEqual([]);
  } finally { await server.stop(true); }
});

test('a bare server URL chooses the only product, or names the choice when there are several or none', async () => {
  const one = fixtureServer(['only']);
  try {
    const result = await runCli(['graph', 'schema', '--api-url', one.server.url.origin, '--json']);
    expect(result.exit, result.err).toBe(0);
    expect(one.operations).toEqual([{ method: 'GET', path: '/products/only/api/graph/schema' }]);
  } finally { await one.server.stop(true); }

  const several = fixtureServer(['alpha', 'beta']);
  try {
    const result = await runCli(['graph', 'schema', '--api-url', several.server.url.origin, '--json']);
    expect(result.exit).toBe(2);
    const error = JSON.parse(result.out).error as { code: string; message: string };
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('several products');
    expect(error.message).toContain('alpha');
    expect(error.message).toContain('beta');
    expect(error.message).toContain('--product <name>');
    expect(several.operations).toEqual([]);
  } finally { await several.server.stop(true); }

  const none = fixtureServer([]);
  try {
    const result = await runCli(['graph', 'schema', '--api-url', none.server.url.origin, '--json']);
    expect(result.exit).toBe(2);
    const error = JSON.parse(result.out).error as { code: string; message: string };
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('No product is available');
    expect(none.operations).toEqual([]);
  } finally { await none.server.stop(true); }
});

test('an invalid product URL or product segment is refused before any request', async () => {
  const { server, operations } = fixtureServer(['shop']);
  try {
    for (const address of [
      server.url.origin + '/products',
      server.url.origin + '/products/',
      server.url.origin + '/products/a%2Fb',
      server.url.origin + '/products/..%5Cx',
    ]) {
      const result = await runCli(['graph', 'schema', '--api-url', address, '--json']);
      expect(result.exit, address).toBe(2);
      expect(JSON.parse(result.out).error).toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(operations).toEqual([]);
  } finally { await server.stop(true); }
});

test('a server with no product listing keeps serving a standalone product at its root', async () => {
  const { server, operations } = fixtureServer(undefined);
  try {
    const result = await runCli(['graph', 'schema', '--api-url', server.url.origin, '--json']);
    expect(result.exit, result.err).toBe(0);
    expect(operations).toEqual([{ method: 'GET', path: '/api/graph/schema' }]);
  } finally { await server.stop(true); }
});

test('product discovery reports credential, server and connection failures as exit 1', async () => {
  for (const [status, code] of [[401, 'INVALID_TOKEN'], [503, 'OPERATION_UNAVAILABLE']] as const) {
    const server = serveCliFixture(request => new URL(request.url).pathname === '/api/products'
      ? new Response(null, { status })
      : new Response(null, { status: 404 }));
    const origin = server.url.origin;
    try {
      const result = await runCli(['graph', 'schema', '--api-url', origin, '--json']);
      expect(result.exit, result.out).toBe(1);
      const error = JSON.parse(result.out).error;
      expect(error.code).toBe(code);
      expect(error.message).not.toContain('--product');
    } finally { await server.stop(true); }
    if (status === 503) {
      const disconnected = await runCli(['graph', 'schema', '--api-url', origin, '--json']);
      expect(disconnected.exit, disconnected.out).toBe(1);
      expect(JSON.parse(disconnected.out).error).toMatchObject({ code: 'OPERATION_UNAVAILABLE', message: expect.stringContaining('could not be reached') });
    }
  }
});

const compact = (text: string) => [...text].filter(char => char !== ' ' && char !== '\n' && char !== '\r' && char !== '\t').join('');

test('the active server saved by sign-in is used when --api-url and MADARCH_API_URL are absent', async () => {
  const { server, operations } = fixtureServer([]);
  const explicit = fixtureServer([]);
  const config = mkdtempSync(join(tmpdir(), 'cli-active-server-'));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = config;
  try {
    await saveCliProfile(explicit.server.url.origin, fixtureCliToken);
    await saveCliProfile(server.url.origin, fixtureCliToken);
    await deleteCliProfile(explicit.server.url.origin);
    expect(existsSync(cliProfilePath(explicit.server.url.origin))).toBe(false);
    expect(existsSync(cliProfilePath(server.url.origin))).toBe(true);
    expect(JSON.parse(readFileSync(join(config, 'madarch', 'cli-profiles', 'active.json'), 'utf8'))).toEqual({ origin: server.url.origin });
    const status = await runCli(['auth', 'status'], { token: null });
    expect(status.exit, status.err).toBe(0);
    expect(status.out).toContain('saved profile');
    expect(status.out).toContain(server.url.origin);
    const byActive = await runCli(['graph', 'schema', '--product', 'shop', '--json'], { token: null });
    expect(byActive.exit, byActive.err).toBe(0);
    expect(operations).toEqual([{ method: 'GET', path: '/products/shop/api/graph/schema' }]);
    const explicitWins = await runCli(['graph', 'schema', '--api-url', explicit.server.url.origin, '--product', 'shop', '--json']);
    expect(explicitWins.exit, explicitWins.err).toBe(0);
    expect(explicit.operations).toEqual([{ method: 'GET', path: '/products/shop/api/graph/schema' }]);
    const byEnvironment = await runCli(['graph', 'schema', '--product', 'shop', '--json'], { apiUrl: explicit.server.url.origin });
    expect(byEnvironment.exit, byEnvironment.out).toBe(0);
    expect(explicit.operations).toHaveLength(2);
    const product = join(config, 'shop');
    mkdirSync(product);
    writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: shop\nname: Shop\n');
    const localDaemon = spyOn(daemon, 'daemonUrl').mockReturnValue(explicit.server.url.origin);
    try {
      const byHome = await runCli(['graph', 'schema', '--home', config, '--product', 'shop', '--json']);
      expect(byHome.exit, byHome.out).toBe(0);
      expect(explicit.operations).toHaveLength(3);
      expect(localDaemon).toHaveBeenCalledWith({ home: config, preferPublic: true });
    } finally { localDaemon.mockRestore(); }
    const stoppedHome = await runCli(['graph', 'schema', '--home', join(config, 'stopped'), '--product', 'shop', '--json'], { token: null });
    expect(stoppedHome.exit, stoppedHome.out).toBe(1);
    expect(JSON.parse(stoppedHome.out).error).toMatchObject({ code: 'OPERATION_UNAVAILABLE', message: expect.stringContaining('No madarch daemon is running for --home') });
    expect(operations).toHaveLength(1);
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    rmSync(config, { recursive: true, force: true });
    await server.stop(true);
    await explicit.server.stop(true);
  }
});

test('--api-url and --product help text is shared across commands', async () => {
  for (const args of [
    ['graph', 'schema', '--help'],
    ['entity', 'list', '--help'],
    ['work', 'list', '--help'],
    ['describe', '--help'],
    ['fill', 'start', '--help'],
  ]) {
    const result = await runCli(args);
    expect(result.exit, args.join(' ')).toBe(0);
    expect(compact(result.out), args.join(' ')).toContain(compact(API_URL_OPTION_HELP));
    expect(compact(result.out), args.join(' ')).toContain(compact(PRODUCT_OPTION_HELP));
  }
  const auth = await runCli(['auth', 'status', '--help']);
  expect(auth.exit).toBe(0);
  expect(compact(auth.out)).toContain(compact(API_URL_OPTION_HELP));
});
