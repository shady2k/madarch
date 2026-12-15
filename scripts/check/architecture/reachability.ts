/**
 * No code and no export unreachable from the declared entry points (decision 0033,
 * item 4): knip, in two passes.
 *
 * The **production** pass (`knip.production.json`) declares only what a user runs —
 * the binary's entry (`scripts/madarch.ts`) and the wiki app (`index.html`,
 * `main.tsx`) — and runs knip with `--production`. Tests and scripts are not
 * production entries: a module or an export they alone reach is dead in the
 * product, and this rule reports it. The pass's project is every module, so what
 * it finds is what no production entry reaches.
 *
 * The **non-production** pass (`knip.json`) declares the tests, the test helpers
 * and the scripts, and asks knip only for unused files. It is what keeps a test
 * helper or a script itself from being reported as an unused file: a file this
 * pass reaches is not the production pass's to report. A file it does not reach
 * is dead wherever it lies, and is reported too. It never makes a module under
 * `src/` or `wiki/app/src/` live: code there must be reachable from the
 * production entries, and a test that reaches it does not keep it.
 *
 * knip is run as the program it is, in its own process, and gives its report as
 * JSON: its own resolver knows TypeScript, and its process boundary is the report
 * it prints. It reports a name and the line it is exported on; a finding about a
 * whole file is reported at the file's first line.
 */
import { join, resolve } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { orderedViolations, type ArchitectureViolation } from './violation.js';

/** The entry points and project of the production pass. */
const PRODUCTION_CONFIG = 'knip.production.json';

/** The entry points and project of the non-production pass: tests, test helpers and scripts. */
const NON_PRODUCTION_CONFIG = 'knip.json';

/** The issue kinds the reachability rule reads: unreachable files, exports, types and their members. */
const REACHABILITY_ISSUES = ['files', 'exports', 'nsExports', 'types', 'nsTypes', 'enumMembers'] as const;

interface KnipNamedIssue {
  readonly name: string;
  readonly line?: number;
}

interface KnipFileIssues {
  readonly file: string;
  readonly files?: readonly KnipNamedIssue[];
  readonly exports?: readonly KnipNamedIssue[];
  readonly nsExports?: readonly KnipNamedIssue[];
  readonly types?: readonly KnipNamedIssue[];
  readonly nsTypes?: readonly KnipNamedIssue[];
  readonly enumMembers?: readonly KnipNamedIssue[];
}

/** Where knip's own program lives in this repository's dependencies. */
function knipProgram(): string {
  const entry = fileURLToPath(import.meta.resolve('knip'));
  const program = resolve(entry, '../../bin/knip.js');
  if (!existsSync(program)) {
    throw new Error(`${program}:1: knip's program is not where its package entry says; run bun install`);
  }
  return program;
}

/** A path as knip writes it on this machine, with forward slashes. */
function normalize(path: string): string {
  return path.split('\\').join('/');
}

/**
 * Runs one knip pass over the repository and answers its issues. A configuration
 * that is missing is refused by name rather than read as a project with no
 * entries (which would report every module); a run that prints no JSON report is
 * refused with what knip said.
 */
async function knipReport(root: string, configName: string, options: { readonly production: boolean; readonly include: readonly string[] }): Promise<readonly KnipFileIssues[]> {
  const config = resolve(root, configName);
  if (!existsSync(config)) {
    throw new Error(`${config}:1: the reachability check reads its entry points from ${configName}, and this repository has none`);
  }
  const program = Bun.spawn(
    [process.execPath, knipProgram(), '--reporter', 'json', '--config', config, '--include', options.include.join(','), ...(options.production ? ['--production'] : [])],
    { cwd: root, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' },
  );
  const [output, errors, exitCode] = await Promise.all([
    new Response(program.stdout).text(),
    new Response(program.stderr).text(),
    program.exited,
  ]);
  let report: { readonly issues?: readonly KnipFileIssues[] };
  try {
    report = JSON.parse(output) as { issues?: readonly KnipFileIssues[] };
  } catch (error) {
    throw new Error(`${config}:1: knip exited ${exitCode} without a JSON report (${(error as Error).message}); what it said: ${errors.trim().split('\n').slice(-5).join(' | ')}`);
  }
  return report.issues ?? [];
}

/**
 * Whether a path is one of the product's modules: the code this rule holds to production reachability. The plugins are the
 * product's code as much as `src/` is (ALX-3183, review finding 4): a plugin module or export only a test reaches is dead in
 * the product, and a plugin file the production pass finds unreachable is a finding, not a helper's private business.
 */
function inProduct(file: string): boolean {
  return file.startsWith('src/') || file.startsWith('wiki/app/src/') || file.startsWith('plugins/');
}

/**
 * The entry points the plugins' own manifests declare (`plugins/<name>/plugin.json`, its `entry`): one per plugin, the file
 * the host starts. They are the only plugin entries knip may declare (ALX-3183, review finding 3): a hand-written glob made
 * a helper an entry too (knip skips the export checks of an entry's own file), and a manifest that moves its entry to another
 * file would leave the old file an entry and lose the real one.
 */
export function pluginEntriesOf(root: string): Map<string, string> {
  const entries = new Map<string, string>();
  const folder = resolve(root, 'plugins');
  if (!existsSync(folder)) return entries;
  for (const name of readdirSync(folder, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    const manifestPath = join(folder, name.name, 'plugin.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { readonly entry?: unknown };
    if (typeof manifest.entry !== 'string' || manifest.entry === '') {
      entries.set(`plugins/${name.name}/plugin.json`, '');
    } else {
      entries.set(`plugins/${name.name}/plugin.json`, `plugins/${name.name}/${manifest.entry}`);
    }
  }
  return entries;
}

/** The plugin entries one knip configuration declares, as written beside the repository's root. */
function configuredPluginEntries(root: string, configName: string): string[] {
  const config = JSON.parse(readFileSync(resolve(root, configName), 'utf8')) as { readonly entry?: unknown };
  const entries = Array.isArray(config.entry) ? config.entry.filter((one): one is string => typeof one === 'string') : [];
  // A knip entry may be marked as production code with a trailing `!`; the path is what binds it to a manifest.
  return entries.filter((one) => one.startsWith('plugins/')).map((one) => one.replace(/!$/u, ''));
}

/**
 * The plugin entries both knip configurations declare, held to the manifests (ALX-3183, review finding 3). A manifest entry
 * missing from a configuration, an entry the manifest does not declare, and a plugin whose manifest names no entry are each a
 * finding at the file that must change.
 */
export function pluginEntryViolations(root: string): ArchitectureViolation[] {
  const manifests = pluginEntriesOf(root);
  const violations: ArchitectureViolation[] = [];
  for (const [manifest, entry] of manifests) {
    if (entry === '') violations.push({ rule: 'no-unreachable-code', file: manifest, line: 1, symbol: "the plugin's manifest names no entry, and every plugin's entry point is the file its plugin.json declares" });
  }
  const declared = [...manifests.values()].filter((entry) => entry !== '').sort();
  for (const configName of [PRODUCTION_CONFIG, NON_PRODUCTION_CONFIG]) {
    if (!existsSync(resolve(root, configName))) continue;
    const configured = configuredPluginEntries(root, configName);
    for (const entry of declared) {
      if (!configured.includes(entry)) {
        violations.push({ rule: 'no-unreachable-code', file: configName, line: 1, symbol: `the plugin entry ${entry} is no entry of ${configName}, and a plugin's plugin.json names it as the file the host starts` });
      }
    }
    for (const entry of configured) {
      if (!declared.includes(entry)) {
        violations.push({ rule: 'no-unreachable-code', file: configName, line: 1, symbol: `the plugin entry ${entry} is declared by ${configName} and no plugin's plugin.json names it: a helper is no entry point` });
      }
    }
  }
  return orderedViolations(violations);
}

/** Whether a path is a test or story file: the non-production pass's own, wherever it stands. */
function isTestFile(file: string): boolean {
  return file.startsWith('test/') || file.startsWith('wiki/app/test/') || /\.(?:test|spec|stories)\.(?:[cm]?[jt]sx?)$/.test(file);
}

/**
 * Every module and export no declared entry reaches. The production pass names
 * what the product's entries do not reach; the non-production pass says which
 * test files and scripts are alive, so those files are not reported as unused.
 */
export async function unreachableViolations(root: string): Promise<ArchitectureViolation[]> {
  // The manifests bind the plugin entries first: a configuration that names another file is refused before knip runs, so the
  // report it would print says nothing about the product's real entry points.
  const unbinding = pluginEntryViolations(root);
  if (unbinding.length > 0) return unbinding;
  const production = await knipReport(root, PRODUCTION_CONFIG, { production: true, include: REACHABILITY_ISSUES });
  const nonProduction = await knipReport(root, NON_PRODUCTION_CONFIG, { production: false, include: ['files'] });
  const deadOutsideProduct = new Set<string>();
  for (const issues of nonProduction) {
    for (const unused of issues.files ?? []) {
      const name = normalize(unused.name);
      if (!inProduct(name)) deadOutsideProduct.add(name);
    }
  }
  const violations: ArchitectureViolation[] = [];
  for (const issues of production) {
    const file = normalize(issues.file);
    const product = inProduct(file);
    const test = isTestFile(file);
    // A test file under the product is the non-production pass's: when that pass reaches it, it is alive.
    const productTestAlive = product && test && !deadOutsideProduct.has(file);
    for (const unreachable of issues.files ?? []) {
      const name = normalize(unreachable.name);
      if (product) {
        if (productTestAlive && name === file) continue;
        violations.push({ rule: 'no-unreachable-code', file: name, line: 1, symbol: null });
      } else if (deadOutsideProduct.has(name)) {
        violations.push({ rule: 'no-unreachable-code', file: name, line: 1, symbol: null });
      }
    }
    if (!product || productTestAlive) continue;
    for (const kind of ['exports', 'nsExports', 'types', 'nsTypes', 'enumMembers'] as const) {
      for (const symbol of issues[kind] ?? []) {
        violations.push({ rule: 'no-unreachable-code', file, line: symbol.line ?? 1, symbol: symbol.name });
      }
    }
  }
  return unique(orderedViolations(violations));
}

/** One name exported twice in a module is one export: the finding is kept on the first line it is written on. */
function unique(violations: readonly ArchitectureViolation[]): ArchitectureViolation[] {
  const byIdentity = new Map<string, ArchitectureViolation>();
  for (const violation of violations) {
    const identity = `${violation.file}\u0000${violation.symbol ?? ''}`;
    const held = byIdentity.get(identity);
    if (held === undefined || violation.line < held.line) byIdentity.set(identity, violation);
  }
  return orderedViolations([...byIdentity.values()]);
}
