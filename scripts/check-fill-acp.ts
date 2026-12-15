/** Linux CI smoke test of the real fill launch, without real credentials, network, or a prompt. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACP_ADAPTERS } from '../src/fill/acp-probe.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { choicesOf } from '../src/fill/acp-choices.js';

if (process.platform !== 'linux') throw new Error(`${import.meta.path}: ACP fill preflight requires Linux and bubblewrap`);
const adapter = ACP_ADAPTERS.find(entry => entry.id === 'codex');
if (adapter?.install.kind !== 'npm') throw new Error(`${import.meta.path}: Codex ACP must have a pinned npm installation`);
const pinned = adapter.install;
const sandboxChild = process.argv[2] === 'confined';
if (sandboxChild) {
  const cwd = process.cwd();
  const command = process.argv[3];
  if (command === undefined) throw new Error(`${import.meta.path}: the pinned adapter executable was not supplied`);
  // session/new requires authentication to be configured. The token is synthetic and the network is isolated.
  const session = await connectAcpAgent({
    id: adapter.id, command, fillAccess: { environment: [], homePaths: ['.codex/auth.json'] },
  }, {
    cwd, fillSandbox: true, exactEnv: true,
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
    timeoutMs: 15_000, sessionTimeoutMs: 30_000,
  });
  try {
    await session.initialize();
    const choices = choicesOf(await session.newSession({ cwd }));
    if (choices.model === null || choices.model.values.length === 0) {
      throw new Error(`${import.meta.path}: the confined Codex adapter returned no model settings`);
    }
    console.info(`Confined ${pinned.package}@${pinned.version} reported ${choices.model.values.length} models and ${choices.reasoning?.values.length ?? 0} reasoning levels`);
  } finally {
    await session.close();
  }
} else {
  const bwrap = Bun.which('bwrap');
  if (bwrap === null) throw new Error(`${import.meta.path}: bwrap was not found on PATH`);
  const scratch = await mkdtemp(join(tmpdir(), 'madarch-acp-preflight-'));
  try {
    const workspace = join(scratch, 'workspace');
    const home = join(scratch, 'home');
    const installation = process.argv[2] ?? join(scratch, 'adapter');
    await Promise.all([mkdir(workspace), mkdir(join(home, '.codex'), { recursive: true })]);
    await writeFile(join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'fixture-offline-key' }), { mode: 0o600 });
    if (process.argv[2] === undefined) {
      const installationRun = Bun.spawn(['npm', 'install', '--prefix', installation, '--no-audit', '--no-fund', `${pinned.package}@${pinned.version}`], {
        stdout: 'inherit', stderr: 'inherit',
      });
      if (await installationRun.exited !== 0) throw new Error(`${import.meta.path}: pinned Codex ACP installation failed`);
    }
    const pkg = await Bun.file(join(installation, 'node_modules', pinned.package, 'package.json')).json();
    if (pkg.version !== pinned.version) throw new Error(`${import.meta.path}: expected Codex ACP ${pinned.version}, found ${pkg.version}`);
    const binary = join(installation, 'node_modules', '.bin', 'codex-acp');
    // The outer namespace has no network. The child still has to launch via the production fill profile.
    const check = Bun.spawn([bwrap, '--unshare-net', '--unshare-pid', '--die-with-parent', '--ro-bind', '/', '/',
      '--dev', '/dev', '--proc', '/proc', '--bind', scratch, scratch, '--chdir', workspace,
      '--', process.execPath, import.meta.path, 'confined', binary], {
      env: { HOME: home, PATH: process.env.PATH, TMPDIR: scratch },
      stdout: 'inherit', stderr: 'inherit',
    });
    if (await check.exited !== 0) throw new Error(`${import.meta.path}: ACP negotiation through the Linux fill profile failed`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
