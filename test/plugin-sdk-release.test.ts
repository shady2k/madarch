import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { readRunUnits } from '../src/graph/fill-state.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { stopDatabasesUnder } from '../src/adapters/postgres-cluster.js';
import { readKindAssertions } from '../src/graph/records.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { createDraft } from '../src/product/draft.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { localSignInUrl } from '../scripts/local-sign-in.js';
import { browserSessionFromLink } from './browser-session.js';
import { gitEnv } from './git-env.js';
import { commitProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';

const parent = cgroupParent();
const sandboxProblem = checkCgroupDelegation(parent) ?? await sandboxSetupProblem({ cgroupParent: parent }) ?? undefined;
if (sandboxProblem !== undefined) {
  if (process.env.MADARCH_SANDBOX_REQUIRED === '1') throw new Error(sandboxProblem.message);
  console.log(`compiled plugin SDK acceptance skipped: ${sandboxProblem.message}`);
}

test.skipIf(sandboxProblem !== undefined)('the compiled CLI publishes an SDK glossary unit over isolated stdio and retains the facts', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-plugin-sdk-release-'));
  const home = join(work, 'home');
  const storeRoot = knowledgeRootOf(home);
  let binary: string | undefined;
  let env: NodeJS.ProcessEnv | undefined;
  let daemonStarted = false;
  try {
    const definition = 'A graph fact retained after the plugin finishes.';
    const repository = join(work, 'source');
    mkdirSync(repository);
    writeFileSync(join(repository, 'glossary.md'), `# Glossary\n\n- **Receipt** — ${definition}\n`);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, env: gitEnv(SAMPLE_IDENTITY) });
    git('init', '--quiet', '--initial-branch=main');
    git('add', 'glossary.md');
    git('commit', '--quiet', '-m', 'Document the receipt');

    const draft = createDraft({ home, name: 'glossary', template: 'extracted-glossary', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const folder = draft.folder;
    const workspace = join(folder, 'workspace.yaml');
    writeFileSync(workspace, manifestWithRepo(readFileSync(workspace, 'utf8'), { name: 'sample', linked: true }));
    symlinkSync(repository, join(folder, 'repos', 'sample'));
    // The acceptance uses deterministic producers only.
    const fileKind = join(folder, 'madarch/kinds/code/structure/code.file.yaml');
    const fileDefinition = parseDocument(readFileSync(fileKind, 'utf8'));
    const fields = fileDefinition.toJS().fields as { name: string }[];
    fileDefinition.set('fields', fields.filter(field => field.name !== 'state_machines'));
    writeFileSync(fileKind, fileDefinition.toString());
    commitProduct(folder, 'Connect the source of the glossary');

    binary = join(work, 'madarch');
    const build = Bun.spawnSync([process.execPath, 'build', '--compile', '--compile-autoload-package-json',
      join(import.meta.dir, '../scripts/madarch.ts'), join(import.meta.dir, '../src/graph/read-worker.ts'), '--outfile', binary]);
    expect(build.exitCode, build.stderr.toString()).toBe(0);

    // The SDK reads the pinned blob through the host and submits the term through facts.apply before the unit closes.
    const app = join(work, 'app');
    mkdirSync(join(app, 'dist'), { recursive: true });
    writeFileSync(join(app, 'dist', 'index.html'), '<!doctype html><title>Fixture</title>');
    env = { ...process.env, HOME: home, MADARCH_APP: app, MADARCH_PLUGIN_CGROUP: parent };
    delete env.MADARCH_PLUGIN_SANDBOX;
    delete env.MADARCH_STORE_OWNER_URL;
    delete env.MADARCH_STORE_OWNER_TOKEN;
    const contract = JSON.parse(readFileSync(join(folder, 'plugins/glossary/contract.json'), 'utf8'));
    expect(contract.rights.network).toBe('none');
    const started = Bun.spawnSync([binary, 'start', '--home', home, '--port', '0', '--no-open'], { env, stdout: 'pipe', stderr: 'pipe' });
    expect(started.exitCode, `${started.stdout.toString()}\n${started.stderr.toString()}`).toBe(0);
    daemonStarted = true;
    const address = /https?:\/\/\S+/u.exec(started.stdout.toString())?.[0];
    if (address === undefined) throw new Error(`Daemon printed no address: ${started.stdout}`);
    const read = await browserSessionFromLink(localSignInUrl(started.stdout.toString(), address));
    const deadline = Date.now() + 120_000;
    let published = false;
    while (Date.now() < deadline) {
      const response = await read('/products/glossary/api/status').catch(() => undefined);
      if (response?.ok && (await response.json() as { publication?: string }).publication === 'published') { published = true; break; }
      await Bun.sleep(250);
    }
    expect(published, 'The daemon did not publish the catalogue').toBe(true);
    const fill = Bun.spawn([binary, 'fill', 'start', '--product', folder, '--home', home, '--kind', 'doc.term', '--plugins-only', '--wait', '--json'], {
      env, stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(150_000),
    });
    const [status, stdout, stderr] = await Promise.all([fill.exited, new Response(fill.stdout).text(), new Response(fill.stderr).text()]);
    expect(status, `${stdout}\n${stderr}`).toBe(0);
    const runId = (JSON.parse(stdout) as { runId?: string }).runId;
    if (runId === undefined) throw new Error(`The compiled CLI printed no fill ID: ${stdout}`);

    const owner = Object.assign(await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, storeRoot)), btreeGist: true }),
      { graphContract: withAssertionContract(await readPinnedGraphContract(folder)) });
    try {
      const units = await readRunUnits(owner, runId);
      expect(units.filter(unit => unit.unitId.split('#')[0] === 'plugin-turns/glossary:doc.term')).toEqual([
        expect.objectContaining({ state: 'published', outcome: 'completed', end: 'complete', problems: 0 }),
      ]);
      const facts = await owner.transaction('snapshot', tx => readKindAssertions(tx, 'vertex', 'doc.term', ['definition'], {
        contract: owner.graphContract, currentValues: true,
      }));
      expect(facts).toMatchObject([{ key: { name: 'Receipt' }, values: { $exists: true, definition } }]);
    } finally { await owner.close(); }
  } finally {
    if (daemonStarted && binary !== undefined) Bun.spawnSync([binary, 'stop', '--home', home], { env, stdout: 'pipe', stderr: 'pipe' });
    try { await stopDatabasesUnder(storeRoot); }
    finally { rmSync(work, { recursive: true, force: true }); }
  }
}, 180_000);
