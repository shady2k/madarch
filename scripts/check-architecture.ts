#!/usr/bin/env bun
/**
 * The architecture check as a command (decision 0033, item 4): `bun run check` runs it,
 * and so does CI.
 *
 *   bun scripts/check-architecture.ts                      the rules against the list
 *   bun scripts/check-architecture.ts --update             write the list of what the rules find now
  bun scripts/check-architecture.ts --update-import-cycles   write the edges the import graph cycles over now
 *   bun scripts/check-architecture.ts --rules one-fill-entry[,graph-single-writer]   some rules only
 *   bun scripts/check-architecture.ts --base-guard [--base <rev>]   the list only shrinks, and the drawing names only grow by the owner's decision (CI)
 *   bun scripts/check-architecture.ts --run-bindings        run every case the surface rules are bound to
 *
 * Every failure names the rule, the file's full path and the line, one problem per
 * line, and the command exits 1. A run that finds exactly what the list holds exits 0.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  architectureCheck,
  architectureCheckPasses,
  architectureProblemLines,
  countsByRule,
  renderViolationListOf,
  VIOLATION_LIST,
} from './check/architecture/check.js';
import { baseGuard, baseGuardProblemLines } from './check/architecture/base-guard.js';
import { cycleEdgesOf, IMPORT_CYCLE_LIST, renderCycleList } from './check/architecture/import-cycles.js';
import { nameGuard, nameGuardPasses, nameGuardProblemLines, nameGuardSummary } from './check/architecture/name-guard.js';
import { bindingCommands, repositoryBindings } from './check/architecture/bindings.js';
import { ARCHITECTURE_RULES, type ArchitectureRule } from './check/architecture/violation.js';

interface Options {
  readonly update: boolean;
  readonly updateImportCycles: boolean;
  readonly baseGuardOnly: boolean;
  readonly base: string | undefined;
  readonly rules: readonly ArchitectureRule[];
  readonly runBindings: boolean;
  readonly help: boolean;
}

const USAGE = [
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
  `the rules: ${ARCHITECTURE_RULES.join(', ')}`,
].join('\n');

function fail(message: string): never {
  const script = resolve(process.argv[1] ?? 'scripts/check-architecture.ts');
  console.error(`${script}:1: ${message}`);
  process.exit(2);
}

/** The flags this command takes, read by `node:util`'s `parseArgs`; the words below stay its own. */
const FLAGS = {
  update: { type: 'boolean' },
  'update-import-cycles': { type: 'boolean' },
  'base-guard': { type: 'boolean' },
  'run-bindings': { type: 'boolean' },
  base: { type: 'string' },
  rules: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

function parse(argv: readonly string[]): Options {
  let update = false;
  let updateImportCycles = false;
  let baseGuardOnly = false;
  let runBindings = false;
  let base: string | undefined;
  let rules: readonly ArchitectureRule[] = ARCHITECTURE_RULES;
  let help = false;
  // The tokens come in the order the caller wrote them, and an option the command does not know is still one token
  // rather than a positional: the refusal below names it the way the caller wrote it.
  const { tokens } = parseArgs({ args: [...argv], options: FLAGS, allowPositionals: true, strict: false, tokens: true });
  for (const token of tokens) {
    if (token.kind === 'positional') fail(`the argument ${JSON.stringify(token.value)} is not one this command knows; --help lists them`);
    // The refusal names the word the caller wrote, `--typo=value` whole: a token carries the option's name, not the word.
    if (!(token.kind === 'option' && token.name in FLAGS)) fail(`the argument ${JSON.stringify(argv[token.index])} is not one this command knows; --help lists them`);
    const value = typeof token.value === 'string' ? token.value : undefined;
    if (token.name === 'update') update = true;
    else if (token.name === 'update-import-cycles') updateImportCycles = true;
    else if (token.name === 'base-guard') baseGuardOnly = true;
    else if (token.name === 'run-bindings') runBindings = true;
    else if (token.name === 'help') help = true;
    else if (token.name === 'base') {
      if (value === undefined) fail('--base names the commit the guard compares against, and none was given');
      base = value;
    } else if (token.name === 'rules') {
      if (value === undefined) fail(`--rules names the rules to run (${ARCHITECTURE_RULES.join(', ')}), and none was given`);
      rules = value.split(',').map((name) => {
        const trimmed = name.trim() as ArchitectureRule;
        if (!ARCHITECTURE_RULES.includes(trimmed)) fail(`--rules names ${JSON.stringify(name)}, which is not one of ${ARCHITECTURE_RULES.join(', ')}`);
        return trimmed;
      });
    }
  }
  return { update, updateImportCycles, baseGuardOnly, runBindings, base, rules, help };
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parse(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (options.updateImportCycles) {
    // Its own command, never a side effect of --update: the list only shrinks by hand, and a command that rewrote it
    // while paying off debt would accept a new cycle without anyone reading the edge it added. CI's base guard reads
    // the same list against the merge base, so a rewrite here never accepts a cycle the base did not hold.
    const path = resolve(IMPORT_CYCLE_LIST);
    const edges = await cycleEdgesOf(resolve('.'));
    writeFileSync(path, renderCycleList(edges));
    console.log(`${IMPORT_CYCLE_LIST}: ${edges.length} edges written`);
    return 0;
  }
  if (options.runBindings) {
    // The drift check of `bun run check` proves a bound case is one the suite runs; this runs it, one case at a time,
    // so a reader of a release has the case's own pass rather than the argument that it must pass.
    const file = repositoryBindings();
    if (file.refusal !== undefined) {
      console.log(file.refusal);
      return 1;
    }
    let failed = 0;
    for (const command of bindingCommands(file)) {
      console.log(`binding ${command.rule}: ${command.argv.slice(2).join(' ')}`);
      const result = Bun.spawnSync({
        cmd: [...command.argv], cwd: resolve('.'), stdout: 'pipe', stderr: 'pipe',
        env: { ...process.env, NO_COLOR: '1' },
      });
      const output = result.stderr.toString();
      process.stdout.write(result.stdout);
      process.stderr.write(output);
      const passed = output.split('\n').filter(line => line.startsWith('(pass) '));
      // Bun can exit 0 when the name pattern selects a conditionally skipped case.
      if (result.exitCode !== 0 || passed.length !== 1 || !passed[0]?.startsWith(`(pass) ${command.name} [`)) {
        console.error(`${resolve(command.file)}:1: ${command.rule}: expected one passing case named ${JSON.stringify(command.name)}`);
        failed += 1;
      }
    }
    console.log(`bindings: ${file.rules.length} case${file.rules.length === 1 ? '' : 's'}, ${failed} failed`);
    return failed === 0 ? 0 : 1;
  }
  if (options.baseGuardOnly) {
    const base = options.base;
    const report = baseGuard(base === undefined ? {} : { base });
    // The drawing names a page may use (ALX-2784, PR B): the components a template names, the renderers a diagram opens on,
    // the renderer ids the app offers and the modules that render one. A name the branch leaves out passes; a name it adds
    // needs the owner's decision, which names that entry and its type.
    const names = nameGuard({ ...(report.base === null ? {} : { base: report.base }) });
    const problems = [...baseGuardProblemLines(report), ...nameGuardProblemLines(names)];
    for (const line of problems) console.log(line);
    if (problems.length > 0) return 1;
    console.log(`architecture: the list gained no entry since ${report.base}${report.baseHasList ? '' : ' (which holds no list)'}`);
    console.log(`architecture: the import-cycle list gained no edge since ${report.base}${report.baseHasCycleList ? '' : ' (which holds no list)'}`);
    console.log(nameGuardSummary(names));
    return 0;
  }
  const report = await architectureCheck({ rules: options.rules });
  if (options.update) {
    const before = new Set(report.listed.map((entry) => `${entry.rule}\u0000${entry.file}\u0000${entry.symbol ?? ''}`));
    writeFileSync(report.listPath, renderViolationListOf(report));
    const after = new Set(report.found.map((entry) => `${entry.rule}\u0000${entry.file}\u0000${entry.symbol ?? ''}`));
    const joined = [...after].filter((entry) => !before.has(entry)).length;
    const left = [...before].filter((entry) => !after.has(entry)).length;
    console.log(`${VIOLATION_LIST}: ${after.size} violations written (${joined} joined, ${left} left)`);
    return 0;
  }
  const counts = countsByRule(report.found);
  const summary = ARCHITECTURE_RULES.filter((rule) => options.rules.includes(rule))
    .map((rule) => `${rule} ${counts.get(rule) ?? 0}`)
    .join(', ');
  const problems = architectureProblemLines(report);
  for (const problem of problems) console.log(problem);
  console.log(
    `architecture: ${report.found.length} violations found (${summary}); ${report.listed.length} listed in ${VIOLATION_LIST}${problems.length === 0 ? '' : `, ${problems.length} problem${problems.length === 1 ? '' : 's'}`}`,
  );
  return architectureCheckPasses(report) ? 0 : 1;
}

process.exit(await main(process.argv.slice(2)));
