import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AcpFillProfileRefusal, AcpSessionOpenError, connectAcpAgent, type AcpFillProfile } from '../src/fill/acp.js';
import { pluginAgentOptions } from '../src/knowledge/agents.js';
import { startFillRunHttp } from '../src/fill/attempt-listener.js';
import { fillAgentLaunch } from '../src/plugin/agent-sandbox.js';
import { darwinFillProfile } from '../src/plugin/sandbox-darwin.js';

const available = process.platform === 'linux' ? Bun.which('bwrap') !== null
  : process.platform === 'darwin';
const linuxSandboxAvailable = process.platform === 'linux' && available;

const bwrap = process.platform === 'linux' ? Bun.which('bwrap') : null;
test.skipIf(bwrap === null)(
  bwrap === null ? 'Linux fill CA bundles (requires Linux with bubblewrap)' : 'a Linux fill reads regular files and follows multistage CA and resolver links',
  () => {
    const scratch = mkdtempSync(join(tmpdir(), 'fill-system-files-'));
    try {
      const etc = join(scratch, 'etc');
      const cwd = join(scratch, 'workspace');
      const hostHome = join(scratch, 'host-home');
      for (const directory of ['ssl/certs', 'static/ssl/certs', 'store']) mkdirSync(join(etc, directory), { recursive: true });
      mkdirSync(join(hostHome, '.codex'), { recursive: true });
      mkdirSync(cwd);
      writeFileSync(join(hostHome, '.codex/auth.json'), 'fixture sign-in');
      writeFileSync(join(etc, 'ssl/certs/regular.pem'), 'regular certificate');
      for (const name of ['ca-bundle.crt', 'ca-certificates.crt']) {
        symlinkSync('/etc/static/ssl/certs/' + name, join(etc, 'ssl/certs', name));
        symlinkSync('../../../store/' + name, join(etc, 'static/ssl/certs', name));
        writeFileSync(join(etc, 'store', name), name);
      }
      for (const name of ['resolv.conf', 'hosts', 'nsswitch.conf']) {
        symlinkSync('static/' + name, join(etc, name));
        symlinkSync('/etc/store/' + name, join(etc, 'static', name));
        writeFileSync(join(etc, 'store', name), name);
      }
      const read = `
        import { openSync, readFileSync } from 'node:fs';
        import { join } from 'node:path';
        const paths = ['/etc/ssl/certs/regular.pem', '/etc/ssl/certs/ca-bundle.crt', '/etc/ssl/certs/ca-certificates.crt',
          '/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf', process.env.SSL_CERT_FILE];
        const auth = join(process.env.HOME, '.codex/auth.json');
        let authWritable = true;
        try { openSync(auth, 'r+'); } catch (error) { if (error.code !== 'EROFS') throw error; authWritable = false; }
        console.log(JSON.stringify({ contents: [...paths, auth].map(path => readFileSync(path, 'utf8')), authWritable }));
      `;
      const child = Bun.spawnSync([bwrap!, '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc',
        '--bind', scratch, scratch, '--ro-bind', etc, '/etc', '--', process.execPath, '-e', `
          import { fillAgentLaunch } from ${JSON.stringify(new URL('../src/plugin/agent-sandbox.js', import.meta.url).href)};
          delete process.env.MADARCH_FILL_SANDBOX;
          process.env.SSL_CERT_FILE = '/etc/static/ssl/certs/ca-bundle.crt';
          const launch = await fillAgentLaunch({
            id: 'codex', command: process.execPath, args: ['-e', ${JSON.stringify(read)}],
            fillAccess: { homePaths: ['.codex/auth.json'] },
          }, process.execPath, { cwd: ${JSON.stringify(cwd)}, env: { HOME: ${JSON.stringify(hostHome)} }, exactEnv: true });
          try {
            const child = Bun.spawnSync([launch.command, ...launch.args], { env: launch.env });
            process.stdout.write(child.stdout);
            process.stderr.write(child.stderr);
            process.exitCode = child.exitCode;
          } finally { launch.dispose(); }
        `], { env: { ...process.env, TMPDIR: scratch } });
      expect(child.stderr.toString()).toBe('');
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(child.stdout.toString())).toEqual({
        contents: ['regular certificate', 'ca-bundle.crt', 'ca-certificates.crt', 'resolv.conf', 'hosts', 'nsswitch.conf',
          'ca-bundle.crt', 'fixture sign-in'],
        authWritable: false,
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test.skipIf(!available).each(['confined', 'off'])('an ACP fill reads and reports through madarch in mode %s', async (mode) => {
  const scratch = mkdtempSync(join(tmpdir(), 'fill-agent-boundary-'));
  const outside = join(scratch, 'private.txt');
  const cwd = join(scratch, 'workspace');
  mkdirSync(cwd);
  writeFileSync(outside, 'outside the fill');
  expect(readFileSync(outside, 'utf8')).toBe('outside the fill');
  const seen: unknown[] = [];
  const endpoint = startFillRunHttp('isolation-test', 'unit', undefined, async request => {
    const path = new URL(request.url).pathname;
    seen.push([path, request.method === 'POST' ? await request.json() : {}]);
    return Response.json({ data: { text: '' } });
  });
  let connection: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  const savedMode = process.env.MADARCH_FILL_SANDBOX;
  if (mode === 'off') process.env.MADARCH_FILL_SANDBOX = 'off';
  else delete process.env.MADARCH_FILL_SANDBOX;
  try {
    connection = await connectAcpAgent({
      id: 'sandbox-fixture', command: process.execPath,
      args: [
        fileURLToPath(new URL('./fixtures/acp-fake-agent/acp-fake-agent.ts', import.meta.url)),
        '--scenario', 'fill-cli-isolation', '--outside', pathToFileURL(outside).href,
      ],
    }, { cwd, fillSandbox: true, env: { MADARCH_API_URL: endpoint.url, MADARCH_RUN_TOKEN: endpoint.token, MADARCH_RUN_ID: endpoint.runId, MADARCH_UNIT_ID: endpoint.unitId } });
    await connection.initialize();
    const session = await connection.newSession({ cwd });
    const answer = await session.prompt('Finish the fill.');
    expect(JSON.parse(answer.text)).toMatchObject({
      outsideReadable: mode === 'off',
      permission: { outcome: { outcome: 'selected', optionId: 'once' } },
      read: { isError: false },
      result: { isError: false },
    });
    expect(seen).toEqual([['/api/attempt/source/ls', {}], ['/api/fill-runs/isolation-test/units/unit/report-problem', { place: { target: { kind: 'fixture', key: { name: 'fixture' } }, line: 1 }, message: 'Fixture report' }]]);
  } finally {
    if (savedMode === undefined) delete process.env.MADARCH_FILL_SANDBOX;
    else process.env.MADARCH_FILL_SANDBOX = savedMode;
    await connection?.close();
    await endpoint.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('a production adapter without a verified profile is refused before its process starts', async () => {
  await expect(connectAcpAgent({
    id: 'sandbox-fixture', command: process.execPath, fillProfile: null,
  }, { cwd: tmpdir(), fillSandbox: true })).rejects.toThrow('no verified shell profile for the selected executable');
});

test('an explicitly unconfined fill admits a verified profile', async () => {
  const savedMode = process.env.MADARCH_FILL_SANDBOX;
  process.env.MADARCH_FILL_SANDBOX = 'off';
  try {
    const connection = await connectAcpAgent({
      id: 'fixture', command: process.execPath, fillProfile: { platform: 'linux', version: '1.0.0' },
    }, { cwd: tmpdir(), fillSandbox: true });
    await connection.close();
  } finally {
    if (savedMode === undefined) delete process.env.MADARCH_FILL_SANDBOX;
    else process.env.MADARCH_FILL_SANDBOX = savedMode;
  }
});

test.skipIf(!linuxSandboxAvailable).each([
  { installed: undefined, reason: 'could not establish the version of @openai/codex/bin/codex.js' },
  { installed: '0.160.0', reason: 'the profile requires @openai/codex/bin/codex.js at version 0.160.1' },
])('a verified profile refuses an incompatible Codex dependency ($installed)', async ({ installed, reason }) => {
  const root = mkdtempSync(join(tmpdir(), 'fill-profile-dependency-'));
  try {
    const command = join(root, 'fixture-acp');
    writeFileSync(command, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    if (installed !== undefined) {
      const dependency = join(root, 'node_modules', '@openai', 'codex');
      mkdirSync(join(dependency, 'bin'), { recursive: true });
      writeFileSync(join(dependency, 'bin', 'codex.js'), '');
      writeFileSync(join(dependency, 'package.json'), JSON.stringify({ version: installed }));
    }
    await expect(connectAcpAgent({
      id: 'fixture', command, fillProfile: {
        platform: 'linux', version: '1.0.0',
        dependency: { entry: '@openai/codex/bin/codex.js', packageFile: '../package.json', version: '0.160.1' },
      },
    }, { cwd: root, fillSandbox: true })).rejects.toThrow(reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!linuxSandboxAvailable).each([
  { scenario: 'default', version: '2.0.0', reason: 'requires 2.0.0; initialize reported 1.0.0' },
  { scenario: 'config-no-state', version: '1.0.0', reason: 'the adapter did not confirm its verified session mode' },
  { scenario: 'refuse-mode', version: '1.0.0', reason: 'Mode is unavailable for this fixture' },
])('a verified profile reports the adapter refusal ($scenario)', async ({ scenario, version, reason }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'fill-profile-refusal-'));
  const fillProfile: AcpFillProfile = {
    platform: 'linux', version, mode: { id: 'mode', value: 'fixture-mode', select: true },
  };
  let connection: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  try {
    const active = await connectAcpAgent({
      id: 'fixture', command: process.execPath, fillProfile,
      args: [fileURLToPath(new URL('./fixtures/acp-fake-agent/acp-fake-agent.ts', import.meta.url)), '--scenario', scenario],
    }, { cwd, fillSandbox: true });
    connection = active;
    const failure = await (async () => {
      await active.initialize();
      await active.newSession({ cwd });
    })().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(scenario === 'default' ? AcpFillProfileRefusal : AcpSessionOpenError);
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error("Expected an error");
    expect(failure.message).toContain(reason);
    if (scenario !== 'default') {
      expect(await Promise.race([active.closed.then(() => true), Bun.sleep(1_000).then(() => false)])).toBe(true);
    }
  } finally {
    await connection?.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test.skipIf(!linuxSandboxAvailable).each([false, true])('OMP marks credentials opaque when a host database is copied (%s)', async (hasDatabase) => {
  const root = mkdtempSync(join(tmpdir(), 'fill-omp-state-'));
  const home = join(root, 'home');
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  mkdirSync(home);
  let launch: Awaited<ReturnType<typeof fillAgentLaunch>> | undefined;
  try {
    if (hasDatabase) {
      const state = join(home, '.omp', 'agent');
      mkdirSync(state, { recursive: true });
      const database = new Database(join(state, 'agent.db'));
      database.exec('CREATE TABLE fixture (id INTEGER)');
      database.close();
    }
    launch = await fillAgentLaunch({ id: 'omp', command: process.execPath }, process.execPath, {
      cwd, fillSandbox: true, env: { HOME: home }, exactEnv: true,
    });
    expect(launch.opaqueCredentials).toBe(hasDatabase);
  } finally {
    launch?.dispose?.();
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!linuxSandboxAvailable)('OMP selects its own adapter before PATH and refuses an incompatible PATH adapter before a session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fill-omp-selection-'));
  const cwd = join(root, 'workspace');
  const home = join(root, 'home');
  const ownBin = join(home, 'agents/omp/node_modules/.bin');
  const systemBin = join(root, 'bin');
  const outside = join(root, 'outside');
  const env = { HOME: home, MADARCH_HOME: home, PATH: systemBin };
  const installed = join(ownBin, 'omp');
  const system = join(systemBin, 'omp');
  let active: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  try {
    for (const folder of [cwd, ownBin, systemBin]) mkdirSync(folder, { recursive: true });
    writeFileSync(outside, 'outside the sandbox');
    for (const [file, version] of [[installed, '18.13.2'], [system, '19.5.1']] as const) {
      writeFileSync(file, `#!/usr/bin/env bun
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
if (existsSync(${JSON.stringify(outside)})) process.exit(2);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.method !== 'initialize') process.exit(3);
  console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
    protocolVersion: 1, agentInfo: { name: 'Fixture', version: '${version}' },
    agentCapabilities: { loadSession: true },
  } }));
}
`, { mode: 0o700 });
    }
    const start = async (expected: string) => {
      const options = pluginAgentOptions('omp', env, cwd);
      expect(options.adapter.command).toBe(expected);
      return await options.connect(options.adapter, { cwd, env: options.environment, fillSandbox: true, exactEnv: true });
    };
    active = await start(installed);
    expect((await active.initialize()).agentInfo?.version).toBe('18.13.2');
    await active.close();
    rmSync(installed);
    active = await start(system);
    const failure = await active.initialize().catch((error: unknown) => error);
    if (!(failure instanceof AcpFillProfileRefusal)) throw new Error('Expected a profile refusal during initialize', { cause: failure });
    expect(failure.message).toContain(`${system} from PATH`);
    expect(failure.message).toContain('requires 18.13.2; initialize reported 19.5.1');
    await expect(active.newSession({ cwd })).rejects.toThrow('must be initialized');
  } finally {
    await active?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an invalid sandbox setting refuses to launch an ACP fill', async () => {
  const savedMode = process.env.MADARCH_FILL_SANDBOX;
  process.env.MADARCH_FILL_SANDBOX = 'invalid';
  try {
    await expect(connectAcpAgent({ id: 'fixture', command: process.execPath }, { cwd: tmpdir(), fillSandbox: true }))
      .rejects.toThrow('MADARCH_FILL_SANDBOX accepts only unset or off');
  } finally {
    if (savedMode === undefined) delete process.env.MADARCH_FILL_SANDBOX;
    else process.env.MADARCH_FILL_SANDBOX = savedMode;
  }
});

test.skipIf(process.platform !== 'linux' || Bun.file('/run/current-system/sw/bin/bwrap').size > 0)(
  'a Linux fill with no system or installed bubblewrap is refused', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'fill-no-bwrap-'));
    try {
      const child = Bun.spawnSync([process.execPath, '-e', `
        import { connectAcpAgent } from ${JSON.stringify(new URL('../src/fill/acp.js', import.meta.url).href)};
        await connectAcpAgent({ id: 'fixture', command: process.execPath }, { cwd: process.cwd(), fillSandbox: true });
      `], { cwd: scratch, env: { PATH: scratch, MADARCH_HOME: scratch, HOME: scratch } });
      expect(child.exitCode).toBe(1);
      expect(child.stderr.toString()).toContain('no verified bubblewrap (bwrap) is installed');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test('the macOS profile allows path resolution and system DNS and TLS', () => {
  const policy = darwinFillProfile('/private/tmp/work', ['/opt/adapter'], ['/opt/adapter/bin/agent'], ['/opt/adapter/bin']);
  for (const rule of ['(deny default)', '(allow file-read-metadata)', '(literal "/private/etc/resolv.conf")',
    '(subpath "/private/etc/ssl")', '(global-name "com.apple.mDNSResponder")', '(global-name "com.apple.trustd")',
    '(allow process-exec (literal "/opt/adapter/bin/agent") (subpath "/opt/adapter/bin"))']) {
    expect(policy).toContain(rule);
  }
});
