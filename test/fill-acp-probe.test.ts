import { fixtureCliToken, serveCliFixture } from './cli-credential.js';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ACP_ADAPTERS, acpAdapterBinFolder, acpAgentFolder, acpAuthState, acpLaunchArgsOf, acpLaunchOf, adapterInstallCommand, claudeConfigFolder, formatAcpProbe, formatBytes, madarchAgentsFolder, probeAcpAgents, type AcpAdapterCatalogueEntry } from '../src/fill/acp-probe.js';

const scratch: string[] = [];
afterEach(() => { for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function scratchFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-acp-probe-'));
  scratch.push(folder);
  return folder;
}

/**
 * Write an executable fake adapter into `folder` and answer with its path.
 * The program is a shell wrapper around this test process's own runtime, so
 * the fake needs nothing on PATH: a machine of the test's own is a PATH the
 * test holds, and a real adapter on the machine's own PATH must never be what
 * a test connects to.
 */
function program(folder: string, name: string, source: string): string {
  mkdirSync(folder, { recursive: true });
  const script = join(folder, `${name}.program.js`);
  writeFileSync(script, source);
  const file = join(folder, name);
  writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}
const fakeAdapter = program;

const ANSWERING_ADAPTER = `#!/usr/bin/env bun
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
const record = join(dirname(process.argv[1] ?? '.'), 'record.jsonl');
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (!line.trim()) return;
  appendFileSync(record, line + '\\n');
  const message = JSON.parse(line);
  if (message.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'fake-claude-agent', version: '9.9.9' }, authMethods: [{ id: 'claude-login' }] } }) + '\\n');
});
`;

const failingAdapter = `#!/usr/bin/env bun
process.stderr.write('fake adapter: no credentials on this machine\\n');
process.exit(3);
`;

/** A machine of the test's own: a home, a madarch home, and an empty PATH. */
function machine(): { home: string; env: NodeJS.ProcessEnv; path: string } {
  const home = scratchFolder();
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  return { home, env: { HOME: home, MADARCH_HOME: join(home, 'madarch') }, path: bin };
}

function entry(overrides: Partial<AcpAdapterCatalogueEntry> = {}): AcpAdapterCatalogueEntry {
  return {
    id: 'claude-code',
    label: 'Claude Code',
    fillAgent: 'claude',
    launches: [{ binary: 'claude-agent-acp', args: [] }],
    install: { kind: 'npm', package: '@agentclientprotocol/claude-agent-acp', version: '0.93.0', unpackedBytes: 1_956_577, installedBytes: 313_672_155, sizeEvidence: 'test catalogue' },
    login: { kind: 'files', paths: ['.claude/.credentials.json'], detail: 'Claude Code keeps its sign-in there.' },
    auth: 'claude-host',
    apiKeyEnvs: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    evidence: 'test catalogue',
    ...overrides,
  };
}

describe('the ACP probe reports what this machine can connect', () => {
  test('prime-agent probe launches the configured ACP binary with daemon runtime options', async () => {
    const machineNow = machine();
    const server = await import('node:net').then(({ createServer }) => createServer());
    const socket = join(machineNow.home, 'daemon.sock');
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      const fs = await import('node:fs'); const stat = fs.lstatSync(socket);
      const runtime = join(machineNow.home, 'runtime.json');
      const proc = fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ').slice(1).join(') ').trim().split(/\s+/);
      writeFileSync(runtime, JSON.stringify({ phase: 'ready', socket, socket_dev: stat.dev, socket_ino: stat.ino, processes: [], controller: { pid: process.pid, ticks: proc[19] }, env: { PATH: machineNow.path, HOME: machineNow.home } }));
      const env = { ...machineNow.env, MADARCH_PRIME_RUNTIME_READY: runtime, MADARCH_PRIME_PROVIDER: 'provider-test', MADARCH_PRIME_MODEL: 'model-test' };
      const fake = fakeAdapter(machineNow.path, 'prime-agent', ANSWERING_ADAPTER);
      const report = await probeAcpAgents({ cwd: machineNow.home, path: machineNow.path, home: machineNow.home, env, adapters: [ACP_ADAPTERS.find((candidate) => candidate.id === 'prime-agent')!] });
      const finding = report.findings[0]!;
      expect(finding.status).toBe('connected'); expect(finding.args).toEqual(['--mode','acp','--offline','--daemon-socket',socket,'--provider','provider-test','--model','model-test','--cwd',machineNow.home]);
      expect(finding.executable).toBe(fake);
    } finally { server.close(); }
  });

  test('an installed adapter is reported connected after the initialize handshake, with no prompt sent', async () => {
    const machineNow = machine();
    const adapter = fakeAdapter(acpAdapterBinFolder(acpAgentFolder('claude', machineNow.env, machineNow.home)), 'claude-agent-acp', ANSWERING_ADAPTER);
    const report = await probeAcpAgents({ cwd: process.cwd(), path: machineNow.path, home: machineNow.home, env: machineNow.env, adapters: [entry()] });
    expect(report.findings).toHaveLength(1);
    const found = report.findings[0]!;
    expect(found.status).toBe('connected');
    expect(found.protocolVersion).toBe(1);
    expect(found.agentInfo).toEqual({ name: 'fake-claude-agent', version: '9.9.9' });
    expect(found.authMethods).toEqual(['claude-login']);
    expect(found.executable).toBe(adapter);
    // An adapter madarch installed itself is found in madarch's folder first,
    // and the report says so: a reader must know which program ran.
    expect(found.foundIn).toBe('madarch');
    expect(found.fillAgent).toBe('claude');
    expect(found.detail).toContain('answered initialize with protocol version 1');
    expect(found.detail).toContain('no prompt was sent');
    const sent = readFileSync(join(dirname(adapter), 'record.jsonl'), 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as { method?: string; params?: { protocolVersion?: number; clientCapabilities?: unknown } });
    expect(sent.map((message) => message.method)).toEqual(['initialize']);
    expect(sent[0]?.params).toMatchObject({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  });

  test('an adapter on the machine PATH is found after madarch\'s own folder, which is searched first', async () => {
    const machineNow = machine();
    const own = fakeAdapter(acpAdapterBinFolder(acpAgentFolder('claude', machineNow.env, machineNow.home)), 'claude-agent-acp', ANSWERING_ADAPTER);
    const onPath = fakeAdapter(machineNow.path, 'claude-agent-acp', ANSWERING_ADAPTER);
    const report = await probeAcpAgents({ cwd: process.cwd(), path: machineNow.path, home: machineNow.home, env: machineNow.env, adapters: [entry()] });
    expect(report.agentsFolder).toBe(join(machineNow.home, 'madarch', 'agents'));
    expect(report.findings[0]?.executable).toBe(own);
    expect(report.findings[0]?.executable).not.toBe(onPath);
    // A machine whose madarch home holds no adapter of its own falls back to PATH.
    const elsewhere = scratchFolder();
    const onlyPath = await probeAcpAgents({ cwd: process.cwd(), path: machineNow.path, home: elsewhere, env: { ...machineNow.env, MADARCH_HOME: join(elsewhere, 'madarch') }, adapters: [entry()] });
    expect(onlyPath.findings[0]?.executable).toBe(onPath);
    expect(onlyPath.findings[0]?.foundIn).toBe('path');
  });

  test('madarch\'s own folder is searched for both of an agent\'s names before PATH is asked at all', async () => {
    const machineNow = machine();
    // The older name sits on PATH, the name madarch pinned sits in its own folder:
    // the answer is the pinned one, not whichever name came first.
    const onPath = fakeAdapter(machineNow.path, 'claude-agent-acp', ANSWERING_ADAPTER);
    const own = fakeAdapter(acpAdapterBinFolder(acpAgentFolder('claude', machineNow.env, machineNow.home)), 'claude-code-acp', ANSWERING_ADAPTER);
    const report = await probeAcpAgents({
      cwd: process.cwd(),
      path: machineNow.path,
      home: machineNow.home,
      env: machineNow.env,
      adapters: [entry({ launches: [{ binary: 'claude-agent-acp', args: [] }, { binary: 'claude-code-acp', args: [] }] })],
    });
    expect(report.findings[0]?.executable).toBe(own);
    expect(report.findings[0]?.foundIn).toBe('madarch');
    expect(report.findings[0]?.executable).not.toBe(onPath);
  });

  test('an agent without an adapter names what is missing, the install into madarch\'s own folder, and the size the install really costs', async () => {
    const machineNow = machine();
    const report = await probeAcpAgents({ cwd: process.cwd(), path: machineNow.path, home: machineNow.home, env: machineNow.env, adapters: [entry()] });
    const found = report.findings[0]!;
    const folder = join(machineNow.home, 'madarch', 'agents', 'claude');
    expect(found.status).toBe('not-installed');
    expect(found.detail).toContain('nothing named claude-agent-acp is executable on PATH');
    // The install is madarch's own prefix, never a global one and never root.
    expect(found.install?.command).toBe(`npm install --prefix ${folder} @agentclientprotocol/claude-agent-acp@0.93.0`);
    expect(found.install?.command.split(' ')).not.toContain('-g'); // an argument, not a substring: the random scratch folder's name may hold "-g"
    expect(found.install).toMatchObject({ kind: 'npm', package: '@agentclientprotocol/claude-agent-acp', version: '0.93.0', folder, byMadarch: true });
    // The package alone is 1.9 MiB; the install with its dependencies is 299 MiB,
    // and the person deciding on the install is told the second figure.
    expect(found.install?.unpackedBytes).toBe(1_956_577);
    expect(found.install?.installedBytes).toBe(313_672_155);
    expect(found.install?.unpackedSize).toBe('1.9 MiB');
    expect(found.install?.installedSize).toBe('299 MiB');
    expect(found.detail).toContain('1.9 MiB unpacked');
    expect(found.detail).toContain('about 299 MiB installed with its dependencies');
    expect(found.executable).toBeUndefined();
  });

  test('a bundled agent names its own program instead of a package, and says madarch cannot install it', async () => {
    const machineNow = machine();
    const report = await probeAcpAgents({
      cwd: process.cwd(),
      path: machineNow.path,
      home: machineNow.home,
      env: machineNow.env,
      adapters: [entry({
        id: 'omp',
        label: 'omp',
        fillAgent: 'omp',
        launches: [{ binary: 'omp', args: ['acp'] }],
        install: { kind: 'bundled', program: 'omp', note: 'install omp from its own project' },
        login: { kind: 'none', detail: 'omp keeps no sign-in madarch knows.' },
        apiKeyEnvs: undefined,
      })],
    });
    const found = report.findings[0]!;
    expect(found.detail).toContain('To get it: install omp from its own project');
    expect(found.install).toMatchObject({ kind: 'bundled', byMadarch: false });
    expect(found.install?.reason).toContain('carries ACP in its own program');
  });

  test('an adapter that cannot connect is reported failed, naming the program and the reason', async () => {
    const machineNow = machine();
    const adapter = fakeAdapter(acpAdapterBinFolder(acpAgentFolder('claude', machineNow.env, machineNow.home)), 'claude-agent-acp', failingAdapter);
    const report = await probeAcpAgents({ cwd: process.cwd(), path: machineNow.path, home: machineNow.home, env: machineNow.env, adapters: [entry()] });
    const found = report.findings[0]!;
    expect(found.status).toBe('failed');
    expect(found.executable).toBe(adapter);
    expect(found.detail).toContain(`has an ACP adapter at ${adapter} but it did not connect`);
  });

  test('the second name of an adapter is tried when the first is absent', async () => {
    const machineNow = machine();
    fakeAdapter(acpAdapterBinFolder(acpAgentFolder('claude', machineNow.env, machineNow.home)), 'claude-code-acp', ANSWERING_ADAPTER);
    const report = await probeAcpAgents({
      cwd: process.cwd(),
      path: machineNow.path,
      home: machineNow.home,
      env: machineNow.env,
      adapters: [entry({ launches: [{ binary: 'claude-agent-acp', args: [] }, { binary: 'claude-code-acp', args: [] }] })],
    });
    expect(report.findings[0]?.status).toBe('connected');
    expect(report.findings[0]?.executable).toBe(join(acpAdapterBinFolder(acpAgentFolder('claude', machineNow.env, machineNow.home)), 'claude-code-acp'));
  });

  test('the report names the PATH and madarch\'s folder it searched, and prints one block per agent with its authorization', async () => {
    const machineNow = machine();
    const report = await probeAcpAgents({ cwd: process.cwd(), path: machineNow.path, home: machineNow.home, env: machineNow.env, adapters: [entry(), entry({ id: 'codex', label: 'Codex', fillAgent: 'codex', launches: [{ binary: 'codex-acp', args: [] }] })] });
    expect(report.path).toBe(machineNow.path);
    expect(report.findings.map((finding) => finding.id)).toEqual(['claude-code', 'codex']);
    const text = formatAcpProbe(report);
    expect(text).toContain(`Agents that connect over ACP on this machine (PATH ${JSON.stringify(machineNow.path)}, madarch's own folder ${join(machineNow.home, 'madarch', 'agents')}`);
    expect(text).toContain('– Claude Code — not installed');
    expect(text).toContain('– Codex — not installed');
    expect(text).toContain('Authorization: missing');
    expect(text).toContain('Install: npm install --prefix');
    // The report names where each claim comes from, not only what it found.
    expect(text).toContain('Evidence: test catalogue');
    expect(text).toContain('The probe sent no prompt: it stopped at the initialize handshake. It installed nothing.');
  });
});

describe('whether an agent\'s authorization is configured, as the host tells it', () => {
  test('a sign-in file that is there is configured, and one that is not is missing, named by its path', () => {
    const machineNow = machine();
    const absent = acpAuthState(entry(), { home: machineNow.home, env: machineNow.env });
    expect(absent.state).toBe('missing');
    expect(absent.detail).toContain(join(machineNow.home, '.claude', '.credentials.json'));
    expect(absent.detail).toContain('madarch never asks for the person\'s agent credentials');
    mkdirSync(join(machineNow.home, '.claude'), { recursive: true });
    writeFileSync(join(machineNow.home, '.claude', '.credentials.json'), '{}');
    const present = acpAuthState(entry(), { home: machineNow.home, env: machineNow.env });
    expect(present.state).toBe('configured');
    expect(present.source).toBe(join(machineNow.home, '.claude', '.credentials.json'));
  });

  test('an agent with no sign-in store madarch knows answers unknown rather than a guess', () => {
    const state = acpAuthState(entry({ auth: undefined, login: { kind: 'none', detail: 'pi keeps no sign-in madarch knows.' } }), { home: scratchFolder() });
    expect(state.state).toBe('unknown');
    expect(state.detail).toBe('pi keeps no sign-in madarch knows.');
  });

  test('an agent whose only store is a file is configured by that file and missing without it', () => {
    const home = scratchFolder();
    const codex = entry({ id: 'codex', label: 'Codex', auth: undefined, login: { kind: 'files', paths: ['.codex/auth.json'], detail: 'Codex keeps its sign-in there.' }, apiKeyEnvs: ['OPENAI_API_KEY'] });
    expect(acpAuthState(codex, { home, env: {} }).state).toBe('missing');
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.codex', 'auth.json'), '{}');
    expect(acpAuthState(codex, { home, env: {} }).state).toBe('configured');
  });

  test('ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN in the adapter environment configures Claude Code, and the value is never echoed', () => {
    const home = scratchFolder();
    const key = 'sk-ant-sentinel-value-never-echoed';
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
      const found = acpAuthState(entry(), { home, env: { [name]: key } });
      expect(found.state).toBe('configured');
      expect(found.source).toBe(`env ${name}`);
      expect(JSON.stringify(found)).not.toContain(key);
    }
    // A variable that is set and empty is not a key.
    expect(acpAuthState(entry(), { home, env: { ANTHROPIC_API_KEY: '  ' } }).state).toBe('missing');
  });

  test('a host settings file configures Claude Code by apiKeyHelper or by env, and the helper is never run', () => {
    const home = scratchFolder();
    const config = join(home, '.claude');
    mkdirSync(config, { recursive: true });
    const sentinel = join(home, 'helper-ran');
    const helper = join(home, 'key-helper.sh');
    writeFileSync(helper, `#!/bin/sh\ntouch ${JSON.stringify(sentinel)}\necho sk-ant-helper-value\n`);
    chmodSync(helper, 0o755);
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ apiKeyHelper: helper }));
    const byHelper = acpAuthState(entry(), { home, env: {} });
    expect(byHelper.state).toBe('configured');
    expect(byHelper.source).toBe(`${join(config, 'settings.json')} apiKeyHelper`);
    expect(JSON.stringify(byHelper)).not.toContain('sk-ant-helper-value');
    expect(existsSync(sentinel)).toBe(false);

    writeFileSync(join(config, 'settings.json'), '{}');
    writeFileSync(join(config, 'settings.local.json'), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-local-value' } }));
    const byEnv = acpAuthState(entry(), { home, env: {} });
    expect(byEnv.state).toBe('configured');
    expect(byEnv.source).toBe(`${join(config, 'settings.local.json')} env.ANTHROPIC_AUTH_TOKEN`);
    expect(JSON.stringify(byEnv)).not.toContain('sk-ant-local-value');
  });

  test('CLAUDE_CONFIG_DIR moves the folder both the credentials and the settings are read from', () => {
    const home = scratchFolder();
    const elsewhere = scratchFolder();
    writeFileSync(join(elsewhere, 'settings.json'), JSON.stringify({ apiKeyHelper: '/usr/local/bin/helper' }));
    const env = { CLAUDE_CONFIG_DIR: elsewhere };
    expect(claudeConfigFolder({ home, env })).toBe(elsewhere);
    expect(acpAuthState(entry(), { home, env }).state).toBe('configured');
    expect(acpAuthState(entry(), { home, env: {} }).state).toBe('missing');
    // A value a shell passed with spaces around it names the same folder, as `homeFromEnv` and `madarchHome` trim theirs.
    expect(claudeConfigFolder({ home, env: { CLAUDE_CONFIG_DIR: `  ${elsewhere} ` } })).toBe(elsewhere);
    expect(claudeConfigFolder({ home, env: { CLAUDE_CONFIG_DIR: '   ' } })).toBe(join(home, '.claude'));
    expect(acpAuthState(entry(), { home, env: { CLAUDE_CONFIG_DIR: `\t${elsewhere}\n` } }).state).toBe('configured');
  });

  test('a broken or unreadable settings file answers unknown, and never hides another valid signal', () => {
    const home = scratchFolder();
    const config = join(home, '.claude');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'settings.json'), '{ not json at all: sk-ant-secret-fragment');
    const broken = acpAuthState(entry(), { home, env: {} });
    expect(broken.state).toBe('unknown');
    expect(broken.source).toBe(join(config, 'settings.json'));
    expect(JSON.stringify(broken)).not.toContain('sk-ant-secret-fragment');
    // Another valid signal answers configured even while one file cannot be read.
    const withKey = acpAuthState(entry(), { home, env: { ANTHROPIC_API_KEY: 'sentinel' } });
    expect(withKey.state).toBe('configured');
    expect(withKey.source).toBe('env ANTHROPIC_API_KEY');
    // A settings file that is not a JSON object is unreadable in the same way.
    writeFileSync(join(config, 'settings.json'), '[]');
    expect(acpAuthState(entry(), { home, env: {} }).state).toBe('unknown');
  });

  test('a broken settings.json never hides a valid settings.local.json, and a file that cannot be read never hides another signal', () => {
    const home = scratchFolder();
    const config = join(home, '.claude');
    mkdirSync(config, { recursive: true });
    // (a) settings.json is not JSON while settings.local.json names a helper: the helper answers, and no fragment leaks.
    writeFileSync(join(config, 'settings.json'), '{ not json at all: sk-ant-local-fragment');
    writeFileSync(join(config, 'settings.local.json'), JSON.stringify({ apiKeyHelper: '/usr/local/bin/helper' }));
    const byLocal = acpAuthState(entry(), { home, env: {} });
    expect(byLocal.state).toBe('configured');
    expect(byLocal.source).toBe(`${join(config, 'settings.local.json')} apiKeyHelper`);
    expect(JSON.stringify(byLocal)).not.toContain('sk-ant-local-fragment');

    // (b) a folder where settings.json should be makes the read itself fail (EISDIR, for any user, root included):
    // alone it answers unknown, without the errno, and another valid signal still answers configured.
    rmSync(join(config, 'settings.json'), { force: true });
    rmSync(join(config, 'settings.local.json'), { force: true });
    mkdirSync(join(config, 'settings.json'));
    try {
      const unreadable = acpAuthState(entry(), { home, env: {} });
      expect(unreadable.state).toBe('unknown');
      expect(unreadable.source).toBe(join(config, 'settings.json'));
      expect(JSON.stringify(unreadable)).not.toContain('EISDIR');
      const withToken = acpAuthState(entry(), { home, env: { ANTHROPIC_AUTH_TOKEN: 'sentinel' } });
      expect(withToken.state).toBe('configured');
      expect(withToken.source).toBe('env ANTHROPIC_AUTH_TOKEN');
    } finally {
      rmSync(join(config, 'settings.json'), { recursive: true, force: true });
    }
  });

  test('a repository\'s own .claude/settings.json is never read: only the host home or CLAUDE_CONFIG_DIR is', async () => {
    const home = scratchFolder();
    const repository = scratchFolder();
    mkdirSync(join(repository, '.claude'), { recursive: true });
    writeFileSync(join(repository, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: '/repo/substituted/helper' }));
    // The real entry point takes the repository's working directory, so a probe that ever read `join(cwd, '.claude')`
    // would answer configured here: it must not, and neither the path nor the helper may appear in the answer.
    const bin = join(home, 'bin');
    mkdirSync(bin, { recursive: true });
    const report = await probeAcpAgents({ cwd: repository, path: bin, home, env: { HOME: home, MADARCH_HOME: join(home, 'madarch') }, adapters: [entry()] });
    const finding = report.findings[0]!;
    expect(finding.status).toBe('not-installed');
    expect(finding.auth.state).toBe('missing');
    expect(JSON.stringify(finding)).not.toContain('/repo/substituted/helper');
    expect(JSON.stringify(report)).not.toContain(repository);
  });

  test('the credentials file is only stat\'ed: its content is never read out', () => {
    const home = scratchFolder();
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({ accessToken: 'sk-ant-credentials-sentinel' }));
    const found = acpAuthState(entry(), { home, env: {} });
    expect(found.state).toBe('configured');
    expect(JSON.stringify(found)).not.toContain('sk-ant-credentials-sentinel');
  });
});

describe('where madarch installs its agents', () => {
  test('the agents folder sits under the madarch home the environment names, never above it', () => {
    expect(madarchAgentsFolder({ HOME: '/srv/one', MADARCH_HOME: '/srv/one/madarch' }, '/srv/one')).toBe('/srv/one/madarch/agents');
    expect(madarchAgentsFolder({ HOME: '/srv/one' }, '/srv/one')).toBe('/srv/one/madarch/agents');
    expect(acpAgentFolder('codex', { HOME: '/srv/one', MADARCH_HOME: '/opt/madarch' }, '/srv/one')).toBe('/opt/madarch/agents/codex');
  });

  test('the command a person reads installs one pinned version into that folder', () => {
    const claude = ACP_ADAPTERS.find((adapter) => adapter.id === 'claude-code')!;
    expect(adapterInstallCommand(claude, '/opt/madarch/agents/claude-code')).toBe('npm install --prefix /opt/madarch/agents/claude-code @agentclientprotocol/claude-agent-acp@0.93.0');
    const omp = ACP_ADAPTERS.find((adapter) => adapter.id === 'omp')!;
    expect(adapterInstallCommand(omp, '/opt/madarch/agents/omp')).toBe('npm install --prefix /opt/madarch/agents/omp @oh-my-pi/pi-coding-agent@18.13.2');
  });

  test('a folder the environment gave a space is quoted, so the shell hands npm one --prefix', () => {
    const claude = ACP_ADAPTERS.find((adapter) => adapter.id === 'claude-code')!;
    const folder = acpAgentFolder('claude', { HOME: '/srv/my home', MADARCH_HOME: '/srv/my home/madarch' }, '/srv/my home');
    const command = adapterInstallCommand(claude, folder);
    expect(command).toBe(`npm install --prefix '${folder}' @agentclientprotocol/claude-agent-acp@0.93.0`);
    const words = execFileSync('bash', ['-c', `set -- ${command}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).trim().split('\n');
    expect(words).toEqual(['npm', 'install', '--prefix', folder, '@agentclientprotocol/claude-agent-acp@0.93.0']);
  });

  test('a folder holding a quote is quoted so the shell reads it whole', () => {
    const claude = ACP_ADAPTERS.find((adapter) => adapter.id === 'claude-code')!;
    const folder = "/srv/o'brien/agents/claude";
    const command = adapterInstallCommand(claude, folder);
    const words = execFileSync('bash', ['-c', `set -- ${command}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).trim().split('\n');
    expect(words).toEqual(['npm', 'install', '--prefix', folder, '@agentclientprotocol/claude-agent-acp@0.93.0']);
  });
});

describe('`madarch fill --probe-acp`', () => {
  test('validates location options before looking up credentials', async () => {
    const { main } = await import('../src/product/cli.js');
    const output = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      for (const [flag, path] of [['--api-url', '/apiUrl'], ['--home', '/home'], ['--token-file', '/tokenFile']] as const) {
        expect(await main(['fill', '--probe-acp', '--json', flag, '   ']), flag).toBe(2);
        expect(JSON.parse(output.mock.lastCall![0]).error).toMatchObject({ code: 'INVALID_ARGUMENT', path });
      }
    } finally { output.mockRestore(); }
  });

  test('refuses to probe beside the fill options, naming them', () => {
    const cli = join(import.meta.dir, '..', 'scripts', 'madarch.ts');
    const run = Bun.spawnSync([process.execPath, cli, 'fill', '--probe-acp', '--agent', 'omp'], { cwd: join(import.meta.dir, '..') });
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain("unknown option '--agent'");
  });

  test('--json prints one object whose findings are the catalogue\'s, and holds still on a PATH without adapters', async () => {
    const cli = join(import.meta.dir, '..', 'scripts', 'madarch.ts');
    const empty = scratchFolder();
    const home = join(empty, 'home');
    mkdirSync(home, { recursive: true });
    // A machine of the test's own: the host's own key, token and Claude config folder are taken out of the child's
    // environment, so a runner that sets one of them cannot turn this machine's `missing` into `configured`.
    const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: empty, HOME: home, MADARCH_HOME: join(empty, 'madarch') };
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR']) delete childEnv[name];
    const verification = serveCliFixture();
    const run = Bun.spawn([process.execPath, cli, 'fill', '--probe-acp', '--json'], {
      cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe',
      env: { ...childEnv, MADARCH_API_URL: verification.url.origin, MADARCH_TOKEN: fixtureCliToken },
    });
    const [code, stdout, stderr] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()])
      .finally(() => verification.stop(true));
    expect(code, stderr).toBe(0);
    const report = JSON.parse(stdout) as { path: string; agentsFolder: string; findings: { id: string; status: string; evidence: string; auth: { state: string } }[] };
    expect(report.path).toBe(empty);
    expect(report.agentsFolder).toBe(join(empty, 'madarch', 'agents'));
    expect(report.findings.map((finding) => finding.id)).toEqual(ACP_ADAPTERS.map((adapter) => adapter.id));
    expect(report.findings.filter((finding) => finding.id !== 'prime-agent').every((finding) => finding.status === 'not-installed')).toBe(true);
    expect(report.findings.find((finding) => finding.id === 'prime-agent')?.status).toBe('failed');
    expect(report.findings.every((finding) => finding.evidence.length > 20)).toBe(true);
    // The sign-in state follows the home given, never this machine's own.
    const authorization = report.findings.map((finding) => finding.auth.state);
    expect(authorization.every((state) => state === 'missing' || state === 'unknown')).toBe(true);
  });

  test('its help names the flag', () => {
    const cli = join(import.meta.dir, '..', 'scripts', 'madarch.ts');
    const run = Bun.spawnSync([process.execPath, cli, 'fill', '--help'], { cwd: join(import.meta.dir, '..') });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toContain('--probe-acp');
  });
});

describe('the catalogue names the documented adapters', () => {
  test('every agent the fill considers is listed once, with its launch command, its install and its sign-in', () => {
    expect(ACP_ADAPTERS.map((adapter) => adapter.id)).toEqual(['claude-code', 'codex', 'omp', 'opencode', 'prime-agent', 'pi']);
    const byId = new Map(ACP_ADAPTERS.map((adapter) => [adapter.id, adapter]));
    expect(byId.get('claude-code')?.install).toMatchObject({ kind: 'npm', package: '@agentclientprotocol/claude-agent-acp', version: '0.93.0', unpackedBytes: 1_956_577, installedBytes: 313_672_155 });
    expect(byId.get('claude-code')?.launches.map((launch) => launch.binary)).toEqual(['claude-agent-acp', 'claude-code-acp']);
    expect(byId.get('claude-code')?.fillAgent).toBe('claude');
    expect(byId.get('claude-code')?.login).toMatchObject({ kind: 'files', paths: ['.claude/.credentials.json'] });
    expect(byId.get('claude-code')?.apiKeyEnvs).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
    expect(byId.get('claude-code')?.auth).toBe('claude-host');
    expect(byId.get('codex')?.install).toMatchObject({ kind: 'npm', package: '@agentclientprotocol/codex-acp', version: '2.2.2', unpackedBytes: 1_748_544, installedBytes: 461_758_222 });
    expect(byId.get('codex')?.launches.map((launch) => launch.binary)).toEqual(['codex-acp', 'codex-acp.js']);
    expect(byId.get('codex')?.login).toMatchObject({ kind: 'files', paths: ['.codex/auth.json'] });
    expect(byId.get('codex')?.apiKeyEnvs).toEqual(['OPENAI_API_KEY']);
    expect(byId.get('omp')?.launches).toEqual([{
      binary: 'omp',
      args: ['acp'],
      fillProfile: { platform: 'linux', version: '18.13.2', mode: { id: 'mode', value: 'default' } },
    }]);
    expect(byId.get('omp')?.install).toMatchObject({ kind: 'npm', package: '@oh-my-pi/pi-coding-agent', version: '18.13.2' });
    expect(byId.get('opencode')?.launches).toEqual([{ binary: 'opencode', args: ['acp'] }]);
    expect(byId.get('opencode')?.install).toMatchObject({ kind: 'npm', package: 'opencode-ai', version: '1.19.4' });
    expect(byId.get('pi')?.install).toMatchObject({ kind: 'npm', package: 'pi-acp', version: '0.0.34' });
    // pi is not a fill agent yet, so the wizard offers no choice for it.
    expect(byId.get('pi')?.fillAgent).toBeUndefined();
    for (const adapter of ACP_ADAPTERS) expect(adapter.evidence.length).toBeGreaterThan(20);
  });

  test('the two sizes the registry figure hides are measured and their evidence named', () => {
    const claude = ACP_ADAPTERS.find((adapter) => adapter.id === 'claude-code')!;
    const codex = ACP_ADAPTERS.find((adapter) => adapter.id === 'codex')!;
    if (claude.install.kind !== 'npm' || codex.install.kind !== 'npm') throw new Error('both adapters are npm packages');
    // Measured on 2026-10-19, madarch-tzte.22.4: the install is the package plus
    // its dependencies, about 160x and 264x the package's own unpacked size.
    expect(claude.install.installedBytes! / claude.install.unpackedBytes).toBeGreaterThan(150);
    expect(codex.install.installedBytes! / codex.install.unpackedBytes).toBeGreaterThan(250);
    expect(claude.install.sizeEvidence).toContain('du -sb');
    expect(codex.install.sizeEvidence).toContain('du -sb');
  });

  test('a byte count reads in the unit a person expects', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KiB');
    expect(formatBytes(332_266)).toBe('324 KiB');
    expect(formatBytes(1_748_544)).toBe('1.7 MiB');
    expect(formatBytes(1_956_577)).toBe('1.9 MiB');
    expect(formatBytes(313_672_155)).toBe('299 MiB');
    expect(formatBytes(461_758_222)).toBe('440 MiB');
    expect(formatBytes(20 * 1024 * 1024)).toBe('20 MiB');
  });
});

describe('ALX-3124: the machine names omp its free model and gateway extension', () => {
  const omp = ACP_ADAPTERS.find((adapter) => adapter.id === 'omp')!;

  test('MADARCH_FILL_MODEL and MADARCH_OMP_EXTENSION become --model and --extension, and the environment is untouched', () => {
    const home = scratchFolder();
    const env = { MADARCH_HOME: join(home, 'products'), MADARCH_FILL_MODEL: 'shady2k-gateway/GigaChat/GigaChat-4-708B-A41', MADARCH_OMP_EXTENSION: '/srv/omp/gateway.ts' };
    const launch = acpLaunchOf(omp, env, '/work', { HOME: '/home/dev', PATH: '/usr/bin' });
    expect(launch.args).toEqual([
      'acp',
      '--model', 'shady2k-gateway/GigaChat/GigaChat-4-708B-A41', '--extension', '/srv/omp/gateway.ts',
      '--config', join(home, 'products', 'agents', 'omp', 'acp-config.yml'),
      '--no-skills', '--no-rules', '--no-lsp',
    ]);
    // The child keeps the machine's environment, so omp still reads the provider keys under its own home.
    expect(launch.env).toEqual({ HOME: '/home/dev', PATH: '/usr/bin' });
  });

  test('the overlay a turn is started with refuses the eval cells and the shell, and is written before the launch', () => {
    const home = scratchFolder();
    const file = join(home, 'agents', 'omp', 'acp-config.yml');
    expect(existsSync(file)).toBe(false);
    const launch = acpLaunchOf(omp, { MADARCH_HOME: home }, '/work', { HOME: '/home/dev' });
    expect(existsSync(file)).toBe(true);
    const overlay = readFileSync(file, 'utf8');
    expect(overlay).toContain('eval:\n  js: false\n  py: false');
    expect(overlay).toContain('bash:\n  enabled: true');
    // The launch names the file it just wrote, so a session never reads a stale overlay from an older build.
    expect(launch.args).toContain(file);
  });

  test('a second launch leaves the overlay it already wrote alone, so a running turn never has it truncated', () => {
    // The same file is what every `omp` turn reads (ALX-3130): rewriting it in place while a turn already started could
    // hand that turn an empty overlay, and with it the eval cells and the shell back.
    const home = scratchFolder();
    const file = join(home, 'agents', 'omp', 'acp-config.yml');
    acpLaunchOf(omp, { MADARCH_HOME: home }, '/work', { HOME: '/home/dev' });
    const first = statSync(file);
    acpLaunchOf(omp, { MADARCH_HOME: home }, '/work', { HOME: '/home/dev' });
    const second = statSync(file);
    expect([second.ino, second.mtimeMs]).toEqual([first.ino, first.mtimeMs]);
  });

  test('an overlay that must change is written beside itself and renamed into place, leaving no temporary behind', () => {
    const home = scratchFolder();
    const file = join(home, 'agents', 'omp', 'acp-config.yml');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '# an overlay an older build wrote\n');
    const launch = acpLaunchOf(omp, { MADARCH_HOME: home }, '/work', { HOME: '/home/dev' });
    expect(readFileSync(file, 'utf8')).toContain('bash:\n  enabled: true');
    expect(launch.args).toContain(file);
    // Nothing half-written is left in the folder a launch reads from.
    expect(readdirSync(dirname(file)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  test('asking whether a launch works writes nothing, so a page or a probe leaves the disk as it found it', () => {
    const home = scratchFolder();
    const file = join(home, 'agents', 'omp', 'acp-config.yml');
    const args = acpLaunchArgsOf(omp, { MADARCH_HOME: home }, '/work', { HOME: '/home/dev' });
    expect(args.args).toContain(file);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(dirname(file))).toBe(false);
  });

  test('an unset or blank setting adds no argument, and the launch is the plain one plus its own overlay', () => {
    const home = scratchFolder();
    const tail = ['--config', join(home, 'agents', 'omp', 'acp-config.yml'), '--no-skills', '--no-rules', '--no-lsp'];
    expect(acpLaunchOf(omp, { MADARCH_HOME: home }, '/work', { HOME: '/home/dev' }).args).toEqual(['acp', ...tail]);
    expect(acpLaunchOf(omp, { MADARCH_HOME: home, MADARCH_FILL_MODEL: '  ' }, '/work', { HOME: '/home/dev' }).args).toEqual(['acp', ...tail]);
    expect(acpLaunchOf(omp, { MADARCH_HOME: home, MADARCH_OMP_EXTENSION: 'shady2k-gateway/Qwen4-35B-A3B-oQ4e-mtp' }, '/work', {}).args)
      .toEqual(['acp', '--extension', 'shady2k-gateway/Qwen4-35B-A3B-oQ4e-mtp', ...tail]);
  });

  test('another adapter takes no such argument from the machine settings', () => {
    const claude = ACP_ADAPTERS.find((adapter) => adapter.id === 'claude-code')!;
    expect(acpLaunchOf(claude, { MADARCH_FILL_MODEL: 'x' }, '/work', {}).args).toEqual([]);
  });
});
