import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pluginAgentOptions } from '../src/knowledge/agents.js';

const adapters = [
  { id: 'codex', binary: 'codex-acp', login: '.codex/auth.json', key: 'OPENAI_API_KEY' },
  { id: 'claude-code', binary: 'claude-agent-acp', login: '.claude/.credentials.json', key: 'ANTHROPIC_API_KEY' },
  { id: 'opencode', binary: 'opencode', login: '.local/share/opencode/auth.json', key: 'OPENAI_API_KEY' },
  { id: 'omp', binary: 'omp', login: '.omp/agent/models.yml', key: 'GIGACHAT_CREDENTIALS' },
];

const sandboxAvailable = process.platform === 'linux' ? Bun.which('bwrap') !== null : process.platform === 'darwin';

test.skipIf(!sandboxAvailable).each(adapters.flatMap(adapter => [
  { ...adapter, mode: 'confined' }, { ...adapter, mode: 'off' },
]))('a $id adapter can use its login and API key with sandbox mode $mode', async ({ id, binary, login, key, mode }) => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-auth-'));
  const home = join(root, 'person-home');
  mkdirSync(dirname(join(home, login)), { recursive: true });
  writeFileSync(join(home, login), JSON.stringify({ subscription: 'fixture-subscription' }));
  writeFileSync(join(home, 'unrelated.txt'), 'outside the fill');
  const ompDb = id === 'omp' ? new Database(join(home, '.omp', 'agent', 'agent.db')) : undefined;
  ompDb?.exec("PRAGMA journal_mode = WAL; CREATE TABLE fixture (token TEXT); INSERT INTO fixture VALUES ('subscription');");
  const command = join(root, binary);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const extension = join(root, 'extension');
  mkdirSync(extension);
  writeFileSync(join(extension, 'gateway.json'), 'fixture-extension');
  const interpreter = '/usr/bin/env bun';
  writeFileSync(command, `#!${interpreter}
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Database } from 'bun:sqlite';
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method !== 'initialize') return;
  const auth = JSON.parse(readFileSync(join(process.env.HOME, ${JSON.stringify(login)}), 'utf8'));
  const extension = process.argv.indexOf('--extension');
  const extensionReady = extension === -1 ? ${id !== 'omp'} :
    readFileSync(join(process.argv[extension + 1], 'gateway.json'), 'utf8') === 'fixture-extension';
  let stateReady = true;
  if (${id === 'omp'}) {
    const db = new Database(join(process.env.HOME, '.omp', 'agent', 'agent.db'));
    stateReady = db.query('SELECT token FROM fixture').get()?.token === 'subscription';
    db.exec("UPDATE fixture SET token = 'updated';");
    db.close();
  }
  const valid = auth.subscription === 'fixture-subscription' && process.env[${JSON.stringify(key)}] === 'fixture-key'
    && process.env.HTTPS_PROXY === 'http://proxy.invalid:8888' && process.env.MADARCH_RUN_TOKEN === 'fixture-token'
    && extensionReady && stateReady
    && (existsSync(join(process.env.HOME, 'unrelated.txt')) === ${mode === 'off'})
    && (process.env.SUBSCRIPTION_REGION === 'fixture-region') === ${mode === 'off'};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: valid ? 'authorized' : 'unexpected-environment' } } }) + '\\n');
});
`);
  chmodSync(command, 0o700);
  const options = pluginAgentOptions(id, {
    PATH: `${root}${delimiter}${process.env.PATH}`, HOME: home, SUBSCRIPTION_REGION: 'fixture-region',
    [key]: 'fixture-key', HTTPS_PROXY: 'http://proxy.invalid:8888',
    ...(id === 'omp' ? { MADARCH_OMP_EXTENSION: extension, MADARCH_HOME: join(root, 'madarch') } : {}),
  }, join(root, 'runs'));
  let connection: Awaited<ReturnType<typeof options.connect>> | undefined;
  const savedMode = process.env.MADARCH_FILL_SANDBOX;
  if (mode === 'off') process.env.MADARCH_FILL_SANDBOX = 'off';
  else delete process.env.MADARCH_FILL_SANDBOX;
  try {
    // Exercise the sandbox's credentials with a deterministic ACP peer.
    const { fillProfile: _profile, ...fixture } = options.adapter;
    connection = await options.connect(fixture, { cwd: workspace, fillSandbox: true, env: { ...options.environment, MADARCH_RUN_TOKEN: 'fixture-token' },
      timeoutMs: 5_000, sessionTimeoutMs: 5_000 });
    const initialized = await connection.initialize();
    expect(initialized.agentInfo?.name).toBe('authorized');
    if (ompDb !== undefined) {
      expect(ompDb.query('SELECT token FROM fixture').get()).toEqual({ token: mode === 'off' ? 'updated' : 'subscription' });
    }
  } finally {
    if (savedMode === undefined) delete process.env.MADARCH_FILL_SANDBOX;
    else process.env.MADARCH_FILL_SANDBOX = savedMode;
    await connection?.close();
    ompDb?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test.skipIf(!sandboxAvailable || process.platform !== 'linux')('prime-agent receives its machine environment and can connect to its configured socket', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prime-auth-'));
  const socket = join(root, 'agent.sock');
  const server = createServer(connection => connection.end('daemon-ready'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  let connection: Awaited<ReturnType<ReturnType<typeof pluginAgentOptions>['connect']>> | undefined;
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
    const stat = statSync(socket);
    const runtime = join(root, 'ready.json');
    writeFileSync(runtime, JSON.stringify({
      phase: 'ready', socket, socket_dev: stat.dev, socket_ino: stat.ino, env: { PRIME_FIXTURE_SETTING: 'ready' },
    }));
    const command = join(root, 'prime-agent');
    writeFileSync(command, `#!/usr/bin/env bun
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', async line => {
  const message = JSON.parse(line);
  if (message.method !== 'initialize') return;
  const socket = connect(process.argv[process.argv.indexOf('--daemon-socket') + 1]);
  const chunks = [];
  for await (const chunk of socket) chunks.push(chunk);
  const ready = Buffer.concat(chunks).toString() === 'daemon-ready' && process.env.PRIME_FIXTURE_SETTING === 'ready';
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {
    protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: ready ? 'ready' : 'missing' },
  } }) + '\\n');
});
`, { mode: 0o700 });
    const options = pluginAgentOptions('prime-agent', {
      PATH: `${root}${delimiter}${process.env.PATH}`, MADARCH_PRIME_RUNTIME_READY: runtime,
      MADARCH_PRIME_PROVIDER: 'fixture', MADARCH_PRIME_MODEL: 'fixture',
    }, join(root, 'runs'));
    const { fillProfile: _profile, ...fixture } = options.adapter;
    connection = await options.connect(fixture, { cwd: workspace, fillSandbox: true, exactEnv: true, env: options.environment,
      timeoutMs: 5_000 });
    expect((await connection.initialize()).agentInfo?.name).toBe('ready');
  } finally {
    await connection?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
