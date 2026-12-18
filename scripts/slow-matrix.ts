#!/usr/bin/env bun
/**
 * `bun scripts/slow-matrix.ts`: the matrix of the `slow-files` job, read from the
 * slow list. The `slow-plan` job of `.github/workflows/ci.yml` asks for it and the
 * `slow-files` job takes it through `fromJson`, so the required tests are
 * data of `test/slow-files.json` instead of a list written into the workflow: a
 * probe adds or moves a required file with a data change, and `.github/workflows/`
 * stays as it is.
 *
 * An entry that carries `cases` runs in one of up to three required batches. The
 * shards leave every listed file out, so the batch proves that many cases ran
 * for each of its files. An entry without `cases` runs only in the
 * nightly `slow-tests.yml`, or in a named step of `ci.yml` that is not this
 * matrix (`partition-bootstrap`). The check
 * command refuses a `cases` value that is not a positive whole number
 * (`scripts/run-tests.ts`) and one on a red entry (`scripts/check-slow-tests.ts`).
 *
 * When `test/slow-runner-timings.json` exists, batching uses the measured
 * GitHub runner milliseconds per file instead of the box-heavy `seconds` in
 * `test/slow-files.json`, falling back to `seconds` for unlisted files.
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
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readSlowList, SLOW_LIST, testFiles, type SlowList } from './run-tests.js';

const USAGE = 'usage: bun scripts/slow-matrix.ts';
const BATCH_COUNT = 3;
export const SLOW_RUNNER_TIMINGS = join('test', 'slow-runner-timings.json');

/** The script names itself the way its own messages always have: by its path in the checkout. */
function fail(message: string, source = process.argv[1] ?? 'scripts/slow-matrix.ts'): never {
  console.error(`${resolve(source)}:1: ${message}`);
  process.exit(2);
}

/** Measured runner durations in milliseconds, when committed beside `test/slow-files.json`. */
export function readSlowRunnerTimings(root = process.cwd()): Readonly<Record<string, number>> {
  const path = resolve(root, SLOW_RUNNER_TIMINGS);
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`cannot read runner timings: ${error instanceof Error ? error.message : String(error)}`, path);
  }
  if (parsed === null || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== 1) {
    fail('runner timings must be version 1 with a files map', path);
  }
  const files = (parsed as { files?: unknown }).files;
  if (files === null || typeof files !== 'object' || Array.isArray(files)) {
    fail('runner timings carry no files map', path);
  }
  return files as Record<string, number>;
}

interface SlowMatrixEntry {
  readonly file: string;
  readonly cases: number;
}

export interface SlowMatrixOptions {
  readonly runnerTimings?: Readonly<Record<string, number>>;
}

/** Start with the longest files and always add to the least-loaded batch. */
export function slowMatrix(slow: SlowList, options: SlowMatrixOptions = {}) {
  const runnerTimings = options.runnerTimings;
  const required = slow.files.flatMap(({ path, cases, seconds }) => {
    if (cases === undefined) return [];
    const ms = runnerTimings?.[path];
    const duration = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms / 1000 : seconds;
    return [{ file: path, cases, seconds: duration }];
  }).sort((left, right) =>
    (right.seconds - left.seconds) || (left.file < right.file ? -1 : left.file > right.file ? 1 : 0),
  );
  const batches = Array.from({ length: Math.min(BATCH_COUNT, required.length) },
    () => ({ files: [] as SlowMatrixEntry[], seconds: 0 }),
  );
  for (const { file, cases, seconds } of required) {
    const batch = batches.reduce((least, candidate) =>
      candidate.seconds < least.seconds ? candidate : least,
    );
    batch.files.push({ file, cases });
    batch.seconds += seconds;
  }
  return {
    include: batches.map(({ files, seconds }, index) => ({
      batch: index + 1,
      estimatedSeconds: Math.ceil(seconds),
      // Pass this JSON string through the step environment as a single value.
      files: JSON.stringify(files),
    })),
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
  const matrix = slowMatrix(readSlowList(root, testFiles(root)), {
    runnerTimings: readSlowRunnerTimings(root),
  });
  if (matrix.include.length === 0) {
    console.error(`${resolve(SLOW_LIST)}:1: the slow list carries no cases, so the slow-files job would run nothing; name the cases of at least one entry`);
    process.exit(2);
  }
  console.log(JSON.stringify(matrix));
}

if (import.meta.main) main();
