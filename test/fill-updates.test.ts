/**
 * The update after commits to a default branch (madarch-tzte.26.2; decision 0026,
 * "Updates"). The watcher reads each product's repositories' default branches from
 * their refs' files and starts one debounced run of a product whose branch moved.
 *
 * Every expected value below comes from the requirement: two quick commits are one
 * run (the debounced update), a commit on another branch is none ("after commits to
 * the default branch"), a commit that stood before the watcher looked is none (the
 * first fill is the person's own), and a commit whose product already fills waits
 * for that fill to end ("within the limits", never over a fill in progress).
 *
 * The repositories are the test's own: a temporary products home with a product
 * repository and one linked code repository, each a Git checkout the test commits
 * to. Nothing here runs the fill: what a run does is the orchestrator's own suite's
 * subject, and this one holds the watcher to the runs it asks for.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runGit } from '../src/product/git.js';
import { createUpdateWatch, headCommitOf, headOf, readSeenHeads, repositoriesOf, seenHeadsNote, seenKey, UPDATE_STATE_FILE, type RepositorySource, type UpdateRunAnswer, type UpdateRunRequest } from '../src/product/fill-updates.js';

const IDENTITY = ['-c', 'user.name=Updates', '-c', 'user.email=updates@example.com', '-c', 'commit.gpgsign=false'];

function git(folder: string, ...args: readonly string[]): string {
  const answer = runGit(folder, [...IDENTITY, ...args]);
  if (!answer.ok) throw new Error(`git ${args.join(' ')} failed in ${folder}: ${answer.output}`);
  return answer.output;
}

/** The product the fixture's home holds, named by its folder and by its manifest alike. */
const PRODUCT_NAME = 'shop';

interface Fixture {
  readonly home: string;
  readonly product: string;
  readonly productRepo: string;
  readonly codeRepo: string;
  readonly publishedRepositories: (product: { folder: string }) => Promise<readonly { name: string; branch?: string }[]>;
  /** Commits one file into a checkout and answers the commit. */
  commit(folder: string, file: string, text: string, message: string): string;
  remove(): void;
}

/**
 * A products home with one product whose manifest declares one code repository, both of them Git checkouts. The code
 * repository carries the name it is given: `fixture()` names it `library`, and `fixtureNamedLikeItsProduct()` gives it
 * the product's own name, which is the case the identity of a watched repository has to survive.
 */
function homeWith(codeRepository: string): Fixture {
  const home = mkdtempSync(join(tmpdir(), 'madarch-update-watch-'));
  const product = join(home, PRODUCT_NAME);
  const codeRepo = join(product, 'repos', codeRepository);
  mkdirSync(codeRepo, { recursive: true });
  writeFileSync(join(product, 'workspace.yaml'), [
    'schemaVersion: 1',
    'id: 6f1d0a54-7c2b-4e18-9b6d-2f0c4a8e1b73',
    `name: ${PRODUCT_NAME}`,
    'repos:',
    `  - name: ${codeRepository}`,
    '    linked: true',
    '    branch: main',
    '',
  ].join('\n'));
  // The code repository's own files never enter the product repository: it is a checkout of this machine, linked
  // into the product the way `madarch repo add` links one, and the product's history holds no copy of it.
  writeFileSync(join(product, '.gitignore'), 'repos/\n');
  for (const folder of [product, codeRepo]) {
    git(folder, 'init', '--initial-branch=main', '--quiet');
  }
  const commit = (folder: string, file: string, text: string, message: string): string => {
    writeFileSync(join(folder, file), text);
    git(folder, 'add', '-A');
    git(folder, 'commit', '--quiet', '-m', message);
    return git(folder, 'rev-parse', 'HEAD');
  };
  commit(product, 'README.md', `# ${PRODUCT_NAME}\n`, 'the product is created');
  commit(codeRepo, 'index.ts', 'export const one = 1;\n', `the ${codeRepository} repository is created`);
  return {
    home,
    product,
    productRepo: product,
    codeRepo,
    publishedRepositories: async ({ folder }) => folder === product ? [{ name: basename(codeRepo), branch: 'main' }] : [],
    commit,
    remove: () => rmSync(home, { recursive: true, force: true }),
  };
}

/** The home of the tests below: one product, `library` as its code repository. */
function fixture(): Fixture {
  return homeWith('library');
}

/** The same home, its code repository carrying the product's own name: two repositories of one name, never one head. */
function fixtureNamedLikeItsProduct(): Fixture {
  return homeWith(PRODUCT_NAME);
}

const pause = (ms: number): Promise<void> => new Promise((answer) => setTimeout(answer, ms));

/**
 * Waits for a condition, up to a deadline that is a bound rather than a margin: the
 * debounce's own timer is what a test waits for, and a loaded machine makes a fixed
 * sleep a flake. The condition is polled every few milliseconds, and the failure
 * names what never held.
 */
async function until(holds: () => boolean, what: string, deadlineMs = 5_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (holds()) return;
    await pause(5);
  }
  if (!holds()) throw new Error(`the watcher never came to ${what} within ${String(deadlineMs)} ms`);
}

/**
 * What a test's watcher asked for, in order: the requests and the answers, kept by
 * the starter itself. A test asserts on these rather than on one pass's report: the
 * debounce's own timer may run the pass that asks, and what the watcher asked the
 * host for is the same either way.
 */
function recorder(answer: (request: UpdateRunRequest) => UpdateRunAnswer = () => ({ started: true })) {
  const asked: UpdateRunRequest[] = [];
  const answers: UpdateRunAnswer[] = [];
  return {
    asked,
    answers,
    start: async (request: UpdateRunRequest): Promise<UpdateRunAnswer> => {
      const held = answer(request);
      asked.push(request);
      answers.push(held);
      return held;
    },
    started: () => asked.map((request) => request.runId),
  };
}

/** The key one repository's kept head stands under, named the way the watcher names a repository. */
const keptKey = (product: string, source: RepositorySource, repository: string): string => seenKey({ product, source, repository });

/** The head the watcher keeps for one repository of one product, or none where it keeps none. */
const keptHead = (home: string, product: string, source: RepositorySource, repository: string): { branch: string; commit: string } | undefined => readSeenHeads(home)[keptKey(product, source, repository)];

/** A watcher over the fixture that no interval drives: the debounce's own timer and the test's passes are what run it. */
function watcherOf(world: Fixture, start: (request: UpdateRunRequest) => Promise<UpdateRunAnswer>, options: { debounceMs?: number; enabled?: () => boolean } = {}) {
  return createUpdateWatch({
    home: world.home,
    publishedRepositories: world.publishedRepositories,
    filled: async () => true,
    start,
    debounceMs: options.debounceMs ?? 20,
    intervalMs: 0,
    enabled: options.enabled ?? (() => true),
    watchPath: () => () => undefined,
  });
}

/**
 * The head a cache key asks for: a ref is a file, so a caller that only needs the commit a checkout stands at reads it
 * with no subprocess — while a fill runs, `git rev-parse HEAD` on the serving thread holds every concurrent answer.
 */
test('a checkout\'s HEAD commit is read from the refs files, on a branch or detached, loose or packed', () => {
  const world = fixture();
  try {
    const head = git(world.codeRepo, 'rev-parse', 'HEAD');
    expect(headCommitOf(world.codeRepo)).toEqual({ commit: head, file: join(world.codeRepo, '.git', 'refs', 'heads', 'main') });
    git(world.codeRepo, 'pack-refs', '--all');
    expect(headCommitOf(world.codeRepo)?.commit).toBe(head);
    git(world.codeRepo, 'checkout', '--quiet', '--detach');
    expect(headCommitOf(world.codeRepo)).toEqual({ commit: head, file: join(world.codeRepo, '.git', 'HEAD') });
    const plain = join(world.home, 'plain');
    mkdirSync(plain);
    expect(headCommitOf(plain)).toBeUndefined();
  } finally {
    world.remove();
  }
});

test('pre-fill commits are baselines, including failed fill reads, and only later post-fill commits update', async () => {
  const world = fixture();
  let filled = false;
  let unreadable = false;
  const run = recorder();
  const lines: string[] = [];
  const watch = createUpdateWatch({
    home: world.home, start: run.start, debounceMs: 0, intervalMs: 0,
    publishedRepositories: world.publishedRepositories,
    filled: async () => {
      if (unreadable) throw new Error('fixture store unavailable');
      return filled;
    },
    enabled: () => true, watchPath: () => () => undefined, log: (line) => lines.push(line),
  });
  try {
    await watch.outset();
    const before = world.commit(world.codeRepo, 'index.ts', 'export const price = 2;\n', 'before Fill');
    await watch.pass();
    expect(run.asked).toEqual([]);
    expect(watch.pending()).toEqual([]);
    expect(keptHead(world.home, 'shop', 'code-repository', 'library')?.commit).toBe(before);
    filled = true;
    await watch.pass();
    expect(run.asked).toEqual([]);
    const after = world.commit(world.codeRepo, 'index.ts', 'export const price = 3;\n', 'after Fill');
    unreadable = true;
    expect((await watch.pass()).unreadable).toHaveLength(1);
    expect(run.asked).toEqual([]);
    expect(lines.at(-1)).toMatch(/fill-updates\.ts:\d+/);
    expect(keptHead(world.home, 'shop', 'code-repository', 'library')?.commit).toBe(before);
    unreadable = false;
    await watch.pass();
    expect(run.asked.map((request) => request.commit)).toEqual([after]);
  } finally { watch.stop(); world.remove(); }
});

describe('the update after commits to a default branch', () => {
  test('two quick commits give one run, and the run is named after the newest of them', async () => {
    const world = fixture();
    try {
      const run = recorder();
      const watch = watcherOf(world, run.start);
      // The first pass reads the heads as the baseline: nothing stood before it that an update owes.
      await watch.outset();
      expect(run.asked).toEqual([]);

      const first = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const two = 2;\n', 'two exports');
      const second = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const two = 2;\nexport const three = 3;\n', 'three exports');
      // Both commits land inside one debounce window: the run that follows names the newest of them, once.
      await watch.pass();
      expect(run.asked).toEqual([]);
      await until(() => run.asked.length > 0, 'the run two quick commits ask for');
      expect(run.asked).toEqual([{
        product: { name: 'shop', folder: world.product },
        runId: `update-shop-${second.slice(0, 12)}`,
        commit: second,
        repository: 'library',
        branch: 'main',
      }]);
      expect(run.started()).not.toEqual([`update-shop-${first.slice(0, 12)}`]);

      // A pass after the run started asks for nothing: the commit it covered stands handled.
      await watch.pass();
      expect(run.asked.length).toBe(1);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a commit on another branch gives no run, and neither does standing on that branch', async () => {
    const world = fixture();
    try {
      const run = recorder();
      const watch = watcherOf(world, run.start);
      await watch.outset();

      git(world.codeRepo, 'checkout', '--quiet', '-b', 'feature/two');
      world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const branch = 2;\n', 'a feature commit');
      await watch.pass();
      await pause(60);
      expect(run.asked).toEqual([]);

      // The checkout now stands on the feature branch, and the watched branch is still the default one.
      expect(headOf(world.codeRepo, 'main').ok).toBe(true);
      git(world.codeRepo, 'checkout', '--quiet', 'main');
      await watch.pass();
      await pause(60);
      expect(run.asked).toEqual([]);

      // The default branch itself moving is the one that starts the update.
      const moved = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const main = 3;\n', 'a default-branch commit');
      await watch.pass();
      await until(() => run.asked.length > 0, 'the run the default branch\'s commit asks for');
      expect(run.asked.map((request) => request.commit)).toEqual([moved]);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('the product repository is watched beside its code repositories', async () => {
    const world = fixture();
    try {
      const run = recorder();
      const watch = watcherOf(world, run.start);
      await watch.outset();
      const edited = world.commit(world.productRepo, 'README.md', '# shop\n\nA shop for orders and payments.\n', 'the documents say what the product is');
      await watch.pass();
      await until(() => run.asked.length > 0, 'the run the product repository\'s commit asks for');
      expect(run.asked).toEqual([{
        product: { name: 'shop', folder: world.product },
        runId: `update-shop-${edited.slice(0, 12)}`,
        commit: edited,
        repository: 'shop',
        branch: 'main',
      }]);
      expect(repositoriesOf({ name: 'shop', folder: world.product, repos: [{ name: 'library', branch: 'main' }] }).map((repo) => repo.repository)).toEqual(['shop', 'library']);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a commit whose product fills now waits for the fill to end, then starts', async () => {
    const world = fixture();
    try {
      let filling = true;
      const run = recorder(() => (filling
        ? { started: false, deferred: true, reason: 'the product "shop" already runs run-1, which stands running' }
        : { started: true }));
      const watch = watcherOf(world, run.start);
      await watch.outset();
      const commit = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const four = 4;\n', 'a commit while a fill runs');
      await watch.pass();
      await until(() => run.answers.length > 0, 'the deferred answer a commit inside a fill gets');
      expect(run.answers.at(-1)).toEqual({ started: false, deferred: true, reason: 'the product "shop" already runs run-1, which stands running' });
      // The commit is still waiting: a deferral drops nothing.
      expect(watch.pending().map((entry) => entry.commit)).toEqual([commit]);
      filling = false;
      await watch.pass();
      expect(run.answers.at(-1)).toEqual({ started: true });
      expect(watch.pending()).toEqual([]);
      // One commit is one run, however many times it was deferred: every answer named the same run id.
      expect(new Set(run.asked.map((request) => request.runId))).toEqual(new Set([`update-shop-${commit.slice(0, 12)}`]));
      expect(run.answers.filter((answer) => answer.started).length).toBe(1);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('no run without a product agent, and the reason names the home', async () => {
    const world = fixture();
    try {
      const lines: string[] = [];
      const run = recorder();
      const watch = createUpdateWatch({
        home: world.home,
        publishedRepositories: world.publishedRepositories,
    filled: async () => true,
        start: run.start,
        debounceMs: 20,
        intervalMs: 0,
        enabled: () => false,
        log: (line) => lines.push(line),
        watchPath: () => () => undefined,
      });
      await watch.outset();
      world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const five = 5;\n', 'a commit nobody asked madarch to handle');
      await watch.pass();
      await until(() => lines.some((line) => line.includes('choose an agent in the product settings')), 'the line that says no agent is chosen');
      expect(run.asked).toEqual([]);
      expect(lines.filter((line) => line.includes('choose an agent in the product settings')).length).toBe(1);
      expect(lines.some((line) => line.includes('choose an agent in the product settings') && line.includes(world.home))).toBe(true);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a restarted watcher asks for a handled commit never again, and asks for a waiting one once', async () => {
    const world = fixture();
    try {
      const first = recorder();
      const watch = watcherOf(world, first.start);
      await watch.outset();
      const handled = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const six = 6;\n', 'a commit a run covers');
      await watch.pass();
      await pause(60);
      await until(() => first.asked.length > 0, 'the run the first commit asks for');
      expect(first.asked.map((request) => request.commit)).toEqual([handled]);
      watch.stop();
      expect(keptHead(world.home, 'shop', 'code-repository', 'library')).toEqual({ branch: 'main', commit: handled });
      expect(JSON.parse(readFileSync(join(world.home, UPDATE_STATE_FILE), 'utf8')).repositories[keptKey('shop', 'code-repository', 'library')].commit).toBe(handled);

      // A second watcher over the same home reads the kept heads: the commit it started a run for is not asked for twice.
      const second = recorder(() => ({ started: false, deferred: true, reason: 'the product "shop" already runs a fill' }));
      const next = watcherOf(world, second.start);
      await next.outset();
      expect(second.asked).toEqual([]);
      const waiting = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const seven = 7;\n', 'a commit whose run is deferred');
      await next.pass();
      await until(() => second.asked.length > 0, 'the deferred answer the second watcher gets');
      expect(second.asked.map((request) => request.commit)).toEqual([waiting]);
      expect(new Set(second.answers.map((answer) => ('deferred' in answer ? answer.deferred : null)))).toEqual(new Set([true]));
      next.stop();

      // A third watcher finds the deferred commit still waiting: a deferral is not a handling.
      const third = recorder();
      const restarted = watcherOf(world, third.start);
      await restarted.outset();
      expect(third.asked).toEqual([]);
      await until(() => third.asked.length > 0, 'the run the restarted watcher asks for a waiting commit');
      expect(third.asked.map((request) => request.commit)).toEqual([waiting]);
      restarted.stop();
    } finally {
      world.remove();
    }
  });

  test('a commit starts its run when its debounce ends, without an interval and without another pass', async () => {
    const world = fixture();
    try {
      const run = recorder();
      const watch = watcherOf(world, run.start);
      await watch.outset();
      const moved = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const eight = 8;\n', 'a commit whose debounce ends by itself');
      // The pass that reads the commit keeps it waiting; nothing else is asked of the watcher, and the timer that ends
      // the debounce is what runs the pass that asks.
      await watch.pass();
      expect(run.asked).toEqual([]);
      await until(() => run.asked.length > 0, 'the run the debounce\'s own timer starts');
      expect(run.asked.map((request) => request.commit)).toEqual([moved]);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a second commit inside the debounce restarts it, and the two are one run at the newest commit', async () => {
    const world = fixture();
    try {
      const run = recorder();
      const watch = watcherOf(world, run.start, { debounceMs: 60 });
      await watch.outset();
      world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const nine = 9;\n', 'the first of two quick commits');
      await watch.pass();
      await pause(20);
      const second = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const nine = 9;\nexport const ten = 10;\n', 'the second of two quick commits');
      // The quiet period is counted from the moment the branch was last seen moving, so the debounce that was about
      // to end does not: the second commit moves it again.
      await watch.pass();
      expect(run.asked).toEqual([]);
      await until(() => run.asked.length > 0, 'the run the second commit\'s debounce asks for');
      expect(run.asked.map((request) => request.commit)).toEqual([second]);
      expect(run.asked.length).toBe(1);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a kept-heads file that cannot be read is said, not read as nothing', async () => {
    const world = fixture();
    try {
      // A record written and damaged: the watcher says where it stands, and every repository is read as a baseline.
      mkdirSync(join(world.home, '.madarch'), { recursive: true });
      writeFileSync(join(world.home, UPDATE_STATE_FILE), '{"repositories": {');
      expect(seenHeadsNote(world.home) ?? '').toContain(join(world.home, UPDATE_STATE_FILE));
      const lines: string[] = [];
      const run = recorder();
      const watch = createUpdateWatch({
        home: world.home,
        publishedRepositories: world.publishedRepositories,
        filled: async () => true,
        start: run.start,
        debounceMs: 20,
        intervalMs: 0,
        enabled: () => true,
        log: (line) => lines.push(line),
        watchPath: () => () => undefined,
      });
      const pass = await watch.outset();
      expect(pass.asked).toEqual([]);
      expect(run.asked).toEqual([]);
      expect(lines.some((line) => line.includes(join(world.home, UPDATE_STATE_FILE)) && line.includes('not a JSON record'))).toBe(true);
      watch.stop();
      // A home with no such file says nothing about it.
      expect(seenHeadsNote(join(world.home, 'elsewhere'))).toBeUndefined();
    } finally {
      world.remove();
    }
  });

  test('a declared repository that is no checkout is not watched, and the line names its path', async () => {
    const world = fixture();
    try {
      // A second product whose manifest declares a repository nothing stands in: the watcher names the folder it
      // looked at and starts no run for that product.
      const missing = join(world.home, 'kiosk');
      mkdirSync(missing, { recursive: true });
      writeFileSync(join(missing, 'workspace.yaml'), [
        'schemaVersion: 1',
        'id: 3a9c5b21-0f4d-4c8e-9a76-1b2c3d4e5f60',
        'name: kiosk',
        'repos:',
        '  - name: terminal',
        '    linked: true',
        '',
      ].join('\n'));
      git(missing, 'init', '--initial-branch=main', '--quiet');
      world.commit(missing, 'README.md', '# kiosk\n', 'the product is created');
      const lines: string[] = [];
      const run = recorder();
      const watch = createUpdateWatch({
        home: world.home,
        publishedRepositories: async (product) => product.folder === missing ? [{ name: 'terminal' }] : await world.publishedRepositories(product),
        filled: async () => true,
        start: run.start,
        debounceMs: 20,
        intervalMs: 0,
        enabled: () => true,
        log: (line) => lines.push(line),
        watchPath: () => () => undefined,
      });
      const pass = await watch.outset();
      const absence = join(missing, 'repos', 'terminal', '.git');
      expect(pass.unreadable.filter((line) => line.includes(absence)).length).toBe(1);
      expect(lines.some((line) => line.includes(absence))).toBe(true);
      expect(run.asked).toEqual([]);
      // The product that is whole is watched in the same pass: one unreadable repository hides no other.
      expect(pass.unreadable.length).toBe(1);
      expect(keptHead(world.home, 'shop', 'code-repository', 'library')).toEqual({ branch: 'main', commit: git(world.codeRepo, 'rev-parse', 'HEAD') });
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a commit that lands while another is deferred is the commit the run is named after', async () => {
    const world = fixture();
    try {
      // The product fills through both commits: the first waits, the second lands while it still waits, and the run
      // that follows the fill names the newest of them — one run for the batch, never one per commit.
      const run = recorder(() => ({ started: false, deferred: true, reason: 'the product "shop" already runs run-1, which stands running' }));
      const watch = watcherOf(world, run.start, { debounceMs: 60 });
      await watch.outset();
      const first = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const eleven = 11;\n', 'the first commit of a batch');
      await watch.pass();
      await until(() => watch.pending().length === 1, 'the first commit waiting');
      expect(watch.pending().map((entry) => entry.commit)).toEqual([first]);
      const second = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const eleven = 11;\nexport const twelve = 12;\n', 'the second commit of the batch, while the first waits');
      await watch.pass();
      // The batch is one commit waiting, the newest, and the run asked for after it is that commit's.
      expect(watch.pending().map((entry) => entry.commit)).toEqual([second]);
      await until(() => run.asked.at(-1)?.commit === second, 'the run named after the newest commit of the batch');
      expect(run.asked.at(-1)?.runId).toBe(`update-shop-${second.slice(0, 12)}`);
      watch.stop();
    } finally {
      world.remove();
    }
  });
});

/**
 * A code repository may carry its product's own name — the manifest names it by the folder it is cloned into, and
 * nothing stops that folder from being called like the product. Each of the two repositories is its own source with
 * its own head: the product repository stands for the product's own folder, the code repository for `repos/<name>`,
 * and no head of one is ever compared with the other (ALX-3935, ALX-3940).
 */
describe('a code repository named like its product', () => {
  test('the two repositories stand under different keys, whatever their names', () => {
    const watched = repositoriesOf({ name: PRODUCT_NAME, folder: `/products/${PRODUCT_NAME}`, repos: [{ name: PRODUCT_NAME, branch: 'main' }, { name: 'library', branch: 'main' }] });
    expect(watched.map((repository) => repository.repository)).toEqual([PRODUCT_NAME, PRODUCT_NAME, 'library']);
    expect(watched.map((repository) => repository.source)).toEqual(['product-repository', 'code-repository', 'code-repository']);
    // The key of every watched repository is its own: two repositories of one name never share one.
    const keys = watched.map((repository) => seenKey(repository));
    expect(new Set(keys).size).toBe(keys.length);
    // A key names the repository it belongs to and never another's.
    expect(keys[0]).not.toBe(keptKey(PRODUCT_NAME, 'code-repository', PRODUCT_NAME));
    expect(keys[1]).not.toBe(keptKey(PRODUCT_NAME, 'product-repository', PRODUCT_NAME));
  });

  test('a fill leaves no run behind: each repository keeps its own head', async () => {
    const world = fixtureNamedLikeItsProduct();
    try {
      let filled = false;
      const run = recorder();
      const watch = createUpdateWatch({
        home: world.home, start: run.start, debounceMs: 0, intervalMs: 0,
        publishedRepositories: world.publishedRepositories,
        filled: async () => filled, enabled: () => true, watchPath: () => () => undefined,
      });
      // The baseline pass: nothing stood before it that an update owes.
      await watch.outset();
      expect(run.asked).toEqual([]);
      // The person's first fill succeeds, and no commit follows it.
      filled = true;
      const pass = await watch.pass();
      // Nothing moved, so nothing is asked for: the two heads were never mistaken for one another.
      expect(pass.asked).toEqual([]);
      expect(run.asked).toEqual([]);
      expect(watch.pending()).toEqual([]);
      // Each repository's head is kept under its own key, and each names its own commit.
      const productHead = git(world.productRepo, 'rev-parse', 'HEAD');
      const codeHead = git(world.codeRepo, 'rev-parse', 'HEAD');
      expect(productHead).not.toBe(codeHead);
      expect(keptHead(world.home, PRODUCT_NAME, 'product-repository', PRODUCT_NAME)).toEqual({ branch: 'main', commit: productHead });
      expect(keptHead(world.home, PRODUCT_NAME, 'code-repository', PRODUCT_NAME)).toEqual({ branch: 'main', commit: codeHead });
      // A pass after the write still asks for nothing: the kept record is read back as what it names.
      expect((await watch.pass()).asked).toEqual([]);
    } finally {
      world.remove();
    }
  });

  test('a commit in either of them still starts exactly one run, named after that commit', async () => {
    const world = fixtureNamedLikeItsProduct();
    try {
      const run = recorder();
      const watch = watcherOf(world, run.start);
      await watch.outset();
      // The code repository moves: one run, and the run names the code repository's commit.
      const codeCommit = world.commit(world.codeRepo, 'index.ts', 'export const one = 1;\nexport const moved = 2;\n', 'the code repository moves');
      await watch.pass();
      await until(() => run.asked.length > 0, 'the run the code repository\'s commit asks for');
      expect(run.asked.map((request) => request.commit)).toEqual([codeCommit]);
      expect(run.asked[0]?.runId).toBe(`update-${PRODUCT_NAME}-${codeCommit.slice(0, 12)}`);
      // Both repositories carry the product's name, so the request's name alone does not tell them apart: its commit does, and
      // that is the code repository's commit, not the product's head.
      expect(run.asked[0]?.commit).toBe(git(world.codeRepo, 'rev-parse', 'HEAD'));
      expect(run.asked[0]?.commit).not.toBe(git(world.productRepo, 'rev-parse', 'HEAD'));
      // The same commit is not asked for again, and the product's own head did not move with it.
      await watch.pass();
      await pause(60);
      expect(run.asked.length).toBe(1);
      expect(git(world.productRepo, 'rev-parse', 'HEAD')).not.toBe(codeCommit);
      // The product repository moves in its turn: one run, named after the product's commit.
      const productCommit = world.commit(world.productRepo, 'README.md', `# ${PRODUCT_NAME}\n\nThe ${PRODUCT_NAME} sells orders.\n`, 'the product repository moves');
      await watch.pass();
      await until(() => run.asked.length > 1, 'the run the product repository\'s commit asks for');
      expect(run.asked.map((request) => request.commit)).toEqual([codeCommit, productCommit]);
      await watch.pass();
      await pause(60);
      expect(run.asked.length).toBe(2);
      watch.stop();
    } finally {
      world.remove();
    }
  });

  test('a kept-heads record of the older format is a baseline, never another source\'s head', async () => {
    const world = fixtureNamedLikeItsProduct();
    try {
      // The record the watcher wrote before its keys named a repository's source: one key answered for both
      // repositories, so the head it holds is nobody's in particular.
      mkdirSync(join(world.home, '.madarch'), { recursive: true });
      const stale = 'f'.repeat(40);
      writeFileSync(join(world.home, UPDATE_STATE_FILE), `${JSON.stringify({ repositories: { [`${PRODUCT_NAME}/${PRODUCT_NAME}`]: { branch: 'main', commit: stale } } }, null, 2)}\n`);
      expect(seenHeadsNote(world.home) ?? '').toContain(join(world.home, UPDATE_STATE_FILE));
      const lines: string[] = [];
      const run = recorder();
      const watch = createUpdateWatch({
        home: world.home, start: run.start, debounceMs: 0, intervalMs: 0,
        publishedRepositories: world.publishedRepositories,
        filled: async () => true, enabled: () => true, watchPath: () => () => undefined, log: (line) => lines.push(line),
      });
      const pass = await watch.outset();
      // The stale record is read as no record at all: both repositories are baselines, and no run is asked for.
      expect(pass.asked).toEqual([]);
      expect(run.asked).toEqual([]);
      expect(watch.pending()).toEqual([]);
      // The pass writes the record in the format the watcher reads now, each repository under its own key.
      const written = JSON.parse(readFileSync(join(world.home, UPDATE_STATE_FILE), 'utf8'));
      expect(written.repositories[keptKey(PRODUCT_NAME, 'product-repository', PRODUCT_NAME)]).toEqual({ branch: 'main', commit: git(world.productRepo, 'rev-parse', 'HEAD') });
      expect(written.repositories[keptKey(PRODUCT_NAME, 'code-repository', PRODUCT_NAME)]).toEqual({ branch: 'main', commit: git(world.codeRepo, 'rev-parse', 'HEAD') });
      expect(Object.keys(written.repositories)).not.toContain(`${PRODUCT_NAME}/${PRODUCT_NAME}`);
      // The person is told once why their record was set aside.
      expect(lines.some((line) => line.includes('older format'))).toBe(true);
      watch.stop();
    } finally {
      world.remove();
    }
  });
});
