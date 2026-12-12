#!/usr/bin/env bun
/**
 * The command scripts' own arguments (ALX-3176, madarch-cli-commander-parseargs-sjasq):
 * every script that takes flags reads them with `node:util`'s `parseArgs`, and the
 * words it answers with are the words it answered with before the reader changed.
 *
 * A help text is a behaviour, not a comment: it names the flags the script accepts,
 * so it is pinned whole (`--help` prints exactly these lines and exits 0), and an
 * argument the script does not know is refused by name with exit 2 before any work
 * starts. A script that used to install packages on an unknown flag fails here.
 */
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..', '..');

function run(script: string, ...args: string[]): { status: number; stdout: string; stderr: string } {
  const result = Bun.spawnSync([process.execPath, join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

const ARCHITECTURE_HELP = [
  'the architecture check of decision 0033, item 4',
  '',
  '  bun scripts/check-architecture.ts                     the rules against .architecture/violations.json',
  '  bun scripts/check-architecture.ts --update            write what the rules find now into the list',
  '  bun scripts/check-architecture.ts --rules <names>     run some of the rules, comma separated',
  '  bun scripts/check-architecture.ts --base-guard        fail when the list gained an entry, or the page\'s drawing names gained one no owner decision names, since the merge base',
  '  bun scripts/check-architecture.ts --base <rev>        the commit the guard compares against',
  '  bun scripts/check-architecture.ts --run-bindings      run the case every surface rule is bound to',
  '  bun scripts/check-architecture.ts --help              print this help',
  '',
  'the rules: app-graph-reads, catalogue-pointers, extraction-boundary, graph-single-writer, graph-writes-in-writer, http-no-storage-owner, i18n-text, import-cycles, io-spans, no-dead-http-routes, no-kind-names, no-product-data, no-regex, no-retired-surfaces, no-test-file-imports, no-unreachable-code, one-fill-entry, one-manifest-binding, one-operation-surface, one-state-machine, one-table-source, operation-bindings, product-file-readers, read-no-judgements, route-aliases, schema-preparation-only, single-http-server, sql-only-in-storage-layer, starter-data-when-copying, storage-no-stage-registration, ui-kit-only',
].join('\n');

const TESTS_HELP = [
  'the test layer check of docs/decisions/0041-test-layers-and-suites.md',
  '',
  '  bun scripts/check-tests.ts            the five rules over test/unit, test/integration, test/e2e and test/measure',
  '  bun scripts/check-tests.ts --help     print this help',
  '',
  'the rules: test-case-bound, test-full-catalogue, test-integration-reach, test-timing-only-in-measure, test-unit-reach',
].join('\n');

const SQL_BUDGET_HELP = [
  'the SQL budgets only shrink, held against the branch\'s merge base',
  '',
  '  bun scripts/check-sql-budget-base.ts                 compare with the merge base of HEAD and origin/main',
  '  bun scripts/check-sql-budget-base.ts --base <rev>    compare with the named revision',
].join('\n');

const HELP: Readonly<Record<string, string>> = {
  'check-architecture.ts': ARCHITECTURE_HELP,
  'check-tests.ts': TESTS_HELP,
  'check-sql-budget-base.ts': SQL_BUDGET_HELP,
  'check-workflows.ts': 'usage: bun run check:workflows [--folder <product folder>]',
  'check-catalog.ts': 'usage: bun run check:catalog [--folder <product folder>]',
  'check-slow-tests.ts': 'usage: bun scripts/check-slow-tests.ts [--measured <folder of shard-*.json manifests>] [--growth]',
  'slow-matrix.ts': 'usage: bun scripts/slow-matrix.ts',
  'run-tests.ts': 'usage: bun scripts/run-tests.ts [--slow] [--dry-run] [--only <path>] [--shard=<i>/<n>] [bun test flags]',
  'check-ui-architecture.ts': 'usage: check-ui-architecture.ts [--prune | --base-guard [--base <revision>]]',
  'plugin-deps.ts': 'usage: bun scripts/plugin-deps.ts [--check]',
  'build-binary.ts': 'usage: bun scripts/build-binary.ts --version <x.y.z> [--os linux|darwin|windows] [--arch x64|arm64] [--out <folder>] [--help]',
};

const UNKNOWN = '--no-such-argument';

/** The refusal the checks share: the script's own path, the argument it did not know, and where to look. */
function unknownArgument(script: string, what: string, says = 'command'): string {
  return `${join(ROOT, 'scripts', script)}:1: the argument ${JSON.stringify(what)} is not one this ${says} knows; --help lists them\n`;
}

describe('every script that takes flags prints one pinned help and exits 0', () => {
  for (const [script, text] of Object.entries(HELP)) {
    test(`${script} --help`, () => {
      const result = run(script, '--help');
      expect(result.stdout).toBe(`${text}\n`);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
    });
  }
});

describe('an argument the script does not know is refused by name with exit 2, before any work', () => {
  const refused: Readonly<Record<string, { readonly stdout?: string; readonly stderr: string }>> = {
    'check-architecture.ts': { stderr: unknownArgument('check-architecture.ts', UNKNOWN) },
    'check-tests.ts': { stderr: unknownArgument('check-tests.ts', UNKNOWN) },
    'check-workflows.ts': { stderr: unknownArgument('check-workflows.ts', UNKNOWN) },
    'check-catalog.ts': { stderr: unknownArgument('check-catalog.ts', UNKNOWN) },
    'check-slow-tests.ts': { stderr: unknownArgument('check-slow-tests.ts', UNKNOWN) },
    'slow-matrix.ts': { stderr: unknownArgument('slow-matrix.ts', UNKNOWN) },
    'check-sql-budget-base.ts': { stdout: `${SQL_BUDGET_HELP}\n`, stderr: '' },
    'check-ui-architecture.ts': {
      stderr: `${join(ROOT, '.architecture', 'ui-violations.json')}:1: usage: check-ui-architecture.ts [--prune | --base-guard [--base <revision>]]\n`,
    },
    // plugin-deps names itself the way its own messages always have: by its path in the checkout.
    'plugin-deps.ts': { stdout: '', stderr: `scripts/plugin-deps.ts:1: the argument ${JSON.stringify(UNKNOWN)} is not one this script knows; --help lists them\n` },
    'build-binary.ts': {
      stdout: '',
      stderr: `unknown option ${JSON.stringify(UNKNOWN)}\n${HELP['build-binary.ts']}\n`,
    },
  };
  for (const [script, expected] of Object.entries(refused)) {
    test(`${script} ${UNKNOWN}`, () => {
      const result = run(script, UNKNOWN);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe(expected.stderr);
      if (expected.stdout !== undefined) expect(result.stdout).toBe(expected.stdout);
    });
  }
});

test('the entry keeps its own two words: --plugin-entry names the module it runs', () => {
  const result = run('madarch.ts', '--plugin-entry');
  expect(result.status).toBe(2);
  expect(result.stderr).toBe('madarch: --plugin-entry names the module to run, and none was given\n');
});

describe('the entry keeps its own two words apart from the public command line', () => {
  test('--help before --plugin-entry is the help the command line answers', () => {
    const result = run('madarch.ts', '--help', '--plugin-entry');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Run madarch <command> --help for details.');
    expect(result.stderr).toBe('');
  });

  test('a separate --role api hands the rest to the command line', () => {
    const result = run('madarch.ts', '--role', 'api', 'version');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^version: /);
  });

  test('--role=fill names no role, because the dispatcher asks for the word --role', () => {
    const result = run('madarch.ts', '--role=fill', 'version');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown option "--role=fill"');
  });
});

describe('an unknown word that carries a value is refused whole', () => {
  const word = '--no-such-argument=value';
  const refused: Readonly<Record<string, string>> = {
    'check-architecture.ts': unknownArgument('check-architecture.ts', word),
    'check-workflows.ts': unknownArgument('check-workflows.ts', word),
    'check-catalog.ts': unknownArgument('check-catalog.ts', word),
    'check-slow-tests.ts': unknownArgument('check-slow-tests.ts', word),
    'slow-matrix.ts': unknownArgument('slow-matrix.ts', word),
    'plugin-deps.ts': `scripts/plugin-deps.ts:1: the argument ${JSON.stringify(word)} is not one this script knows; --help lists them\n`,
  };
  for (const [script, stderr] of Object.entries(refused)) {
    test(`${script} ${word}`, () => {
      const result = run(script, word);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe(stderr);
    });
  }
});
