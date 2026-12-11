import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pluginAgentOptions } from '../src/knowledge/agents.js';

const sandboxAvailable = process.platform === 'linux' ? Bun.which('bwrap') !== null : process.platform === 'darwin';

test.skipIf(!sandboxAvailable).each([{ id: 'codex', binary: 'codex-acp', login: '.codex/auth.json' }, { id: 'claude-code', binary: 'claude-agent-acp', login: '.claude/.credentials.json' }])('a confined $id adapter receives the fill credential and no host subscription or provider variables', async ({ id, binary, login }) => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-auth-'));
  const home = join(root, 'person-home');
  mkdirSync(dirname(join(home, login)), { recursive: true });
  writeFileSync(join(home, login), JSON.stringify({ subscription: 'fixture-subscription' }));
  const command = join(root, binary);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const interpreter = process.platform === 'linux' ? '/runtime/bun' : process.execPath;
  writeFileSync(command, `#!${interpreter}
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method !== 'initialize') return;
  const denied = !existsSync(${JSON.stringify(join(home, login))}) && !existsSync(join(process.env.HOME, ${JSON.stringify(login)}));
  const valid = denied && !process.env.SUBSCRIPTION_REGION && !process.env.CODEX_CONFIG && !process.env.OPENAI_API_KEY
    && process.env.MADARCH_RUN_TOKEN === 'fixture-token';
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: valid ? 'confined' : 'unexpected-environment' } } }) + '\\n');
});
`);
  chmodSync(command, 0o700);
  const inherited = JSON.stringify({ model_provider: 'fixture', features: { code_mode: { enabled: true, direct_only_tool_namespaces: ['other'] } } });
  const options = pluginAgentOptions(id, {
    PATH: root, HOME: home, SUBSCRIPTION_REGION: 'fixture-region', CODEX_CONFIG: inherited,
  }, join(root, 'runs'));
  let connection: Awaited<ReturnType<typeof options.connect>> | undefined;
  try {
    connection = await options.connect(options.adapter, { cwd: workspace, fillSandbox: true, env: { ...options.environment, MADARCH_RUN_TOKEN: 'fixture-token' },
      timeoutMs: 5_000, sessionTimeoutMs: 5_000 });
    const initialized = await connection.initialize();
    expect(initialized.agentInfo?.name).toBe('confined');
  } finally {
    await connection?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
