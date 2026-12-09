#!/usr/bin/env bun
/**
 * `bun scripts/slow-matrix.ts`: the matrix of the `slow-files` job, read from the
 * slow list. The `slow-plan` job of `.github/workflows/ci.yml` asks for it and the
 * `slow-files` job takes it through `fromJson`, so the required per-file jobs are
 * data of `test/slow-files.json` instead of a list written into the workflow: a
 * probe adds or moves a required file with a data change, and `.github/workflows/`
 * stays as it is.
 *
 *   bun scripts/slow-matrix.ts    {"include":[{"file":"test/a.test.ts","cases":2}]}
 *
 * An entry that carries `cases` holds a required job of its own: the shards leave
 * every listed file out, so that job is the file's blocking coverage, and it proves
 * that many cases ran (`expect_cases`). An entry without `cases` runs only in the
 * nightly `slow-tests.yml`, or in a named step of `ci.yml` that is not this
 * matrix (`partition-bootstrap`). The entries keep the list's order; the check
 * command refuses a `cases` value that is not a positive whole number
 * (`scripts/run-tests.ts`) and one on a red entry (`scripts/check-slow-tests.ts`).
 *
 * A list that carries no `cases` at all exits 2 instead of printing an empty
 * matrix: GitHub refuses a matrix whose `include` holds no value, and a required
 * job that stops existing has to be a visible change, not a run that disappears.
 *
 * The script reads its own words with `node:util`'s `parseArgs`, as every command
 * script does (ALX-3176): `--help` prints the one usage line and exits 0, and a
 * word it does not know is refused by name, whole (`--typo=value`, not `--typo`),
 * with exit 2 before the list is read.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readSlowList, SLOW_LIST, testFiles, type SlowList } from './run-tests.js';

const USAGE = 'usage: bun scripts/slow-matrix.ts';

/** The script names itself the way its own messages always have: by its path in the checkout. */
function fail(message: string): never {
  console.error(`${resolve(process.argv[1] ?? 'scripts/slow-matrix.ts')}:1: ${message}`);
  process.exit(2);
}

export interface SlowMatrixEntry {
  readonly file: string;
  readonly cases: number;
}
export interface SlowMatrix {
  readonly include: readonly SlowMatrixEntry[];
}

/** The required jobs the slow list names: every entry that carries its cases, in list order. */
export function slowMatrix(slow: SlowList): SlowMatrix {
  return {
    include: slow.files
      .filter(entry => entry.cases !== undefined)
      .map(entry => ({ file: entry.path, cases: entry.cases! })),
  };
}

function main(): void {
  const argv = process.argv.slice(2);
  const { tokens } = parseArgs({
    args: argv,
    options: { help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  for (const token of tokens) {
    if (token.kind === 'positional' || token.kind === 'option-terminator') {
      fail(`the argument ${JSON.stringify(token.kind === 'positional' ? token.value : '--')} is not one this command knows; --help lists them`);
    }
    if (token.name === 'help') {
      console.log(USAGE);
      return;
    }
    fail(`the argument ${JSON.stringify(argv[token.index])} is not one this command knows; --help lists them`);
  }

  const root = process.cwd();
  const matrix = slowMatrix(readSlowList(root, testFiles(root)));
  if (matrix.include.length === 0) {
    console.error(`${resolve(SLOW_LIST)}:1: the slow list carries no cases, so the slow-files job would run nothing; name the cases of at least one entry`);
    process.exit(2);
  }
  console.log(JSON.stringify(matrix));
}

if (import.meta.main) main();
