#!/usr/bin/env bun
/**
 * `bun run test` and `bun run test:slow`: the default run leaves out the files
 * `test/slow-files.json` lists (a test whose single-file run takes more than 30
 * seconds, or one that is red because it waits on a bound of 60 seconds or more),
 * and the slow run takes only those files.
 *
 *   bun scripts/run-tests.ts [--slow] [--dry-run] [--only <path>] [--shard=i/n] [bun test flags]
 *
 * The list is read as JSON and the files are listed from the file system; the
 * runner parses no test source and keeps no second list. Every other argument is
 * forwarded to `bun test` unchanged, so `--shard=i/n` still shards the selected
 * files with bun's own timing balance, and `--timings`/`--update-timings` still
 * write the shard's manifest. `--dry-run` prints the selected paths and runs
 * nothing; `--only <path>` narrows the run to the named file (the proof of a
 * single file, and a local convenience), refusing one the chosen mode leaves out. `MADARCH_SKIP_PERF` needs no handling here: it reaches the test files
 * through the environment, as it always has.
 *
 * `bun test` runs under a sixty-second hang guard unless the caller names a
 * bound of its own (madarch-x9a7.5): `--timeout=60000` is added after the
 * forwarded flags when neither `--timeout=<ms>` nor `--timeout <ms>` is among
 * them, and a caller's own flag is forwarded unchanged. The guard stops a hung
 * case; it is no licence for a slow test, and the 30-second single-file rule
 * and the suite budget stay as they are.
 *
 * A path in the slow list that is not a test file of this tree exits 2: the list
 * names what exists, and a deleted test does not stay silently excluded.
 *
 * An entry may declare the one case its file must always run: `anchor` names the
 * case exactly as its test does, and `cases` states how many cases the file
 * holds. Such a file's output is captured (and printed unchanged) so the runner
 * can count what bun reported: a run that does not print the anchor's name as
 * exactly one pass, or that prints fewer passes than the entry declares, exits 1
 * with the `::error file=<path>,line=<line>::` form GitHub renders, whatever
 * `bun test` answered. An entry without an anchor is run and answered exactly as
 * before.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { jsonArrayLocations } from './json-lines.js';

export const SLOW_LIST = join('test', 'slow-files.json');
/** The independently measured single-file evidence the slow-list check compares with the list. */
export const SINGLE_FILE_TIMINGS = join('test', 'single-file-timings.json');
export const SLOW_THRESHOLD_SECONDS = 30;
/**
 * The bound that refutes a speed claim, half the entry threshold. GitHub
 * `ubuntu-24.04` runners measured up to 1.70x wall-clock variance on the same
 * commit (runs 45836616258 and 45850759852), and a refutation bound has to keep
 * room for it: SLOW_EXIT_SECONDS * 1.70 stays under SLOW_THRESHOLD_SECONDS, so a
 * file between the two bounds never flips between listed and not slow.
 */
export const SLOW_EXIT_SECONDS = SLOW_THRESHOLD_SECONDS / 2;

export type SlowReason = 'green-slow' | 'waits-timeout' | 'red-defect';

/** One file the blocking run leaves out, with the measure that put it here. */
export interface SlowFile {
  readonly path: string;
  readonly seconds: number;
  readonly reason: SlowReason;
  /**
   * The cases the file holds, when the required slow-test matrix runs it
   * (`scripts/slow-matrix.ts`, the `slow-files` matrix of `.github/workflows/ci.yml`).
   * An entry without it runs only in the nightly slow run or in a named step.
   */
  readonly cases?: number;
  /**
   * The one case the file must always run, named exactly as its `test(...)`
   * names it. An entry that declares an anchor must also declare its `cases`,
   * and the runner fails a run in which the anchor is not exactly one pass.
   */
  readonly anchor?: string;
  readonly result?: 'green' | 'red';
  readonly owner?: string;
  readonly defect?: string;
  readonly replacement?: string;
  readonly exit?: string;
}

export interface SlowList {
  readonly version: number;
  readonly measuredOn: string;
  readonly files: readonly SlowFile[];
}

const USAGE = 'usage: bun scripts/run-tests.ts [--slow] [--dry-run] [--only <path>] [--shard=<i>/<n>] [bun test flags]';

/** Every `*.test.ts` under `test/` at any depth, relative and in code point order. */
export function testFiles(root: string): string[] {
  const found: string[] = [];
  const visit = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name.endsWith('.test.ts')) found.push(relative(root, path).split(sep).join('/'));
    }
  };
  visit(join(root, 'test'));
  return found.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** The slow list, refused when it names a path that is not a test file of this tree. */
export function readSlowList(root: string, all: readonly string[]): SlowList {
  const manifest = resolve(root, SLOW_LIST);
  const fail = (message: string, line = 1): never => {
    console.error(`${manifest}:${line}: ${message}`);
    process.exit(2);
  };
  let source = '';
  let parsed: unknown;
  try {
    source = readFileSync(manifest, 'utf8');
    parsed = JSON.parse(source);
  } catch (error) {
    fail(`cannot read the slow list: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray((parsed as { files?: unknown }).files)) {
    fail('the slow list must be an object with a "files" array');
  }
  const list = parsed as SlowList;
  const lines = jsonArrayLocations(source);
  const known = new Set(all);
  const seen = new Set<string>();
  for (const [index, entry] of list.files.entries()) {
    const line = lines[index]?.entryLine;
    if (entry === null || typeof entry !== 'object' || typeof entry.path !== 'string') fail('every slow entry names a "path"', line);
    if (seen.has(entry.path)) fail(`duplicate slow path ${entry.path}`, line);
    seen.add(entry.path);
    if (!known.has(entry.path)) fail(`${entry.path} is in the slow list, but it is not a test file of this tree`, line);
    if (entry.reason !== 'green-slow' && entry.reason !== 'waits-timeout' && entry.reason !== 'red-defect') fail(`${entry.path} names no reason: green-slow, waits-timeout or red-defect`, line);
    if (entry.cases !== undefined && (!Number.isSafeInteger(entry.cases) || entry.cases < 1)) fail(`${entry.path} names ${String(entry.cases)} cases; a required job proves a positive whole number of them that a shell counts`, line);
    if (entry.anchor !== undefined && (typeof entry.anchor !== 'string' || entry.anchor.trim() === '')) fail(`${entry.path} names no anchor case; an anchor names the one case its file must always run, exactly as its test names it`, line);
    if (entry.anchor !== undefined && entry.cases === undefined) fail(`${entry.path} names an anchor case but no cases; the anchor is checked against the number of cases the entry declares`, line);
  }
  return list;
}

/** The files one mode runs: everything but the slow list, or the slow list alone. */
export function selectFiles(all: readonly string[], slow: SlowList, mode: 'default' | 'slow'): string[] {
  const listed = new Set(slow.files.map((entry) => entry.path));
  return all.filter((path) => listed.has(path) === (mode === 'slow'));
}

/** The hang guard `bun test` runs under when the caller names no bound of its own (madarch-x9a7.5). */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** Whether the caller named a timeout: `--timeout=<ms>` or `--timeout <ms>`. */
export function namesTimeout(forwarded: readonly string[]): boolean {
  return forwarded.some((argument) => argument === '--timeout' || argument.startsWith('--timeout='));
}

/**
 * The arguments `bun test` receives: the chosen files, then whatever the caller
 * forwarded, then the sixty-second hang guard when the caller named no timeout of
 * its own.
 */
export function bunArguments(files: readonly string[], forwarded: readonly string[]): string[] {
  const guard = namesTimeout(forwarded) ? [] : [`--timeout=${DEFAULT_TIMEOUT_MS}`];
  return ['test', ...files.map((path) => `./${path}`), ...forwarded, ...guard];
}

/** The case name one `(pass)` line of bun's report carries, with the duration bun appends to some lines taken off. */
function passName(line: string): string | undefined {
  const marker = '(pass) ';
  if (!line.startsWith(marker)) return undefined;
  return line.slice(marker.length).replace(/\s+\[[0-9]+(?:\.[0-9]+)?m?s\]$/, '');
}

/**
 * The case names bun reported passing for one file of the run, or undefined when
 * the output carries no header line for it. Bun writes `<path>:` once per file
 * and then that file's cases, until the next header or the run's summary; the
 * path is printed without the `./` the runner passes it with, and a case inside a
 * `describe` is printed as `<the suite> > <the case>`.
 */
function reportedPasses(output: string, path: string): string[] | undefined {
  const lines = output.split('\n');
  const start = lines.indexOf(`${path.replace(/^\.\//, '')}:`);
  if (start < 0) return undefined;
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const nextHeader = !line.startsWith('(') && line.endsWith('.test.ts:');
    if (nextHeader || /^\s*[0-9]+ (?:pass|fail)$/.test(line) || line.startsWith('Ran ')) break;
    const name = passName(line);
    if (name !== undefined) names.push(name);
  }
  return names;
}

/**
 * What a run of one anchor-declaring file does not prove: the anchor passing
 * exactly once, and the number of passing cases the entry declares.
 */
function anchorProblems(output: string, entry: SlowFile): string[] {
  const anchor = entry.anchor as string;
  const cases = entry.cases as number;
  const names = reportedPasses(output, entry.path);
  if (names === undefined) return [`printed no ${JSON.stringify(`${entry.path.replace(/^\.\//, '')}:`)} header line, so the run cannot show that this file ran`];
  const problems: string[] = [];
  // A case inside a `describe` is reported as `<the suite> > <the case>`, so the entry names the case itself and the
  // match keeps whatever suite path bun prints in front of it.
  const passes = names.filter((name) => name === anchor || name.endsWith(` > ${anchor}`)).length;
  if (passes !== 1) problems.push(`ran the anchor case ${JSON.stringify(anchor)} ${passes} times as a pass; the slow list requires exactly one, so a skipped, renamed, deleted or failing anchor fails here`);
  if (names.length < cases) problems.push(`ran ${names.length} passing cases; the slow list declares ${cases}, so a case that no longer runs fails here`);
  return problems;
}

function main(): void {
  const argv = process.argv.slice(2);
  // `parseArgs` reads the runner's own flags; every other word — bun's flags, and the words a test file is named by —
  // is forwarded to `bun test` exactly as the caller wrote it. The word comes from `argv` by the token's own index and
  // not from the token: `parseArgs` reads `-t=Smoke` as the short flags `t`, `=`, `S`, `m`, `o`, `k`, `e`, one token
  // each for one written word, and a forwarded token would reach `bun test` as `-S`. One copy per written word, in the
  // order the caller wrote it.
  const { tokens } = parseArgs({
    args: argv,
    options: { slow: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, only: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  let mode: 'default' | 'slow' = 'default';
  let dryRun = false;
  const only: string[] = [];
  const forwarded: string[] = [];
  const written = new Set<number>();
  const forward = (index: number): void => {
    if (written.has(index)) return;
    written.add(index);
    forwarded.push(argv[index]!);
  };
  for (const token of tokens) {
    if (token.kind !== 'option') { forward(token.index); continue; }
    // `--only` names a file and takes a value however it is written, `--only <path>` or `--only=<path>`. The three
    // control words take no value at all: `--dry-run=false` is not a dry run and `--slow=1` is not the slow run, and
    // both go to `bun test` exactly as the caller wrote them, which is what this runner did before `parseArgs`.
    const own = ['slow', 'dry-run', 'only', 'help'].includes(token.name) && (token.inlineValue !== true || token.name === 'only');
    if (!own) { forward(token.index); continue; }
    if (token.name === 'slow') mode = 'slow';
    else if (token.name === 'dry-run') dryRun = true;
    else if (token.name === 'only') {
      if (typeof token.value !== 'string' || token.value.startsWith('--')) {
        console.error('run-tests: --only names one test file, and none was given');
        process.exit(2);
      }
      only.push(token.value);
    } else if (token.name === 'help') {
      console.log(USAGE);
      return;
    }
  }

  const root = process.cwd();
  const timingIndex = forwarded.findIndex(argument => argument === '--timings' || argument.startsWith('--timings='));
  const timingArgument = forwarded[timingIndex];
  const timingPath = timingArgument === '--timings' ? forwarded[timingIndex + 1] : timingArgument?.slice('--timings='.length);
  const singleTimings = resolve(root, SINGLE_FILE_TIMINGS);
  const updateSingle = forwarded.includes('--update-timings') && timingPath !== undefined && resolve(root, timingPath) === singleTimings;
  if (updateSingle && only.length !== 1) {
    console.error(`${singleTimings}:1: single-file timings need exactly one --only; run: scripts/plugin-sandbox-cgroup.sh bun run test --only <path> --timings=${SINGLE_FILE_TIMINGS} --update-timings`);
    process.exit(2);
  }
  const all = testFiles(root);
  const slow = readSlowList(root, all);
  let files = selectFiles(all, slow, mode);
  for (const path of only) {
    if (!files.includes(path)) {
      console.error(`${resolve(root, path)}:1: is not chosen by the ${mode} run`);
      process.exit(2);
    }
  }
  if (only.length > 0) files = files.filter((path) => only.includes(path));
  if (dryRun) {
    console.log(files.join('\n'));
    return;
  }
  if (files.length === 0) {
    console.error(`run-tests: the ${mode} run selects no test file; nothing ran`);
    return;
  }
  let measurement: string | undefined;
  let previous: { files?: Record<string, unknown>; [key: string]: unknown } = {};
  const args = [...forwarded];
  if (updateSingle) {
    if (existsSync(singleTimings)) previous = JSON.parse(readFileSync(singleTimings, 'utf8'));
    measurement = mkdtempSync(join(tmpdir(), 'madarch-single-timings-'));
    const target = join(measurement, 'timings.json');
    if (timingArgument === '--timings') args[timingIndex + 1] = target;
    else args[timingIndex] = `--timings=${target}`;
  }
  const anchored = slow.files.filter((entry) => entry.anchor !== undefined && files.includes(entry.path));
  // Only an anchored run is captured: it is the one whose report the runner reads, and it is printed unchanged. The
  // bound is room for a long file's report, where spawnSync's default of 1 MiB would end a talkative child.
  const result = anchored.length === 0
    ? spawnSync('bun', bunArguments(files, args), { cwd: root, stdio: 'inherit', env: process.env })
    : spawnSync('bun', bunArguments(files, args), { cwd: root, stdio: ['inherit', 'pipe', 'pipe'], env: process.env, maxBuffer: 16 * 1024 * 1024 });
  const reported = anchored.length === 0 ? '' : `${result.stdout?.toString() ?? ''}${result.stderr?.toString() ?? ''}`;
  if (anchored.length > 0) {
    const out = result.stdout?.toString() ?? '';
    const errors = result.stderr?.toString() ?? '';
    if (out !== '') process.stdout.write(out);
    if (errors !== '') process.stderr.write(errors);
  }
  if (measurement !== undefined) {
    try {
      if (result.status === 0) {
        const measured = JSON.parse(readFileSync(join(measurement, 'timings.json'), 'utf8'));
        const path = only[0]!;
        writeFileSync(singleTimings, JSON.stringify({ ...previous, ...measured, files: { ...previous.files, [path]: measured.files[path] } }, null, 2) + '\n');
      }
    } finally {
      rmSync(measurement, { recursive: true, force: true });
    }
  }
  if (result.error !== undefined) {
    console.error(`${import.meta.path}:1: bun test did not start: ${result.error.message}`);
    process.exit(2);
  }
  let anchorFailed = false;
  for (const entry of anchored) {
    for (const problem of anchorProblems(reported, entry)) {
      anchorFailed = true;
      console.error(`::error file=${entry.path},line=1::${entry.path} ${problem}`);
    }
  }
  if (anchorFailed) process.exit(1);
  process.exit(result.status ?? 1);
}

if (import.meta.main) main();
