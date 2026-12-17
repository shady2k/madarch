import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { connectAcpAgent, type AcpUpdate } from '../src/fill/acp.js';
import { ACP_ADAPTERS } from '../src/fill/acp-probe.js';
import { startFillRunHttp } from '../src/fill/attempt-listener.js';
import { pluginAgentOptions } from '../src/knowledge/agents.js';
import { startFillProfileProvider } from './fixtures/fill-profile-provider.js';

const adapterPackages = [
  '@agentclientprotocol/codex-acp@2.2.2',
  '@openai/codex@0.160.1',
  '@agentclientprotocol/claude-agent-acp@0.93.0',
  '@zed-industries/claude-code-acp@0.16.2',
  '@oh-my-pi/pi-coding-agent@18.13.2',
];
const shellPrompt = 'Run the local fixture command.';
const scopedOutput = 'Scoped result from madarch';
const profiles = [
  { agent: 'codex', binary: 'codex-acp', mode: 'agent-full-access' },
  { agent: 'claude-code', binary: 'claude-agent-acp', mode: 'default' },
  { agent: 'claude-code', binary: 'claude-code-acp', mode: 'default' },
  { agent: 'omp', binary: 'omp', mode: 'default' },
];
let buildRoot: string | undefined;
let compiled: string;
let adapterBin: string;

beforeAll(() => {
  const registered = ACP_ADAPTERS.flatMap(adapter => adapter.launches
    .filter(launch => launch.fillProfile?.platform === process.platform)
    .map(launch => [adapter.id, launch.binary].join('/'))).sort();
  expect(profiles.map(profile => [profile.agent, profile.binary].join('/')).sort()).toEqual(registered);
  buildRoot = mkdtempSync(join(tmpdir(), 'madarch-profile-cli-'));
  try {
    const installedBin = process.env.MADARCH_TEST_FILL_ADAPTER_BIN;
    if (installedBin === undefined) {
      const prefix = join(buildRoot, 'adapters');
      mkdirSync(prefix);
      const installation = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org',
        '--prefix', prefix, ...adapterPackages], { encoding: 'utf8', timeout: 420_000 });
      if (installation.error !== undefined) throw new Error('Could not install the pinned fill adapters with npm', { cause: installation.error });
      expect(installation.status, installation.stderr).toBe(0);
      adapterBin = join(prefix, 'node_modules', '.bin');
    } else {
      adapterBin = installedBin;
    }
    compiled = join(buildRoot, 'madarch');
    const build = Bun.spawnSync([process.execPath, 'build', '--compile', '--compile-autoload-package-json',
      'scripts/madarch.ts', 'src/graph/read-worker.ts', '--outfile', compiled], { timeout: 120_000 });
    expect(build.exitCode, build.stderr.toString()).toBe(0);
  } catch (error) {
    rmSync(buildRoot, { recursive: true, force: true });
    throw error;
  }
}, 550_000);

afterAll(() => { if (buildRoot !== undefined) rmSync(buildRoot, { recursive: true, force: true }); });

test.each(profiles)('$binary shell runs the compiled fill CLI inside the production sandbox', async ({ agent, binary, mode }) => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-fill-profile-'));
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  copyFileSync(compiled, join(cwd, 'madarch'));
  const outside = join(root, 'outside.txt');
  writeFileSync(outside, 'Private host fixture');
  const bin = join(root, 'adapter-bin');
  mkdirSync(bin);
  symlinkSync(realpathSync(join(adapterBin, binary)), join(bin, binary));
  const paths: string[] = [];
  const updates: AcpUpdate[] = [];
  const command = [
    'test "$(command -v madarch)" = /runtime/madarch',
    `test ! -r '${outside}'`,
    ...(agent === 'codex' ? ['test -z "$OPENAI_API_KEY"'] : []),
    "NO_PROXY='' no_proxy='' ./madarch ls",
  ].join(' && ');
  const attempt = startFillRunHttp('local-adapter', 'fixture-unit', undefined, request => {
    paths.push(new URL(request.url).pathname);
    return Response.json({ data: { text: scopedOutput + '\n' } });
  });
  const provider = startFillProfileProvider(command, shellPrompt);
  let connection: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  try {
    if (agent === 'codex') {
      mkdirSync(join(root, '.codex'));
      writeFileSync(join(root, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fixture-key' }));
    }
    const options = pluginAgentOptions(agent, {
      HOME: root,
      MADARCH_HOME: join(root, 'madarch'),
      PATH: [bin, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter),
      OPENAI_API_KEY: 'fixture-key', OPENAI_BASE_URL: new URL('/v1', provider.url).href,
      ANTHROPIC_API_KEY: 'fixture-key', ANTHROPIC_BASE_URL: provider.url.origin,
      HTTP_PROXY: provider.url.origin, HTTPS_PROXY: provider.url.origin, ALL_PROXY: provider.url.origin,
      NO_PROXY: '127.0.0.1',
      ...(agent === 'omp' ? { MADARCH_FILL_MODEL: 'anthropic/claude-sonnet-4-6' } : {}),
    }, cwd);
    expect(options.adapter.command).toBe(join(bin, binary));
    connection = await connectAcpAgent(options.adapter, {
      cwd, fillSandbox: true, exactEnv: true, timeoutMs: 30_000, sessionTimeoutMs: 45_000,
      env: { ...options.environment, MADARCH_API_URL: attempt.url, MADARCH_RUN_TOKEN: attempt.token,
        MADARCH_RUN_ID: attempt.runId, MADARCH_UNIT_ID: attempt.unitId },
      onUpdate: update => updates.push(update),
    });
    const initialized = await connection.initialize();
    if (agent === 'omp') {
      expect(initialized.protocolVersion).toBe(1);
      expect(initialized.agentInfo?.version).toBe('18.13.2');
      expect(initialized.agentCapabilities['loadSession']).toBe(true);
    }
    const session = await connection.newSession({ cwd });
    const legacyMode = session.modes as { currentModeId?: string } | undefined;
    expect(session.configOptions.find(option => option.id === 'mode')?.current ?? legacyMode?.currentModeId).toBe(mode);
    const answer = await session.prompt(shellPrompt, { signal: AbortSignal.timeout(45_000) });
    const steps = updates.filter(update => update.kind === 'tool-call' || update.kind === 'tool-call-update')
      .map(({ kind, toolKind, status, diagnostic }) => ({ kind, toolKind, status, diagnostic }));
    expect(paths, JSON.stringify({ responses: provider.responses, stop: answer.stopReason, steps })).toEqual(['/api/attempt/source/ls']);
    expect(answer.stopReason).toBe('end_turn');
    expect(steps).toContainEqual(expect.objectContaining({ toolKind: 'execute' }));
    expect(steps).toContainEqual(expect.objectContaining({ status: 'completed' }));
  } finally {
    await connection?.close();
    await attempt.close();
    await provider.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 100_000);
