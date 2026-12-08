/**
 * The import graph's cycles, held against the list of edges the project has accepted (madarch-56a80, decision 0033
 * item 4's dependency rules).
 *
 * A cycle is the import graph's own debt: two modules that import each other are initialized in one order or the
 * other, and the module that is asked for a binding before its own imports have run reads an uninitialized one —
 * `Cannot access 'X' before initialization` in a fresh process. The audit of 2026-12-07 found one such group of 41
 * modules closing over the graph store, the fill and the manifest layer, and it crashed a process that imported
 * `src/knowledge/product.ts` first.
 *
 * The rule is a ratchet, not a threshold: `.architecture/import-cycles.json` writes every edge that stands inside a
 * cycle today, and the check holds the two sides to each other.
 *
 * - An edge inside a cycle that the list does not hold fails the check. A new cycle almost always adds one edge, and
 *   joining two groups adds the edge that closes a path from one to the other, so both are refused.
 * - An entry no cycle holds any more fails the check too, so the list can only shrink: it is a debt, not an
 *   allowlist, and the change that breaks an edge removes its line.
 *
 * The key of an entry is the edge, `from → to`, as the modules are named from the repository root, never a group's
 * size or a cycle's shape: a group can grow without adding an edge, and a list keyed by groups would say nothing
 * about it.
 *
 * Two kinds of edge are kept apart in the list, because they are different promises:
 *
 * - `runtime` — a static import or re-export. It runs before the importing module's own body, so it is what makes a
 *   process read a binding too early.
 * - `deferred` — an `import()` or `require()` written with a literal, resolved by the same parser. It runs after the
 *   importing module's body, so it cannot trip initialization on its own. It stands in the list all the same: the
 *   edge is part of the graph's cycle, and a cycle that only deferred edges close is refused here exactly like a
 *   static one, so nobody can move a cycle behind `import()` and call it gone.
 *
 * A type-only import is not an edge here: it is erased before anything runs, and the two modules it names are
 * initialized independently. It is counted in the dependency rules' own graph instead.
 *
 * The graph is dependency-cruiser's (see `resolvedImportGraph`): it resolves a specifier the way the project does —
 * the aliases each tsconfig states, an extension spelled `.js` standing for the `.ts` file beside it — and it names
 * the module system and the kind of every dependency. This module asks it for the resolved graph and nothing else;
 * what it asks about that graph is where the cycles are, which is the one question dependency-cruiser 18.7.1 cannot
 * answer on this repository's terms: its cycle detector reads every edge of the graph, and with the swc parser — the
 * only parser TypeScript 7 allows (`.dependency-cruiser.mjs` says why) — a type-only dependency always stands in it
 * (`tsPreCompilationDeps` no longer filters it; measured 2026-12-08: 31 of the 136 edges dependency-cruiser calls
 * circular here carry `type-only`, and the type-only edges join the graph's groups into one component of 35 modules
 * where the edges this rule tracks form groups of 11 and less). So the walk here runs over dependency-cruiser's own
 * edges, never over source text, and this module resolves nothing.
 *
 * The list is JSON, one object per edge, in code point order of (from, to, kind), so two machines that find the same
 * cycles write the same bytes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { cruise, type ICruiseOptions } from 'dependency-cruiser';
import { parse as parseYaml } from 'yaml';
import { byCodePoint } from '../../../src/model/order.js';
import { importStatementsOf } from './imports.js';
import { isModulePath } from './sources.js';
import type { ArchitectureViolation } from './violation.js';

/** The file the accepted cycle edges are written in, as a path from the repository root. */
export const IMPORT_CYCLE_LIST = '.architecture/import-cycles.json';

/**
 * The folders the rule reads: the engine's modules, the plugins' programs and the wiki's browser app. A test and a
 * fixture stand beside the architecture (sources.ts says why) and are read by none of its rules.
 */
export const CYCLE_ROOTS: readonly string[] = ['src', 'plugins', 'wiki/app/src'];

/** The tsconfig files whose `paths` the project resolves a specifier by, and the folder each states them from. */
const TS_CONFIG_FILES: readonly string[] = ['tsconfig.json', 'wiki/app/tsconfig.json'];

/** How an edge loads its target: a static import's promise, or a literal dynamic one. */
export type CycleEdgeKind = 'deferred' | 'runtime';

/** One edge of the import graph, as the list names it. */
export interface CycleEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: CycleEdgeKind;
}

/** One accepted edge as the list writes it: the same key, with the line the import is written on where it is found. */
export interface FoundCycleEdge extends CycleEdge {
  readonly line: number;
}

/** The identity of an edge, as the list and the check compare them. */
export function cycleEdgeKey(edge: CycleEdge): string {
  return `${edge.from}\u0000${edge.to}\u0000${edge.kind}`;
}

/** Code point order of (from, to, kind), the order the list is written in. */
function compareEdges(left: CycleEdge, right: CycleEdge): number {
  return byCodePoint(left.from, right.from) || byCodePoint(left.to, right.to) || byCodePoint(left.kind, right.kind);
}

/** Code point order of (from, to, kind, line): the list's order, with an edge's own line breaking the tie. */
function compareFoundEdges(left: FoundCycleEdge, right: FoundCycleEdge): number {
  return compareEdges(left, right) || left.line - right.line;
}

/** True when a module's path stands under one of the folders the rule reads. */
function cycleModule(file: string): boolean {
  return CYCLE_ROOTS.some((folder) => file.startsWith(`${folder}/`));
}

/**
 * The aliases the project's own tsconfig files state, as dependency-cruiser's resolver takes them: one entry per
 * `paths` key, the key without its `*` naming the prefix, the value its folder. A pattern this rule cannot turn into
 * a prefix (two `*`, or a value that is not one folder) is left to the resolver's own rules rather than guessed at.
 */
export function projectAliases(root: string): Readonly<Record<string, string>> {
  const aliases: Record<string, string> = {};
  for (const file of TS_CONFIG_FILES) {
    let text: string;
    try {
      text = readFileSync(resolve(root, file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    // A tsconfig is JSON with comments, which YAML parses as it is written; a file it cannot read is the project's
    // own defect and is refused by name rather than read as a project without aliases.
    const held = (parseYaml(text) ?? {}) as { compilerOptions?: { paths?: Record<string, unknown> } };
    const paths = held.compilerOptions?.paths ?? {};
    const folder = dirname(resolve(root, file));
    for (const [pattern, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || targets.length === 0 || typeof targets[0] !== 'string') continue;
      const star = pattern.indexOf('*');
      if (star !== pattern.lastIndexOf('*')) continue;
      const target = String(targets[0]);
      const targetStar = target.indexOf('*');
      if (targetStar !== target.lastIndexOf('*')) continue;
      const prefix = star === -1 ? pattern : pattern.slice(0, star);
      const suffix = star === -1 ? target : target.slice(0, targetStar);
      aliases[prefix.endsWith('/') ? prefix.slice(0, -1) : prefix] = resolve(folder, suffix.endsWith('/') ? suffix.slice(0, -1) : suffix);
    }
  }
  return aliases;
}

/** The options the graph is resolved with: the project's parser, its roots, its aliases and its own excludes. */
function cruiseOptionsOf(root: string): ICruiseOptions {
  return {
    baseDir: root,
    // TypeScript 7 has no JavaScript API (AGENTS.md), so dependency-cruiser's tsc parser cannot read this
    // repository: swc parses the same files, and marks the same type-only imports.
    parser: 'swc',
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)node_modules/|^wiki/app/dist/|^vendor/|^build/' },
    // dependency-cruiser hands these options to enhanced-resolve, whose `alias` the published type leaves out: the
    // project's tsconfig paths are resolved as aliases here, and the resolver reads them (an aliased module and the
    // file beside it are the same module to this rule).
    enhancedResolveOptions: { alias: projectAliases(root) } as unknown as ICruiseOptions['enhancedResolveOptions'],
  };
}

/** What dependency-cruiser answered about the roots: the modules it found, and the target each specifier names. */
interface ResolvedImportGraph {
  /** Every module under the folders the rule reads, as paths from the repository root. */
  readonly modules: ReadonlySet<string>;
  /** The module a specifier written in a module names, by `<from>\u0000<specifier>`; absent where nothing of the graph is there. */
  readonly resolutions: ReadonlyMap<string, string>;
}

/**
 * The import graph dependency-cruiser resolved for the folders the rule reads: its modules and, for every specifier a
 * module writes, the module of the graph it names. A specifier that names a package, a module outside the folders, or
 * a file that could not be resolved is absent — nothing of this graph stands there.
 */
export async function resolvedImportGraph(root: string): Promise<ResolvedImportGraph> {
  // A folder that does not exist is skipped: a fixture tree holds only the folders its case needs, and
  // dependency-cruiser refuses a root it cannot stat.
  const roots = CYCLE_ROOTS.filter((folder) => existsSync(resolve(root, folder)));
  if (roots.length === 0) return { modules: new Set(), resolutions: new Map() };
  const result = await cruise(roots, cruiseOptionsOf(root));
  const output = result.output;
  if (typeof output === 'string') {
    throw new Error(`${root}:1: dependency-cruiser answered ${JSON.stringify(output.slice(0, 80))} rather than a report; the check reads its report as data`);
  }
  const modules = new Set<string>();
  // A file that is not a module of the repository (a plugin's own `contract.json`, a stylesheet) is no vertex of this
  // graph: the rule reads the modules' imports, and dependency-cruiser resolves a module's imports of data too.
  for (const module of output.modules) if (cycleModule(module.source) && isModulePath(module.source)) modules.add(module.source);
  const resolutions = new Map<string, string>();
  for (const module of output.modules) {
    if (!modules.has(module.source)) continue;
    for (const dependency of module.dependencies) {
      if (dependency.couldNotResolve === true) continue;
      if (!modules.has(dependency.resolved)) continue;
      resolutions.set(`${module.source}\u0000${dependency.module}`, dependency.resolved);
    }
  }
  return { modules, resolutions };
}

/**
 * The edges the modules' own imports state, resolved by the graph: every static import and re-export, and every
 * `import()` or `require()` written with a literal, at the line it is written on. A type-only statement is not an
 * edge, and a specifier the graph does not resolve names no module of the graph.
 */
function importEdges(root: string, graph: ResolvedImportGraph): readonly FoundCycleEdge[] {
  const edges: FoundCycleEdge[] = [];
  for (const file of [...graph.modules].sort(byCodePoint)) {
    for (const statement of importStatementsOf(root, file)) {
      if (statement.typeOnly) continue;
      const to = graph.resolutions.get(`${file}\u0000${statement.specifier}`);
      if (to === undefined) continue;
      edges.push({ from: file, to, kind: statement.deferred ? 'deferred' : 'runtime', line: statement.line });
    }
  }
  return edges.sort(compareFoundEdges);
}

/**
 * The group every module that stands inside a cycle belongs to: the strongly connected components of the edge set
 * that hold more than one module, and a module whose own edge returns to it — a static import of itself is a cycle of
 * one. Two modules of one group are on a path to each other; a module outside every cycle is absent.
 */
function cycleGroupsOf(edges: readonly CycleEdge[]): ReadonlyMap<string, number> {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const held = adjacency.get(edge.from) ?? [];
    if (!held.includes(edge.to)) held.push(edge.to);
    adjacency.set(edge.from, held);
  }
  let index = 0;
  const seen = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const groups = new Map<string, number>();
  const strong = (module: string): void => {
    seen.set(module, index);
    low.set(module, index);
    index += 1;
    stack.push(module);
    onStack.add(module);
    for (const next of adjacency.get(module) ?? []) {
      if (!seen.has(next)) {
        strong(next);
        low.set(module, Math.min(low.get(module)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(module, Math.min(low.get(module)!, seen.get(next)!));
      }
    }
    if (low.get(module) !== seen.get(module)) return;
    const group: string[] = [];
    let held: string;
    do {
      held = stack.pop()!;
      onStack.delete(held);
      group.push(held);
    } while (held !== module);
    if (group.length < 2) return;
    const id = groups.size + 1;
    for (const member of group) groups.set(member, id);
  };
  for (const module of [...adjacency.keys()].sort(byCodePoint)) if (!seen.has(module)) strong(module);
  for (const edge of edges) if (edge.from === edge.to && !groups.has(edge.from)) groups.set(edge.from, groups.size + 1);
  return groups;
}

/** Every edge that stands inside a cycle, in code point order of its key. */
export async function cycleEdgesOf(root: string, graph?: ResolvedImportGraph): Promise<readonly FoundCycleEdge[]> {
  const resolved = graph ?? (await resolvedImportGraph(root));
  const edges = importEdges(root, resolved);
  const groups = cycleGroupsOf(edges);
  // One entry per key: a module that imports the same edge twice (an import and a re-export of one module) states one
  // edge, and the list holds it once, at the first line it is written on.
  const seen = new Set<string>();
  return edges
    .filter((edge) => groups.has(edge.from) && groups.get(edge.from) === groups.get(edge.to))
    .filter((edge) => {
      const key = cycleEdgeKey(edge);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** What the list holds, or the reason it could not be read. */
type CycleListRead = { readonly ok: true; readonly edges: readonly CycleEdge[] } | { readonly ok: false; readonly refusal: string };

/**
 * The edges a list's text holds, judged entry by entry: an entry is exactly a `from`, a `to` and a kind. The text is
 * read, never the file system, so a base commit's list and the working tree's are read by the same rule.
 */
export function parseCycleList(text: string, file: string = IMPORT_CYCLE_LIST): CycleListRead {
  let held: unknown;
  try {
    held = JSON.parse(text);
  } catch (error) {
    return { ok: false, refusal: `${file}:1: the list of accepted import-cycle edges is not JSON: ${(error as Error).message}` };
  }
  if (!Array.isArray(held)) return { ok: false, refusal: `${file}:1: the list of accepted import-cycle edges is an array of { from, to, kind }` };
  const edges: CycleEdge[] = [];
  for (const [position, entry] of held.entries()) {
    const record = entry as Record<string, unknown> | null;
    const from = record?.['from'];
    const to = record?.['to'];
    const kind = record?.['kind'];
    if (typeof from !== 'string' || typeof to !== 'string' || (kind !== 'runtime' && kind !== 'deferred')) {
      return { ok: false, refusal: `${file}:${position + 1}: an entry is { "from": "<module>", "to": "<module>", "kind": "runtime" | "deferred" }` };
    }
    edges.push({ from, to, kind });
  }
  return { ok: true, edges };
}

/** The accepted edges, as `.architecture/import-cycles.json` writes them. */
export function readCycleList(root: string, path: string = resolve(root, IMPORT_CYCLE_LIST)): CycleListRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, refusal: `${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is missing; write the edges the import graph holds into it` };
    throw error;
  }
  return parseCycleList(text);
}

/** The bytes the list holds for the edges a run finds now: the same choices of order and shape the list is written with. */
export function renderCycleList(edges: readonly CycleEdge[]): string {
  return `${JSON.stringify([...edges].sort(compareEdges).map((edge) => ({ from: edge.from, to: edge.to, kind: edge.kind })), null, 2)}\n`;
}

/**
 * The violations of the ratchet: the edges inside a cycle the list does not hold, and the entries no cycle holds any
 * more. A missing or malformed list is a violation of its own, located at the list.
 */
export async function importCycleViolations(root: string): Promise<ArchitectureViolation[]> {
  const found = await cycleEdgesOf(root);
  const list = readCycleList(root);
  if (!list.ok) return [{ rule: 'import-cycles', file: IMPORT_CYCLE_LIST, line: 1, symbol: list.refusal }];
  const accepted = new Set(list.edges.map(cycleEdgeKey));
  const held = new Set(found.map(cycleEdgeKey));
  const violations: ArchitectureViolation[] = [];
  for (const edge of found) {
    if (accepted.has(cycleEdgeKey(edge))) continue;
    violations.push({ rule: 'import-cycles', file: edge.from, line: edge.line, symbol: `${edge.to} (${edge.kind})` });
  }
  for (const entry of list.edges) {
    if (held.has(cycleEdgeKey(entry))) continue;
    violations.push({ rule: 'import-cycles', file: IMPORT_CYCLE_LIST, line: 1, symbol: `${entry.from} → ${entry.to} (${entry.kind})` });
  }
  return violations;
}
