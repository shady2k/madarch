/**
 * The list of accepted violations only shrinks, and CI holds it to that against the
 * branch's merge base (decision 0033, item 4: "Rules live in one configuration in the
 * repository and change only in a commit that carries the owner's decision").
 *
 * `bun run check` keeps the list honest about the code: a violation the list does not
 * hold fails it. That leaves one way left to pass with a new violation — write it into
 * the list. This guard closes it: it reads the list as the merge base has it and the
 * list as the branch has it, and an entry the branch gained fails the build unless a
 * commit on the branch carries a line `Owner-decision: <the decision, in the owner's
 * words>`.
 *
 * The base is the merge base of HEAD and origin/main unless one is named. A base that
 * does not hold the list at all is not a base to compare with — the list is being
 * introduced by this branch — and nothing is reported as gained from it.
 *
 * The list of accepted import-cycle edges (`.architecture/import-cycles.json`, the
 * import-cycles rule of madarch-56a80) is held to the same rule, by its own keys: an
 * edge the branch's list holds and the base's does not fails the build, and losing an
 * entry is nothing to report. A new cycle is never accepted by a commit at all, not
 * even one carrying the owner's decision: the ratchet answers the edge, and a cycle
 * that must enter the list is the owner's own change to this rule.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { byCodePoint } from '../../../src/model/order.js';
import { gitIn, resolveBaseCommit } from '../git-base.js';
import {
  identityOf,
  NO_BASELINE_RULES,
  orderedViolations,
  readViolationList,
  type ListedViolation,
} from './violation.js';
import { repositoryRoot } from './sources.js';
import { VIOLATION_LIST } from './check.js';
import { cycleEdgeKey, IMPORT_CYCLE_LIST, parseCycleList, type CycleEdge } from './import-cycles.js';

/** The line a commit carries when the owner decided that a violation may join the list. */
const OWNER_DECISION_PREFIX = 'Owner-decision:';

export interface BaseGuardReport {
  readonly root: string;
  /** The commit the branch is compared against, or `null` when it could not be resolved. */
  readonly base: string | null;
  /** False when the base holds no list, so there is nothing to have gained from it. */
  readonly baseHasList: boolean;
  /** The entries the branch holds that the base does not. */
  readonly added: readonly ListedViolation[];
  /** The first `Owner-decision:` line a commit of the branch carries, or `null`. */
  readonly ownerDecision: string | null;
  /** False when the base holds no import-cycle list, so there was no cycle edge to have gained from it. */
  readonly baseHasCycleList: boolean;
  /** The cycle edges the branch's list holds that the base's does not, in code point order of (from, to, kind). */
  readonly addedCycleEdges: readonly CycleEdge[];
}

/** Reads the list at a commit, or answers `null` when that commit holds no list. */
function listAtCommit(root: string, commit: string): readonly ListedViolation[] | null {
  let text: string;
  try {
    text = gitIn(root, ['show', `${commit}:${VIOLATION_LIST}`]);
  } catch {
    return null;
  }
  const read = readViolationList(text, `${commit}:${VIOLATION_LIST}`);
  if (!read.ok) throw new Error(`${VIOLATION_LIST} at ${commit}:1: ${read.refusal.message}`);
  return read.violations;
}

/** The first owner's decision a commit of the range carries. */
function ownerDecisionBetween(root: string, base: string): string | null {
  const bodies = gitIn(root, ['log', '--format=%B', `${base}..HEAD`]);
  for (const line of bodies.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(OWNER_DECISION_PREFIX)) continue;
    const decision = trimmed.slice(OWNER_DECISION_PREFIX.length).trim();
    if (decision.length > 0) return trimmed;
  }
  return null;
}

/** Reads the import-cycle list at a commit, or answers `null` when that commit holds no such list. A list it cannot
 * read is refused by name: what the base holds is what the branch is compared with. */
function cycleListAtCommit(root: string, commit: string): readonly CycleEdge[] | null {
  let text: string;
  try {
    text = gitIn(root, ['show', `${commit}:${IMPORT_CYCLE_LIST}`]);
  } catch {
    return null;
  }
  const read = parseCycleList(text, `${commit}:${IMPORT_CYCLE_LIST}`);
  if (!read.ok) throw new Error(read.refusal);
  return read.edges;
}

/** The cycle edges the working tree's list holds that the base's does not, in the list's own order. */
function addedCycleEdges(base: readonly CycleEdge[], headText: string | null): readonly CycleEdge[] {
  if (headText === null) return [];
  const read = parseCycleList(headText);
  // A list the check itself refuses (missing, malformed) is that rule's finding, not a gained edge: the guard reads
  // what a reader could read and says nothing about the rest.
  if (!read.ok) return [];
  const held = new Set(base.map(cycleEdgeKey));
  return read.edges.filter((edge) => !held.has(cycleEdgeKey(edge))).sort((left, right) => byCodePoint(cycleEdgeKey(left), cycleEdgeKey(right)));
}

/** Compares the branch's list with the base's and reads the owner's decision, if any. */
export function baseGuard(options: { readonly root?: string; readonly base?: string } = {}): BaseGuardReport {
  const root = resolve(options.root ?? repositoryRoot());
  const base = resolveBaseCommit(root, options.base);
  const baseList = listAtCommit(root, base);
  const headPath = resolve(root, VIOLATION_LIST);
  const headRead = readViolationList(existsSync(headPath) ? readFileSync(headPath, 'utf8') : '[]', headPath);
  if (!headRead.ok) throw new Error(`${headPath}:1: ${headRead.refusal.message}`);
  const baseCycles = cycleListAtCommit(root, base);
  const headCyclesPath = resolve(root, IMPORT_CYCLE_LIST);
  const headCycles = existsSync(headCyclesPath) ? readFileSync(headCyclesPath, 'utf8') : null;
  const addedCycleEdgesOf = baseCycles === null ? [] : addedCycleEdges(baseCycles, headCycles);
  if (baseList === null) {
    return { root, base, baseHasList: false, added: [], ownerDecision: null, baseHasCycleList: baseCycles !== null, addedCycleEdges: addedCycleEdgesOf };
  }
  const held = new Set(baseList.map(identityOf));
  const added = orderedViolations(headRead.violations.filter((entry) => !held.has(identityOf(entry))));
  return {
    root,
    base,
    baseHasList: true,
    added,
    ownerDecision: added.length > 0 ? ownerDecisionBetween(root, base) : null,
    baseHasCycleList: baseCycles !== null,
    addedCycleEdges: addedCycleEdgesOf,
  };
}

/** True when no entry joined the list, or the owner decided that it may — and no entry of a rule that takes no baseline joined it or of the import-cycle list. */
export function baseGuardPasses(report: BaseGuardReport): boolean {
  if (report.addedCycleEdges.length > 0) return false;
  if (report.added.some((entry) => NO_BASELINE_RULES.includes(entry.rule))) return false;
  return report.added.length === 0 || report.ownerDecision !== null;
}

/** What the guard has to say, one problem per line. */
export function baseGuardProblemLines(report: BaseGuardReport): string[] {
  const lines: string[] = [];
  const cycleList = resolve(report.root, IMPORT_CYCLE_LIST);
  for (const edge of report.addedCycleEdges) {
    lines.push(
      `${cycleList}:1: import-cycles: the edge ${edge.from} → ${edge.to} (${edge.kind}) joined ${IMPORT_CYCLE_LIST} since ${report.base}, and the list of cycle edges only shrinks: break the cycle in the change that added it — a cycle enters this list only by the owner's own change to the rule, never by a commit`,
    );
  }
  if (baseGuardPasses(report)) return lines;
  const where = `${resolve(report.root, VIOLATION_LIST)}:1`;
  lines.push(...report.added.map((entry) =>
    NO_BASELINE_RULES.includes(entry.rule)
      ? `${where}: ${entry.rule}: the entry ${entry.file}: ${entry.symbol ?? 'the file itself'} joined ${VIOLATION_LIST} since ${report.base}, and ${entry.rule} takes no baseline: violations are fixed, never written into the list, and no owner decision keeps an entry of this rule`
      : `${where}: ${entry.rule}: the entry ${entry.file}: ${entry.symbol ?? 'the file itself'} joined ${VIOLATION_LIST} since ${report.base}, and no commit of this branch carries "${OWNER_DECISION_PREFIX}"; the list only shrinks, so the violation is fixed rather than listed — or the owner decides`,
  ));
  return lines;
}
