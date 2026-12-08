/**
 * The architecture check (decision 0033, item 4): the four rules, run over the
 * repository, held against the list of violations the project has accepted.
 *
 * `bun run check` runs it (scripts/check-architecture.ts), and so CI. It fails when a
 * rule finds a violation the list does not hold, when the list holds one no rule
 * finds any more, and when the list holds one twice; it passes when the two sides
 * are the same violations. Where a failure is about a violation, the message names
 * the rule, the module's full path and the line the violation is on, so a reader
 * goes from the message to the import.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dependencyRuleViolations } from './dependency-rules.js';
import { fillEntryViolations } from './fill-entry.js';
import { IMPORT_CYCLE_LIST, importCycleViolations } from './import-cycles.js';
import { manifestBindingViolations } from './manifest-binding.js';
import { graphWriteViolations } from './graph-writes.js';
import { schemaPreparationViolations } from './schema-preparation.js';
import { starterDataViolations } from './starter-data.js';
import { testFileImportViolations } from './test-file-imports.js';
import { productFileReaderViolations } from './product-file-readers.js';
import { deadHttpViolations, kindNameViolations, routeViolations, singleHttpServerViolations, RULE_FOLDERS } from './read-surfaces.js';
import {
  appGraphReadViolations,
  cataloguePointerViolations,
  commandListViolations,
  extractionViolations,
  i18nViolations,
  ioSpansViolations,
  mcpRegistryViolations,
  productDataViolations,
  regexViolations,
  routeAliasViolations,
  stateMachineViolations,
  uiKitViolations,
  tableSourceViolations,
} from './gates.js';
import { unreachableViolations } from './reachability.js';
import { moduleSet, repositoryRoot } from './sources.js';
import {
  ARCHITECTURE_RULES,
  NO_BASELINE_RULES,
  compareViolationLists,
  orderedViolations,
  readViolationList,
  renderViolationList,
  type ArchitectureRule,
  type ArchitectureViolation,
  type ListedViolation,
  type ViolationListComparison,
} from './violation.js';

/** The file the accepted violations are written in, as a path from the repository root. */
export const VIOLATION_LIST = '.architecture/violations.json';

export interface ArchitectureCheckOptions {
  /** The repository to check; the checkout this module belongs to unless a fixture is checked. */
  readonly root?: string;
  /** The rules to run; all of them unless the caller asks for some (a test of one rule, or a quick run). */
  readonly rules?: readonly ArchitectureRule[];
}

export interface ArchitectureReport {
  readonly root: string;
  readonly rules: readonly ArchitectureRule[];
  /** The list's path, absolute. */
  readonly listPath: string;
  /** The list as read, the rule-named entries of it the run compares against. */
  readonly listed: readonly ListedViolation[];
  /** The listed entries of a rule that takes no baseline: dead code is fixed, never written down. */
  readonly noBaseline: readonly ListedViolation[];
  /** The list's own bytes, for reporting an entry on the line it is written on. */
  readonly listText: string;
  /** Every violation the rules found, in code point order. */
  readonly found: readonly ArchitectureViolation[];
  readonly comparison: ViolationListComparison;
  /** What is wrong with the list file itself, when it could not be read. */
  readonly refusal: string | null;
}

/** Runs the rules named over the repository named and compares them with the list. */
export async function architectureCheck(options: ArchitectureCheckOptions = {}): Promise<ArchitectureReport> {
  const root = resolve(options.root ?? repositoryRoot());
  const rules = options.rules ?? ARCHITECTURE_RULES;
  const listPath = resolve(root, VIOLATION_LIST);
  const found: ArchitectureViolation[] = [];
  if (rules.includes('graph-single-writer') || rules.includes('no-retired-surfaces') || rules.includes('read-no-judgements') || rules.includes('sql-only-in-storage-layer') ||
      rules.includes('http-no-storage-owner') || rules.includes('storage-no-stage-registration')) {
    found.push(...(await dependencyRuleViolations(root, rules)));
  }
  if (rules.includes('import-cycles')) found.push(...(await importCycleViolations(root)));
  if (rules.includes('no-test-file-imports')) found.push(...testFileImportViolations(root));
  if (rules.includes('one-fill-entry')) found.push(...fillEntryViolations(root));
  if (rules.includes('one-mcp-registry')) found.push(...mcpRegistryViolations(root));
  if (rules.includes('one-manifest-binding')) found.push(...manifestBindingViolations(root));
  if (rules.includes('graph-writes-in-writer')) found.push(...graphWriteViolations(root));
  if (rules.includes('no-unreachable-code')) found.push(...(await unreachableViolations(root)));
  if (rules.includes('schema-preparation-only')) found.push(...await schemaPreparationViolations(root));
  if (rules.includes('starter-data-when-copying')) found.push(...starterDataViolations(root));
  if (rules.includes('product-file-readers')) found.push(...productFileReaderViolations(root));
  if (rules.includes('graphql-only-reads')) found.push(...routeViolations(root));
  if (rules.includes('no-dead-http-routes')) found.push(...deadHttpViolations(root));
  if (rules.includes('single-http-server')) found.push(...singleHttpServerViolations(root));
  if (rules.includes('no-kind-names')) found.push(...kindNameViolations(root, moduleSet(root, RULE_FOLDERS)));
  if (rules.includes('no-product-data')) found.push(...productDataViolations(root));
  if (rules.includes('no-regex')) found.push(...regexViolations(root));
  if (rules.includes('one-table-source')) found.push(...await tableSourceViolations(root));
  if (rules.includes('catalogue-pointers')) found.push(...cataloguePointerViolations(root));
  if (rules.includes('extraction-boundary')) found.push(...extractionViolations(root));
  if (rules.includes('one-command-list')) found.push(...commandListViolations(root));
  if (rules.includes('route-aliases')) found.push(...routeAliasViolations(root));
  if (rules.includes('app-graph-reads')) found.push(...appGraphReadViolations(root));
  if (rules.includes('io-spans')) found.push(...ioSpansViolations(root));
  if (rules.includes('one-state-machine')) found.push(...await stateMachineViolations(root));
  if (rules.includes('ui-kit-only')) found.push(...uiKitViolations(root));
  if (rules.includes('i18n-text')) found.push(...i18nViolations(root));
  const located = orderedViolations(found);
  if (!existsSync(listPath)) {
    return {
      root,
      rules,
      listPath,
      listed: [],
      noBaseline: [],
      listText: '',
      found: located,
      comparison: { unlisted: located, stale: [], duplicated: [] },
      refusal: `${listPath}:1: the list of accepted violations is missing; write it with bun scripts/check-architecture.ts --update`,
    };
  }
  const listText = readFileSync(listPath, 'utf8');
  const read = readViolationList(listText, listPath);
  if (!read.ok) {
    return {
      root,
      rules,
      listPath,
      listed: [],
      noBaseline: [],
      listText,
      found: located,
      comparison: { unlisted: located, stale: [], duplicated: [] },
      refusal: `${read.refusal.file}:1: ${read.refusal.message}`,
    };
  }
  const listed = read.violations.filter((entry) => rules.includes(entry.rule));
  const noBaseline = listed.filter((entry) => NO_BASELINE_RULES.includes(entry.rule));
  return { root, rules, listPath, listed, noBaseline, listText, found: located, comparison: compareViolationLists(located, listed), refusal: null };
}

/** True when the check has nothing to report: the two sides hold the same violations. */
export function architectureCheckPasses(report: ArchitectureReport): boolean {
  return (
    report.refusal === null &&
    report.noBaseline.length === 0 &&
    report.comparison.unlisted.length === 0 &&
    report.comparison.stale.length === 0 &&
    report.comparison.duplicated.length === 0
  );
}

/**
 * What the check has to say, one problem per line: a violation the list does not
 * hold, an entry the rules no longer find, an entry written twice, and what the rules
 * found in all.
 */
export function architectureProblemLines(report: ArchitectureReport): string[] {
  const lines: string[] = [];
  if (report.refusal !== null) lines.push(report.refusal);
  const listText = report.listText;
  for (const entry of report.noBaseline) {
    lines.push(
      `${report.listPath}:${lineOfListedEntry(listText, entry)}: ${entry.rule}: ${entry.file}: ${entry.symbol ?? 'the file itself'} is listed, and ${entry.rule} takes no baseline: violations are fixed, never written into ${VIOLATION_LIST}`,
    );
  }
  for (const violation of report.comparison.unlisted) {
    lines.push(
      `${absolute(report.root, violation.file)}:${violation.line}: ${violation.rule}: ${describe(violation)}; ${NO_BASELINE_RULES.includes(violation.rule) ? `${violation.rule} takes no baseline — fix the violation` : `${VIOLATION_LIST} does not list it, and a violation that is not written down is a new one — fix it, or list it in a commit that carries the owner's decision`}`,
    );
  }
  for (const entry of report.comparison.duplicated) {
    lines.push(
      `${report.listPath}:${lineOfListedEntry(listText, entry)}: ${entry.rule}: ${entry.file}: ${entry.symbol ?? 'the file itself'} is listed more than once; ${VIOLATION_LIST} holds each violation once`,
    );
  }
  for (const entry of report.comparison.stale) {
    lines.push(
      `${report.listPath}:${lineOfListedEntry(listText, entry)}: ${entry.rule}: ${entry.file}: ${entry.symbol ?? 'the file itself'} is listed and no rule finds it any more; ${VIOLATION_LIST} only shrinks, so the entry goes in the same change that fixed it`,
    );
  }
  return lines;
}

/**
 * The bytes ${VIOLATION_LIST} holds for the violations the rules find now: the same
 * choices of order and shape the list was written with.
 */
export function renderViolationListOf(report: ArchitectureReport): string {
  return renderViolationList(
    report.found
      .filter((violation) => !NO_BASELINE_RULES.includes(violation.rule))
      .map((violation) => ({ rule: violation.rule, file: violation.file, symbol: violation.symbol })),
  );
}

/** How many violations the run found per rule, for the summary a check prints. */
export function countsByRule(violations: readonly ArchitectureViolation[]): ReadonlyMap<ArchitectureRule, number> {
  const counts = new Map<ArchitectureRule, number>();
  for (const rule of ARCHITECTURE_RULES) counts.set(rule, 0);
  for (const violation of violations) counts.set(violation.rule, (counts.get(violation.rule) ?? 0) + 1);
  return counts;
}

/** What one violation is, in the words of its rule. */
function describe(violation: ArchitectureViolation): string {
  switch (violation.rule) {
    case 'schema-preparation-only':
      return `${violation.file} reaches schema preparation (${violation.symbol}): only the store preparation boundary may change a schema, and runtime consumers may not import it`;
    case 'read-no-judgements':
      return `${violation.file} imports writer judgement code ${violation.symbol}: readers apply only the per-stream and newest rules of decision 0039 item 25; disputes and assertion selection belong to write time`;
    case 'import-cycles':
      if (violation.file === IMPORT_CYCLE_LIST && violation.symbol?.startsWith(`${IMPORT_CYCLE_LIST}:`) === true) return violation.symbol;
      return violation.file === IMPORT_CYCLE_LIST
        ? `${IMPORT_CYCLE_LIST} holds ${violation.symbol}, and no runtime cycle holds that edge any more: the list only shrinks, so an entry goes in the same change that broke its cycle`
        : `${violation.file} imports ${violation.symbol ?? 'a module'}, and the two stand inside one cycle that ${IMPORT_CYCLE_LIST} does not hold: break the edge — the list of accepted cycle edges only shrinks, and CI's base guard refuses the edge that would grow it`;
    case 'graph-single-writer':
      return `${violation.file} imports the graph's publication API ${violation.symbol}, which only the graph store (src/graph) and the storage layer (src/adapters) may import — every other module drafts and has its draft published`;
    case 'graph-writes-in-writer':
      return `${violation.file} writes the graph table ${violation.symbol ?? 'row'} itself, and the one writer of the graph is src/graph/write.ts: a module drafts and has its draft published`;
    case 'no-retired-surfaces':
      return `${violation.file} imports ${violation.symbol}, which is a retired surface (src/extract, src/history or src/query): the work that replaced it is the fill's record passes`;
    case 'sql-only-in-storage-layer':
      return `${violation.file} imports ${whatCarriesTheConnection(violation.symbol)}, and only the graph store (src/graph) and the storage layer (src/adapters) hold a connection or run a query — every other module asks a store`;
    case 'one-manifest-binding':
      return `${violation.file} takes the manifest publication's binding (${violation.symbol ?? '?'}), and only src/graph/manifest-publication.ts states the catalogue's declarations: a second source of them is a second publication`;
    case 'one-fill-entry': {
      const [module = '', name = '*'] = (violation.symbol ?? '').split(':');
      const whole = name === '*' ? 'the runner module as a whole' : `the fill runner ${name}`;
      return `${violation.file} imports ${whole} of ${module}, and only the orchestrator host (src/fill/orchestrator-host.ts) starts a fill`;
    }
    case 'starter-data-when-copying':
      return `${violation.file} imports the starter set ${violation.symbol}, and only src/product/draft.ts (what \`madarch init\` runs) copies the starter set into a product: the engine reads the product's own catalogue, templates and loop kinds, and a file it lacks is a problem naming that file`;
    case 'product-file-readers':
      return `${violation.file} reads or interprets product-file text through ${violation.symbol}: only src/plugin and src/product/manifest.ts may read product meaning`;
    case 'no-unreachable-code':
      // A plugin's entry points come from its own manifest (ALX-3183, review finding 3): that binding speaks for itself.
      if (violation.symbol !== null && (violation.symbol.startsWith('the plugin entry ') || violation.symbol.startsWith("the plugin's manifest"))) return violation.symbol;
      return violation.symbol === null
        ? `the module is unreachable from every declared entry point of knip.json`
        : `the export ${violation.symbol} is unreachable from every declared entry point of knip.json`;
    case 'graphql-only-reads': {
      const named = violation.symbol ?? '?';
      if (named.includes(' on the products home')) {
        return `${violation.file} registers ${named}, and the products home answers only the addresses this check keeps (ALLOWED_HOME_ROUTES): a new home address, a mounted child app or a registration that cannot be read is not a pass, so add it there in the same commit`;
      }
      if (named.endsWith(': not a literal path') || named.endsWith(': not a literal method')) {
        return `${violation.file} registers the route ${named}, and a route this check cannot read is not a pass: name its path and method as literals, or add them to the routes section 8 keeps`;
      }
      return `${violation.file} answers the route ${named}, and section 8 keeps no such read: pages, catalogue, search, statements, neighborhoods, views and documents are read through /graphql`;
    }
    case 'no-dead-http-routes':
      return `${violation.file} has an unregistered address or retired route: ${violation.symbol ?? '?'}`;
    case 'single-http-server':
      return `${violation.file} starts an unapproved HTTP server: ${violation.symbol ?? '?'}`;
    case 'no-kind-names':
      return `${violation.file} names the kind ${violation.symbol ?? '?'}, and the server's page and API layer name no kind: the kinds are the product's catalogue`;
    case 'no-product-data':
      return `${violation.file} spells ${JSON.stringify(violation.symbol ?? '?')}, a kind id, kind name or field name the starter catalogue declares, and the engine holds no product data: the catalogue is the product's, read from its own files`;
    case 'no-regex':
      return `${violation.file} parses text with the regular expression ${violation.symbol ?? '?'}, and the engine parses with a syntax tree, never with a pattern`;
    case 'no-test-file-imports': {
      const chain = violation.symbol ?? '?';
      const paths = chain.split(' → ');
      const target = (paths[paths.length - 1] ?? '?').slice(0, (paths[paths.length - 1] ?? '?').lastIndexOf(':'));
      if (paths.length === 2) return `${violation.file} imports the test file ${target}, and bun registers every case it reaches: test code two files share is a helper module, not a *.test.ts`;
      const helpers = paths.slice(1, -1).map((step) => step.slice(0, step.lastIndexOf(':'))).join(', ');
      return `${violation.file} imports the test file ${target} through ${helpers} (${chain}), and bun registers every case it reaches: test code two files share is a helper module, not a *.test.ts`;
    }
    case 'one-table-source':
      return `${violation.file} creates the table ${violation.symbol ?? '?'}, and only the graph core's installation and the generator from the manifest make a table: everything else is a vertex or an edge`;
    case 'catalogue-pointers':
      return `${violation.file} declares the field ${violation.symbol ?? '?'} as a reference or a free json value, and a pointer is an edge and structured data is a kind: the catalogue declares neither`;
    case 'extraction-boundary':
      return `${violation.file} reaches ${violation.symbol ?? '?'}, and only the plugin host and the named infrastructure modules read files or start processes: extraction is a plugin's`;
    case 'one-mcp-registry':
      return `${violation.file} supplies ${violation.symbol ?? 'an MCP surface'} outside the approved registry binding. Define tools and instructions in src/mcp/registry.ts and serve its profile through the shared adapter`;
    case 'one-command-list':
      return violation.symbol?.startsWith('declared ') === true
        ? `${violation.file} keeps the command ${JSON.stringify(violation.symbol.slice('declared '.length))} in the closed list and the command line no longer answers it: the list and the commands are one list, and a command that goes takes its line`
        : `${violation.file} answers the command ${JSON.stringify(violation.symbol ?? '?')}, which the closed list does not hold: a command is added to the list on purpose, in the commit that adds it`;
    case 'route-aliases':
      return `${violation.file} spells the route ${JSON.stringify(violation.symbol ?? '?')} itself, and every route is one entry of src/knowledge/addresses.ts: a path written twice is two lists`;
    case 'ui-kit-only':
      return `${violation.file} uses ${violation.symbol ?? 'an element'} outside components/ui. Render and style elements through the UI Kit`;
    case 'i18n-text':
      return `${violation.file} shows the literal ${JSON.stringify(violation.symbol ?? '?')}, and every visible string is a key of the app's locale files: a reader's language is the reader's`;
    case 'app-graph-reads':
      return `${violation.file} imports the read command ${violation.symbol ?? '?'}, and a page's data is read through GraphQL: a bespoke read route is not a page's source`;
    case 'io-spans':
      return `${violation.file} calls ${violation.symbol ?? '?'} outside a span, and every function that reaches a file, the network, a database or a process runs inside withSpan`;
    case 'storage-no-stage-registration':
      return `${violation.file} imports the fill's stage registration ${violation.symbol}, and the store never reads a stage: a stage reads a manifest and writes through the store, and the store's own module reaching the fill's registration closes the import graph over the orchestrator, the agent's server and the writer (madarch-56a80)`;
    case 'http-no-storage-owner':
      return `${violation.file} imports the database owner, and the HTTP surface asks a store: only the graph store (src/graph) and the storage layer (src/adapters) open, own or close the process's one connection`;
    case 'one-state-machine':
      return `${violation.file} writes the ${violation.symbol ?? '?'} state itself, and the fill's run and unit states are written only by ${'src/fill/state-store.ts'}`;
  }
}

/**
 * What the module a storage rule names is, in the words of the rule: the connection
 * itself, the interface a statement runs through, or a client of the database.
 */
function whatCarriesTheConnection(symbol: string | null): string {
  if (symbol === 'src/adapters/database-owner.ts') return 'the database owner, which is the process\'s one connection';
  if (symbol === 'src/sql-driver.ts') return 'the query interface, through which a module runs statements of its own';
  return `the database client ${symbol}`;
}

/** A path from the repository root as the absolute path a reader can open. */
function absolute(root: string, file: string): string {
  return resolve(root, ...file.split('/'));
}

/**
 * The line of an entry of the list, found in the text of the file as the file writes
 * it (rule, file, symbol, one per line). A file someone has written in another shape
 * is not read as wrong here: the entry is reported at the file's first line.
 */
function lineOfListedEntry(text: string, entry: ListedViolation): number {
  const lines = text.split('\n').map((line) => withoutComma(line.trim()));
  const rule = `"rule": ${JSON.stringify(entry.rule)}`;
  const file = `"file": ${JSON.stringify(entry.file)}`;
  const symbol = `"symbol": ${entry.symbol === null ? 'null' : JSON.stringify(entry.symbol)}`;
  for (const [index, line] of lines.entries()) {
    if (line !== rule) continue;
    if (lines[index + 1] !== file) continue;
    if (lines[index + 2] !== symbol) continue;
    return index + 1;
  }
  return 1;
}

/** A field's line without the comma that separates it from the next. */
function withoutComma(line: string): string {
  return line.endsWith(',') ? line.slice(0, -1) : line;
}
