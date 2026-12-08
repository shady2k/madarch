/**
 * The import graph's runtime cycles, held against the list of edges the project has accepted (madarch-56a80, decision
 * 0033 item 4's dependency rules).
 *
 * A runtime cycle is the import graph's own debt: two modules that import each other are initialized in one order or
 * the other, and the module that is asked for a binding before its own imports have run reads an uninitialized one —
 * `Cannot access 'X' before initialization` in a fresh process. The audit of 2026-12-07 found one such group of 41
 * modules closing over the graph store, the fill and the manifest layer, and it crashed a process that imported
 * `src/knowledge/product.ts` first.
 *
 * The rule is a ratchet, not a threshold: `.architecture/import-cycles.json` writes every edge that stands inside a
 * cycle today, and the check holds the two sides to each other.
 *
 * - An edge inside a runtime cycle that the list does not hold fails the check. A new cycle almost always adds one
 *   edge, and merging two groups adds an edge between them, so both are refused.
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
 *   importing module's body, so it cannot trip initialization on its own; it stands in the list so a cycle that only
 *   passes through deferred edges is still visible, and a new one is still refused.
 *
 * A type-only import is not an edge here: it is erased before anything runs, and the two modules it names are
 * initialized independently. It is counted in the dependency rules' own graph instead.
 *
 * The list is JSON, one object per edge, in code point order of (from, to, kind), so two machines that find the same
 * cycles write the same bytes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { byCodePoint } from '../../../src/model/order.js';
import { importStatementsOf } from './imports.js';
import { moduleSet, resolveModuleSpecifier, type ModuleSet } from './sources.js';
import type { ArchitectureViolation } from './violation.js';

/** The file the accepted cycle edges are written in, as a path from the repository root. */
export const IMPORT_CYCLE_LIST = '.architecture/import-cycles.json';

/**
 * The folders the rule reads: the engine's modules, the plugins' programs and the wiki's browser app. A test and a
 * fixture stand beside the architecture (sources.ts says why) and are read by none of its rules.
 */
export const CYCLE_ROOTS: readonly string[] = ['src', 'plugins', 'wiki/app/src'];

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

/** The edges a module set's own imports state, resolved to the modules of the set. */
function importEdges(modules: ModuleSet): readonly FoundCycleEdge[] {
  const edges: FoundCycleEdge[] = [];
  for (const file of modules.modules) {
    for (const statement of importStatementsOf(modules.root, file)) {
      if (statement.typeOnly) continue;
      const to = resolveModuleSpecifier(modules, file, statement.specifier);
      if (to === null) continue;
      edges.push({ from: file, to, kind: statement.deferred ? 'deferred' : 'runtime', line: statement.line });
    }
  }
  return edges;
}

/**
 * The modules of every runtime cycle: one group per strongly connected component of the static import graph that
 * holds more than one module, Tarjan's algorithm over a graph built once, so one walk answers both the edges inside a
 * group and the groups themselves.
 */
function runtimeGroups(edges: readonly FoundCycleEdge[]): readonly (readonly string[])[] {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edges) if (edge.kind === 'runtime') {
    const held = adjacency.get(edge.from) ?? new Set<string>();
    held.add(edge.to);
    adjacency.set(edge.from, held);
  }
  let index = 0;
  const seen = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const groups: string[][] = [];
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
    if (low.get(module) === seen.get(module)) {
      const group: string[] = [];
      let held: string;
      do {
        held = stack.pop()!;
        onStack.delete(held);
        group.push(held);
      } while (held !== module);
      if (group.length > 1) groups.push(group);
    }
  };
  for (const module of [...adjacency.keys()].sort(byCodePoint)) if (!seen.has(module)) strong(module);
  return groups.sort((left, right) => right.length - left.length || byCodePoint(left[0]!, right[0]!));
}

/** The group every module of a runtime cycle belongs to, by module; a module outside every cycle is absent. */
function groupOfModule(groups: readonly (readonly string[])[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const [position, group] of groups.entries()) for (const module of group) found.set(module, position);
  return found;
}

/** Every edge that stands inside a runtime cycle: the static edges a group holds, and the deferred ones between it. */
export function cycleEdgesOf(root: string, modules: ModuleSet = moduleSet(root, CYCLE_ROOTS)): readonly FoundCycleEdge[] {
  const edges = importEdges(modules);
  const groups = groupOfModule(runtimeGroups(edges));
  return edges
    .filter((edge) => groups.has(edge.from) && groups.get(edge.from) === groups.get(edge.to))
    .sort(compareEdges);
}

/** What the list holds, or the reason it could not be read. */
type CycleListRead = { readonly ok: true; readonly edges: readonly CycleEdge[] } | { readonly ok: false; readonly refusal: string };

/** The accepted edges, as `.architecture/import-cycles.json` writes them. */
export function readCycleList(root: string, path: string = resolve(root, IMPORT_CYCLE_LIST)): CycleListRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, refusal: `${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is missing; write the edges the import graph holds into it` };
    throw error;
  }
  let held: unknown;
  try {
    held = JSON.parse(text);
  } catch (error) {
    return { ok: false, refusal: `${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is not JSON: ${(error as Error).message}` };
  }
  if (!Array.isArray(held)) return { ok: false, refusal: `${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is an array of { from, to, kind }` };
  const edges: CycleEdge[] = [];
  for (const [position, entry] of held.entries()) {
    const record = entry as Record<string, unknown> | null;
    const from = record?.['from'];
    const to = record?.['to'];
    const kind = record?.['kind'];
    if (typeof from !== 'string' || typeof to !== 'string' || (kind !== 'runtime' && kind !== 'deferred')) {
      return { ok: false, refusal: `${IMPORT_CYCLE_LIST}:${position + 1}: an entry is { "from": "<module>", "to": "<module>", "kind": "runtime" | "deferred" }` };
    }
    edges.push({ from, to, kind });
  }
  return { ok: true, edges };
}

/** The bytes the list holds for the edges a run finds now: the same choices of order and shape the list is written with. */
export function renderCycleList(edges: readonly CycleEdge[]): string {
  return `${JSON.stringify([...edges].sort(compareEdges).map((edge) => ({ from: edge.from, to: edge.to, kind: edge.kind })), null, 2)}\n`;
}

/**
 * The violations of the ratchet: the edges inside a cycle the list does not hold, and the entries no cycle holds any
 * more. A missing or malformed list is a violation of its own, located at the list.
 */
export function importCycleViolations(root: string, modules: ModuleSet = moduleSet(root, CYCLE_ROOTS)): ArchitectureViolation[] {
  const found = cycleEdgesOf(root, modules);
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
