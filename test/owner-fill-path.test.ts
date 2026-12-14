/**
 * The owner's path on a fresh product (madarch-64o5.71, PR #303): `madarch init`, a small code repository linked, `madarch
 * start`, the catalogue and the fill press, and the graph the fill leaves. Every step goes over the server's HTTP and
 * GraphQL addresses; no product code is called directly.
 */
import { afterAll, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePatterns } from '../plugins/disk/glob.js';
import { localSignInUrl } from '../scripts/local-sign-in.js';
import { browserSessionFromLink } from './browser-session.js';
import { readKinds } from '../src/product/manifest/kinds.js';

const CLI = fileURLToPath(new URL('../scripts/madarch.ts', import.meta.url));
const IDENTITY = { GIT_AUTHOR_NAME: 'Owner', GIT_AUTHOR_EMAIL: 'owner@example.test', GIT_COMMITTER_NAME: 'Owner', GIT_COMMITTER_EMAIL: 'owner@example.test' };
const root = mkdtempSync(join(tmpdir(), 'madarch-owner-fill-'));
const home = join(root, 'products');
const app = join(root, 'app');
const code = join(root, 'code');
const failures: string[] = [];

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, ...IDENTITY, MADARCH_HOME: home, MADARCH_APP: app, ...overrides };
}

function run(args: string[], options: { cwd?: string; env?: Record<string, string> } = {}): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('bun', [CLI, ...args], { encoding: 'utf8', timeout: 180_000, cwd: options.cwd ?? root, env: env(options.env) });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function git(folder: string, args: string[]): string {
  return execFileSync('git', args, { cwd: folder, encoding: 'utf8', env: { ...process.env, ...IDENTITY } });
}

function freePort(): Promise<number> {
  return new Promise((resolvePort) => { const listener = createServer(); listener.listen(0, '127.0.0.1', () => { const address = listener.address(); const port = typeof address === 'object' && address ? address.port : 0; listener.close(() => resolvePort(port)); }); });
}

async function step(name: string, work: () => Promise<void>): Promise<void> {
  try { await work(); } catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
}

async function graphql(query: string, variables: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const answer = await read(`${address}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const body = (await answer.json()) as { data?: Record<string, any>; errors?: { message: string }[] };
  if (answer.status !== 200 || (body.errors?.length ?? 0) > 0) throw new Error(`the graph answered ${String(answer.status)}: ${(body.errors ?? []).map((one) => one.message).join('; ') || JSON.stringify(body)}`);
  return body.data ?? {};
}

let address = '';
let read: Awaited<ReturnType<typeof browserSessionFromLink>>;
let folder = '';
let runId = '';

afterAll(async () => {
  try { run(['stop']); } catch { /* no daemon */ }
  rmSync(root, { recursive: true, force: true });
});

test('the owner starts a fresh product, serves it, plans and runs the code fill, and reads the result', async () => {
  // The small code repository the product will read: two folders and three files.
  mkdirSync(join(code, 'src', 'lib'), { recursive: true });
  writeFileSync(join(code, 'README.md'), '# Code\n');
  writeFileSync(join(code, 'src', 'main.ts'), 'export const main = 1;\n');
  writeFileSync(join(code, 'src', 'lib', 'util.ts'), 'export const util = 2;\n');
  git(code, ['init', '--quiet', '--initial-branch=main']);
  git(code, ['add', '-A']);
  git(code, ['commit', '--quiet', '-m', 'The code']);
  mkdirSync(join(app, 'dist'), { recursive: true });
  writeFileSync(join(app, 'dist', 'index.html'), '<!doctype html><title>Built</title>');
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', private: true, scripts: { build: 'true' } }));
  mkdirSync(home, { recursive: true });

  await step('1 init makes a fresh product of the home whose code is the repository', async () => {
    // The one server serves the products of its home (ALX-3153: `serve --product` is gone). The product `init` makes is
    // a draft of that home, and the checkout is its declared repository: the same tree, file for file, read through the
    // link `repos/code`.
    const made = run(['init', code, '--template', 'everything', '--no-open', '--json', '--port', String(await freePort())]);
    if (made.status !== 0) throw new Error(`init exited ${String(made.status)}: ${made.stderr || made.stdout}`);
    const facts = JSON.parse(made.stdout.trim().split('\n').at(-1)!) as { folder?: string; url?: string; linked?: string };
    if (facts.folder === undefined) throw new Error(`init printed no folder: ${made.stdout}`);
    folder = facts.folder;
    if (facts.linked === undefined) throw new Error(`init did not keep the code repository as the product's source: ${made.stdout}`);
    const productsHomeOf = join(home, 'products');
    if (dirname(folder) !== productsHomeOf) throw new Error(`init made the product at ${folder}, outside the products home ${productsHomeOf}`);
    // The product reads the checkout itself: the same two files name the same bytes.
    const linked = join(folder, 'repos', 'code');
    for (const relative of ['README.md', join('src', 'main.ts'), join('src', 'lib', 'util.ts')]) {
      if (readFileSync(join(linked, relative), 'utf8') !== readFileSync(join(code, relative), 'utf8')) throw new Error(`the product's linked repository does not hold ${relative}`);
    }
  });
  if (folder === '') { expect(failures).toEqual([]); return; }

  await step('2 madarch start answers', async () => {
    // One home, named one way: `MADARCH_HOME` is the madarch home whose `products` folder holds the products, and
    // `--home` names the products home itself — passing both here read two different folders (ALX-3301).
    run(['stop']);
    const started = run(['start', '--port', String(await freePort()), '--no-open']);
    const url = started.stdout.match(/https?:\/\/\S+/)?.[0];
    address = url === undefined ? '' : `${url.replace(/\/$/, '')}/products/${encodeURIComponent(basename(folder))}/`;
    if (started.status !== 0 || url === undefined) throw new Error(`madarch start failed: ${started.stderr}`);
    read = await browserSessionFromLink(localSignInUrl(started.stdout, new URL(url).origin));
    // A fresh server answers its status before it has published the product's catalogue, and every read of the
    // catalogue answers 503 until it has: the case waits for the state a page waits for, as the clean-install walk does.
    const until = Date.now() + 120_000;
    let published = false;
    while (Date.now() < until) {
      try {
        const status = await read(`${address}api/status`);
        if (status.ok) {
          const state = await status.json() as { publication?: string };
          if (state.publication === 'published') { published = true; break; }
        }
      } catch { /* not listening yet */ }
      await Bun.sleep(100);
    }
    if (!published) throw new Error(`the home's server published no catalogue at ${address} within 120 s`);
  });
  if (address === '') { expect(failures).toEqual([]); return; }

  await step('2 the wiki home answers 200', async () => {
    const answer = await read(`${address}/`);
    if (answer.status !== 200) throw new Error(`GET / answered ${String(answer.status)}: ${await answer.text()}`);
  });
  await step('2 the catalogue page answers 200', async () => {
    const answer = await read(`${address}/p/catalogue`);
    if (answer.status !== 200) throw new Error(`GET /p/catalogue answered ${String(answer.status)}: ${await answer.text()}`);
  });
  await step('2 the home and catalogue GraphQL reads answer without errors', async () => {
    const data = await graphql(`query { bootstrap { catalogueTemplate } navigation { kinds { kind count } } allCatalogueEntity(first: 1) { totalCount } }`);
    if (data['bootstrap'] === undefined || data['navigation'] === undefined) throw new Error('the graph answered no bootstrap or navigation');
  });

  await step('3 the plugins-only fill plan leaves no field of the code kinds to the agent', async () => {
    const planned = await read(`${address}/api/fill-plans`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['code.repository', 'code.directory', 'code.file'], pluginsOnly: true }) });
    const view = (await planned.json()) as { plan?: { needsAgent?: { kind: string; fields: string[] }[]; pluginsOnly?: boolean } };
    if (planned.status !== 200) throw new Error(`POST /api/fill-plans answered ${String(planned.status)}: ${JSON.stringify(view)}`);
    if (view.plan?.pluginsOnly !== true) throw new Error(`the plan is not plugins-only: ${JSON.stringify(view)}`);
    // Every field of the three code kinds is a producer's: the state machines are a kind of their own (madarch-64o5.114).
    const named = view.plan?.needsAgent?.find((need) => need.kind === 'code.file')?.fields ?? [];
    if (named.length !== 0) throw new Error(`the plan leaves code.file fields to the agent: ${JSON.stringify(named)}`);
    if ((view.plan?.needsAgent ?? []).some((need) => ['code.repository', 'code.directory', 'code.file'].includes(need.kind))) throw new Error(`the plan names an agent need among the code kinds: ${JSON.stringify(view.plan?.needsAgent)}`);
  });

  await step('3 the fill plan names the code kinds and their product prerequisites, with plugin units and no agent', async () => {
    const answer = await read(`${address}/api/fill-runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['code.repository', 'code.directory', 'code.file'], agent: null, tokenCap: null, pluginsOnly: true }) });
    const body = (await answer.json()) as { runId?: string; order?: string[]; plan?: { needsAgent?: { kind: string; fields: string[] }[] }; error?: { message?: string } };
    if (answer.status !== 202) throw new Error(`POST /api/fill-runs answered ${String(answer.status)}: ${body.error?.message ?? JSON.stringify(body)}`);
    if (body.runId === undefined) throw new Error('the fill press answered no run id');
    const left = body.plan?.needsAgent?.find((need) => need.kind === 'code.file')?.fields ?? [];
    if (left.length !== 0) throw new Error(`the press leaves code.file fields to the agent: ${JSON.stringify(left)}`);
    runId = body.runId;
    const order = [...(body.order ?? [])].sort();
    // R1 (ALX-12): code kinds derive from system.product; product-profile remains a plugin prerequisite.
    if (JSON.stringify(order) !== JSON.stringify(['code.directory', 'code.file', 'code.repository', 'product-profile', 'system.product'])) throw new Error(`the plan is ${JSON.stringify(order)}, not the code kinds and their product prerequisites`);
    // The units the run planned: the plugin stage only, and a producer on every group.
    const start = Date.now();
    let detail: any;
    while (Date.now() - start < 30_000) {
      detail = ((await (await read(`${address}/api/fill-runs/${encodeURIComponent(runId)}`)).json()) as any).run;
      if ((detail?.units?.length ?? 0) > 0 || ['succeeded', 'completed_partial', 'failed', 'blocked', 'cancelled'].includes(detail?.state)) break;
      await Bun.sleep(100);
    }
    if ((detail?.units?.length ?? 0) === 0) throw new Error(`the run planned no units: ${JSON.stringify(detail)}`);
    const stages = new Set((detail.units as { stage: string }[]).map((unit) => unit.stage));
    if (JSON.stringify([...stages]) !== JSON.stringify(['plugin-turns'])) throw new Error(`the plan's stages are ${JSON.stringify([...stages])}, not plugin-turns alone`);
    if ((detail.groups ?? []).some((group: { plugin: string | null }) => group.plugin === null)) throw new Error(`a plan group has no plugin: ${JSON.stringify(detail.groups)}`);
  });

  await step('4 the fill runs to its end, completed', async () => {
    const start = Date.now();
    let detail: any;
    while (Date.now() - start < 180_000) {
      detail = ((await (await read(`${address}/api/fill-runs/${encodeURIComponent(runId)}`)).json()) as any).run;
      if (['succeeded', 'completed_partial', 'failed', 'blocked', 'cancelled'].includes(detail?.state)) break;
      await Bun.sleep(250);
    }
    if (detail?.state !== 'succeeded') {
      // The run's own records name what refused: a unit's outcome carries the reason the machine wrote for it, and a
      // waiting unit carries the completion of the one it waited on. A CI runner is the only place this case runs
      // confined, so the records travel with the failure whole, and the daemon's log stays behind as context.
      const units = (detail?.units ?? []) as { unitId?: string; generation?: number; status?: string; completion?: unknown; wait?: unknown }[];
      const failed = units.filter((unit) => ['failed', 'skipped', 'blocked'].includes(String(unit.status)));
      let daemon = '';
      try { daemon = readFileSync(join(home, 'products', '.madarch-daemon.log'), 'utf8').slice(-3000); } catch { daemon = '(no daemon log)'; }
      // A run that fails before it plans a unit has no unit to read, and the journal is written per unit: the end the run
      // itself wrote — with the words the engine raised and the file and line it came from — is what the product's own
      // status states, and it travels with the failure too (ALX-3459). Without it a machine that cannot confine a plugin
      // is read as a plugin's own refusal.
      let own = '(the product stated no fill state)';
      try {
        const answer = await read(`${address}api/status`);
        const stated = (await answer.json()) as { fill?: { state?: string; message?: string; error?: { message?: string; file?: string; line?: number; path?: string } } };
        own = JSON.stringify({ state: stated.fill?.state, message: stated.fill?.message, error: stated.fill?.error });
      } catch (error) { own = `(the status could not be read: ${error instanceof Error ? error.message : String(error)})`; }
      throw new Error(`the fill ended ${String(detail?.state)}\n--- the units that did not finish ---\n${JSON.stringify(failed, null, 1)}\n--- the run's own facts ---\n${JSON.stringify({ events: detail?.events?.slice(-3), problems: detail?.problems, summary: detail?.summary }, null, 1)}\n--- the product's own fill state ---\n${own}\n--- the daemon's log, last 3000 characters ---\n${daemon}`);
    }
  });

  await step('5 the code-kind counts are the repository tree', async () => {
    const data = await graphql(`query { navigation { kinds { kind count } } allCodeFile(first: 1) { totalCount edges { node { id path } } } }`);
    const counts = new Map((data['navigation'].kinds as { kind: string; count: number }[]).map((one) => [one.kind, one.count] as const));
    // The product's own checkout is no code repository of the graph (ALX-1937, FR-005, FR-006): the code kinds are the
    // linked repository's alone, and the paths the product's own kinds leave out are no part of its knowledge — its
    // declaration is the rule, and the plugin's matcher reads it here as the fill did (madarch-64o5.83).
    const declared = readKinds(folder);
    if (!declared.present) throw new Error('the product holds no manifest');
    const patterns = [...new Set([...(declared.manifest.kinds.get('code.file')?.exclude ?? []), ...(declared.manifest.kinds.get('code.directory')?.exclude ?? [])])];
    const listed = (repo: string): string[] => git(repo, ['ls-files']).split('\n').filter(Boolean).filter((path) => !compilePatterns(patterns)(path));
    const files = listed(code);
    // Every folder a file lies in, and every folder above it: the plugin makes one directory entity for each.
    const directories = new Set<string>();
    for (const path of files) {
      let folderPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      while (folderPath !== '') { directories.add(folderPath); const at = folderPath.lastIndexOf('/'); folderPath = at < 0 ? '' : folderPath.slice(0, at); }
    }
    // One `code.repository`: the linked one. The product's own repository is no code repository of its graph.
    const expected = { 'code.repository': 1, 'code.directory': directories.size, 'code.file': files.length };
    for (const [kind, count] of Object.entries(expected)) {
      if (counts.get(kind) !== count) throw new Error(`${kind} counts ${String(counts.get(kind))}, and the repositories hold ${String(count)}`);
    }
    const all = data['allCodeFile'] as { totalCount: number; edges: { node: { id: string; path: string } }[] };
    if (all.totalCount === 0) throw new Error('the graph holds no code file');
    const file = all.edges[0]!.node;
    if (!files.includes(file.path)) throw new Error(`the file ${file.path} is no file of the repositories`);
    const one = await graphql(`query ($id: ID!) { entity(id: $id) { kind label ... on KindCodeFile { path } } }`, { id: file.id });
    if (one['entity']?.path !== file.path) throw new Error(`the file page answered ${JSON.stringify(one['entity'])}, not the path ${file.path}`);
    const page = await read(`${address}/e/code.file/${encodeURIComponent(file.id)}`);
    if (page.status !== 200) throw new Error(`the file page answered ${String(page.status)}: ${await page.text()}`);
  });

  expect(failures).toEqual([]);
}, 300_000);
