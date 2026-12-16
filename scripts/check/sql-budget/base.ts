/**
 * The SQL budgets only shrink, and CI holds them to that against the branch's
 * merge base (madarch-uu83n, the rule decision 0033 gives `.architecture/violations.json`).
 *
 * The measurement gate keeps the file honest about the code: a count above its
 * entry fails. That leaves one way to pass with more statements — raise the
 * number in the same change that sends them. This guard closes it: it reads the
 * budgets at the merge base and at the branch, and a counter the branch raised
 * fails the build. Lowering a counter is the work the gate asks for, and a
 * counter the base does not hold is a new measurement, so neither is a finding.
 *
 * The base is the merge base of HEAD and origin/main unless one is named. A base
 * that holds no budget file is not a base to compare with — the file is being
 * introduced by this branch — and nothing is reported as raised from it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { repositoryRoot } from '../architecture/sources.js';
import { gitIn, resolveBaseCommit } from '../git-base.js';
import { readSqlBudgetFile, SQL_BUDGET_FILE, unitOf, type SqlBudgetFile, type SqlBudgetUnit } from './budget.js';

/** A counter the branch measures higher than the base does. */
export interface SqlBudgetRaise {
  readonly counter: string;
  readonly from: number;
  readonly to: number;
  readonly unit: SqlBudgetUnit;
}

/** A counter whose number now counts something else, so the two numbers are not comparable. */
export interface SqlBudgetUnitChange {
  readonly counter: string;
  readonly from: SqlBudgetUnit;
  readonly to: SqlBudgetUnit;
}

export interface SqlBudgetBaseReport {
  readonly root: string;
  /** The commit the branch is compared against, or `null` when it could not be resolved. */
  readonly base: string;
  /** False when the base holds no budget file, so there is nothing to have grown from it. */
  readonly baseHasBudget: boolean;
  readonly raised: readonly SqlBudgetRaise[];
  readonly unitChanges: readonly SqlBudgetUnitChange[];
}

/** The counters the branch raised above the base, and the ones that now count another unit. */
export function budgetChanges(base: SqlBudgetFile, head: SqlBudgetFile): { readonly raised: readonly SqlBudgetRaise[]; readonly unitChanges: readonly SqlBudgetUnitChange[] } {
  const held = new Map(base.entries.map(entry => [entry.counter, entry]));
  const raised: SqlBudgetRaise[] = [];
  const unitChanges: SqlBudgetUnitChange[] = [];
  for (const entry of head.entries) {
    const before = held.get(entry.counter);
    if (before === undefined) continue;
    const unit = unitOf(entry);
    if (unitOf(before) !== unit) unitChanges.push({ counter: entry.counter, from: unitOf(before), to: unit });
    if (entry.statements > before.statements) raised.push({ counter: entry.counter, from: before.statements, to: entry.statements, unit });
  }
  const byCounter = (left: { readonly counter: string }, right: { readonly counter: string }): number =>
    left.counter < right.counter ? -1 : left.counter > right.counter ? 1 : 0;
  return { raised: [...raised].sort(byCounter), unitChanges: [...unitChanges].sort(byCounter) };
}

/** Reads the budget file at a commit, or answers `null` when that commit holds none. */
function budgetAtCommit(root: string, commit: string): SqlBudgetFile | null {
  let text: string;
  try {
    text = gitIn(root, ['show', `${commit}:${SQL_BUDGET_FILE}`]);
  } catch {
    return null;
  }
  const read = readSqlBudgetFile(`${commit}:${SQL_BUDGET_FILE}`, text);
  if (!read.ok) throw new Error(`${SQL_BUDGET_FILE} at ${commit}:1: ${read.refusal.message}`);
  return read.budget;
}

/** Compares the branch's budgets with the base's. */
export function sqlBudgetBaseGuard(options: { readonly root?: string; readonly base?: string } = {}): SqlBudgetBaseReport {
  const root = resolve(options.root ?? repositoryRoot());
  const base = resolveBaseCommit(root, options.base);
  const headPath = resolve(root, SQL_BUDGET_FILE);
  if (!existsSync(headPath)) throw new Error(`${headPath}:1: the budgets this guard compares are missing`);
  const head = readSqlBudgetFile(headPath, readFileSync(headPath, 'utf8'));
  if (!head.ok) throw new Error(`${headPath}:1: ${head.refusal.message}`);
  const before = budgetAtCommit(root, base);
  if (before === null) return { root, base, baseHasBudget: false, raised: [], unitChanges: [] };
  const changes = budgetChanges(before, head.budget);
  return { root, base, baseHasBudget: true, ...changes };
}

export function sqlBudgetBasePasses(report: SqlBudgetBaseReport): boolean {
  return report.raised.length === 0 && report.unitChanges.length === 0;
}

/** What the guard has to say, one problem per line. */
export function sqlBudgetBaseProblemLines(report: SqlBudgetBaseReport): string[] {
  if (sqlBudgetBasePasses(report)) return [];
  const where = `${posix.join(report.root.replaceAll('\\', '/'), SQL_BUDGET_FILE)}:1`;
  return [
    ...report.raised.map((entry) =>
      `${where}: ${entry.counter}: ${String(entry.to)} ${entry.unit} since ${report.base}, above the ${String(entry.from)} the base holds: the budgets only shrink, so the statements are lowered instead of the number raised`),
    ...report.unitChanges.map((entry) =>
      `${where}: ${entry.counter}: the entry counted ${entry.from} at ${report.base} and counts ${entry.to} here, so the two numbers are not comparable: keep the unit and add a counter of its own`),
  ];
}
