#!/usr/bin/env bun
/**
 * The SQL budgets only shrink, as a command (madarch-uu83n): `bun run check` runs
 * the measurement gate, and CI runs this one beside it against the merge base.
 *
 *   bun scripts/check-sql-budget-base.ts                  the budgets against the merge base with origin/main
 *   bun scripts/check-sql-budget-base.ts --base <rev>     against the named revision
 *
 * A counter the branch raised, or one that now counts another unit, fails and
 * every failure names the budget file, the counter and both numbers; the command
 * exits 1. A branch that lowers a budget, or adds a counter, exits 0.
 */
import { resolve } from 'node:path';
import { sqlBudgetBaseGuard, sqlBudgetBasePasses, sqlBudgetBaseProblemLines } from './check/sql-budget/base.js';
import { SQL_BUDGET_FILE } from './check/sql-budget/budget.js';
import { repositoryRoot } from './check/architecture/sources.js';

const USAGE = [
  'the SQL budgets only shrink, held against the branch\'s merge base',
  '',
  '  bun scripts/check-sql-budget-base.ts                 compare with the merge base of HEAD and origin/main',
  '  bun scripts/check-sql-budget-base.ts --base <rev>    compare with the named revision',
].join('\n');

function main(argv: readonly string[]): number {
  let base: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === '--help' || argument === '-h') { console.log(USAGE); return 0; }
    if (argument === '--base') {
      base = argv[index + 1];
      if (base === undefined) { console.log(USAGE); return 2; }
      index += 1;
      continue;
    }
    console.log(USAGE);
    return 2;
  }
  const report = sqlBudgetBaseGuard(base === undefined ? {} : { base });
  const problems = sqlBudgetBaseProblemLines(report);
  for (const line of problems) console.log(line);
  if (problems.length > 0) return 1;
  console.log(`sql budgets: no counter rose since ${report.base}${report.baseHasBudget ? '' : ` (which holds no ${SQL_BUDGET_FILE})`}; ${resolve(repositoryRoot(), SQL_BUDGET_FILE)}`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
