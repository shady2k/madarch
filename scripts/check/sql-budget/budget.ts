/**
 * The SQL budgets of the product's read and write paths (madarch-uu83n): one
 * entry per measured counter, held beside `.architecture/violations.json` and
 * under the same rule — the list only shrinks.
 *
 * A measurement above its entry fails: the work grew. A measurement below its
 * entry fails too: the entry is stale, and a budget nobody reaches is a budget
 * that no longer guards anything, so the number is lowered in the change that
 * lowers the work. A counter the measurement finds and the file does not hold
 * fails as unlisted, so a new measured path cannot enter the tree unexplained.
 *
 * An entry the run did not measure is reported, never silently accepted: a
 * caller that skips a counter names it, and a name nobody measures any more is a
 * stale entry.
 *
 * The file is written by hand, so it is parsed by a schema rather than by
 * hand-written checks: `zod` (already a dependency) states the whole contract in
 * one place, and a refusal names the field that broke it. `measuredOn` is a real
 * calendar day in `YYYY-MM-DD` — a blank string is not a day.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** The file the budgets are written in, as a path from the repository root. */
export const SQL_BUDGET_FILE = '.architecture/sql-budgets.json';

/** What an entry's number counts: the product's statements, or the rows they returned. */
export type SqlBudgetUnit = 'statements' | 'rows';

/** One measured counter and the number it may not pass. */
export interface SqlBudgetEntry {
  /** The counter's name, as the measurement spells it (`fill.planning.read@12`). */
  readonly counter: string;
  /** The most the counter may measure: statements, or rows where the entry says so. */
  readonly statements: number;
  /** What the number counts. An entry that leaves it out counts statements. */
  readonly unit?: SqlBudgetUnit;
  /** Why the number is that number: the work behind it and the change that measured it. */
  readonly note: string;
}

/** The checked-in file. */
export interface SqlBudgetFile {
  readonly version: 1;
  /** The day the numbers were measured, `YYYY-MM-DD`. */
  readonly measuredOn: string;
  /** Where the numbers were measured: the machine, the box and the mode. */
  readonly environment: string;
  readonly entries: readonly SqlBudgetEntry[];
}

/** How a measurement and the file differ. */
export type SqlBudgetProblemKind = 'exceeded' | 'stale' | 'unlisted' | 'unmeasured';

/** One difference, with the counter it is about. */
export interface SqlBudgetProblem {
  readonly kind: SqlBudgetProblemKind;
  readonly counter: string;
  readonly message: string;
}

/** A file that cannot be read as a budget file: what is wrong, and where. */
export interface SqlBudgetRefusal {
  readonly file: string;
  readonly message: string;
}

const entrySchema = z.strictObject({
  counter: z.string().min(1),
  statements: z.int().min(0),
  unit: z.enum(['statements', 'rows']).optional(),
  note: z.string().refine(value => value.trim() !== '', 'a note states why the number is that number'),
});

const fileSchema = z.strictObject({
  version: z.literal(1),
  measuredOn: z.iso.date(),
  environment: z.string().min(1),
  entries: z.array(entrySchema),
});

/** The unit an entry states, so a message speaks about rows where the entry counts rows. */
export function unitOf(entry: SqlBudgetEntry): SqlBudgetUnit {
  return entry.unit ?? 'statements';
}

/** The path of a field as a person writes it: `entries[2].statements`. */
function fieldPath(path: readonly PropertyKey[]): string {
  let written = '';
  for (const key of path) {
    if (typeof key === 'number') written += `[${String(key)}]`;
    else written += written === '' ? String(key) : `.${String(key)}`;
  }
  return written === '' ? 'the budget file' : written;
}

/**
 * Reads one budget file. It is data a person edits by hand, so every way it can
 * be wrong is refused by name rather than read as something it is not.
 */
export function readSqlBudgetFile(file: string, text: string): { readonly ok: true; readonly budget: SqlBudgetFile } | { readonly ok: false; readonly refusal: SqlBudgetRefusal } {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (error) {
    return { ok: false, refusal: { file, message: `the budget file is not JSON: ${(error as Error).message}` } };
  }
  const result = fileSchema.safeParse(parsed);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${fieldPath(issue.path)}: ${issue.message}`)
      .join('; ');
    return { ok: false, refusal: { file, message } };
  }
  return { ok: true, budget: result.data };
}

/** Reads the budget file of a repository root. */
export function readSqlBudgets(root: string): { readonly ok: true; readonly budget: SqlBudgetFile } | { readonly ok: false; readonly refusal: SqlBudgetRefusal } {
  const file = `${root}/${SQL_BUDGET_FILE}`;
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (error) {
    return { ok: false, refusal: { file, message: `the budget file cannot be read: ${(error as Error).message}` } };
  }
  return readSqlBudgetFile(file, text);
}

/**
 * Compares what a run measured with what the file holds. `skipped` names the
 * counters this run did not measure on purpose (a mode that leaves the heavy
 * cases out); their entries are not compared, and every other counter the
 * measurement did not reach is unmeasured — a counter that disappeared.
 */
export function compareSqlBudgets(measured: ReadonlyMap<string, number>, budget: SqlBudgetFile, skipped: readonly string[] = []): readonly SqlBudgetProblem[] {
  const skippedNames = new Set(skipped);
  const problems: SqlBudgetProblem[] = [];
  const listed = new Map<string, SqlBudgetEntry>();
  for (const entry of budget.entries) {
    const previous = listed.get(entry.counter);
    if (previous !== undefined) {
      problems.push({ kind: 'unlisted', counter: entry.counter, message: `${entry.counter}: the budget file holds this counter twice (${String(previous.statements)} and ${String(entry.statements)}), and a counter is measured once` });
      continue;
    }
    listed.set(entry.counter, entry);
  }
  for (const [counter, statements] of measured) {
    const entry = listed.get(counter);
    if (entry === undefined) {
      problems.push({ kind: 'unlisted', counter, message: `${counter}: the measurement reaches ${String(statements)} statements and the budget file holds no entry, so a number nobody agreed to would stand unguarded` });
      continue;
    }
    const unit = unitOf(entry);
    if (statements > entry.statements) {
      problems.push({ kind: 'exceeded', counter, message: `${counter}: ${String(statements)} ${unit}, above its budget of ${String(entry.statements)} (${entry.note})` });
    } else if (statements < entry.statements) {
      problems.push({ kind: 'stale', counter, message: `${counter}: ${String(statements)} ${unit}, below its budget of ${String(entry.statements)}: the entry is stale, so lower it in this change (${entry.note})` });
    }
  }
  for (const entry of budget.entries) {
    if (measured.has(entry.counter) || skippedNames.has(entry.counter) || listed.get(entry.counter) !== entry) continue;
    problems.push({ kind: 'unmeasured', counter: entry.counter, message: `${entry.counter}: the budget file holds ${String(entry.statements)} statements and this run measured no such counter` });
  }
  return problems.sort((left, right) => (left.counter < right.counter ? -1 : left.counter > right.counter ? 1 : 0));
}

/** The problems as lines a reader acts on, in code-point order of the counters. */
export function sqlBudgetProblemLines(problems: readonly SqlBudgetProblem[]): string[] {
  return [...problems].sort((left, right) => (left.counter < right.counter ? -1 : left.counter > right.counter ? 1 : 0)).map((problem) => problem.message);
}
