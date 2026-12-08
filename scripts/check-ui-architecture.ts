#!/usr/bin/env bun
/**
 * UI-kit boundary for non-test wiki/app/src TSX outside components/ui.
 * Dialog surfaces inside the kit are also checked: only their body may scroll.
 * Sidebar entries must declare the icon rendered by the shared navigation kit.
 *
 * The app's own pictures are refused (ALX-2784, PR B): an SVG or canvas element, a factory that makes one
 * (`createElementNS`, a drawing `document.createElement`, `getContext`, `OffscreenCanvas`), SVG or canvas markup written as
 * a string, and an import of the kit's drawing primitives into a page module outside the kit. A page shows its picture
 * through its `diagram` section's registered renderer (decision 0036, sections 7 and 8), and those four rules take no
 * baseline: a self-written renderer is fixed, never listed.
 *
 * The page ratchet (ALX-3183): `app.tsx` draws no page of its own beside the product's templates. Its page slot is counted,
 * the kit's review surface is the one page allowed, and the count stands frozen in `.architecture/ui-template-pages.json`;
 * it only shrinks, so a hand-written page cannot come back through the frame.
 *
 * bun run check:ui                         compare findings with the frozen debt
 * bun scripts/check-ui-architecture.ts --prune
 *                                         remove resolved debt and record the smaller page count; refuse new debt
 * bun scripts/check-ui-architecture.ts --base-guard [--base <revision>]
 *                                         refuse baseline additions and a grown page count since base
 *
 * Root and wiki `bun run check` run the comparison. CI also runs the guard via
 * `check:architecture-base`. The first adoption may introduce the list when the
 * base has none; later changes only remove entries. New violations must be fixed,
 * never accepted by regenerating the list. Entries use normalized node hashes
 * plus occurrence numbers (component names for local components), not line
 * numbers, so unrelated line shifts do not force baseline changes.
 *
 * Tests: bun test test/ui-architecture.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
  compareUiDebt, debtKey, readTemplatePageBudget, readUiBaseline, renderTemplatePageBudget, renderUiBaseline, scanUi,
  TEMPLATE_PAGE_BASELINE, TEMPLATE_PAGE_FILE, templatePages, UI_BASELINE, UI_NO_BASELINE_RULES,
} from './check/architecture/ui.js';

// The repository this run reads; a test names a fixture of its own through the variable, so the gate's own refusals are
// checked end to end without a copy of this module.
const root = process.env['MADARCH_UI_CHECK_ROOT'] ?? fileURLToPath(new URL('..', import.meta.url));
const listPath = resolve(root, UI_BASELINE);
const USAGE = 'usage: check-ui-architecture.ts [--prune | --base-guard [--base <revision>]]';
const budgetPath = resolve(root, TEMPLATE_PAGE_BASELINE);
const appPath = resolve(root, TEMPLATE_PAGE_FILE);

/** The pages the app writes in its page slot, read from `app.tsx` as it stands. */
function writtenPages() {
  return templatePages(readFileSync(appPath, 'utf8'), TEMPLATE_PAGE_FILE);
}

/** The frozen count, refusing a repository that has not adopted the ratchet yet. */
function readBudget(): number {
  try {
    return readTemplatePageBudget(readFileSync(budgetPath, 'utf8'));
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      throw new Error(`the page ratchet has no frozen count at ${TEMPLATE_PAGE_BASELINE}; write it with --prune`);
    }
    throw error;
  }
}

/** Every page written beside the templates, as a finding at the line it is written on. */
function reportPages(pages: readonly { readonly component: string; readonly line: number }[]): void {
  for (const page of pages) {
    console.error(`${appPath}:${page.line}: ui-template-ratchet: ${page.component} is a page written in the app, and the product's templates draw the pages; write the template, or fix the page slot`);
  }
}

try {
  // The flags are read with `parseArgs`; the shape of a run — none, `--prune`, or the guard with its revision — is the
  // command's own rule, and anything else is refused with this usage.
  const { tokens } = parseArgs({
    args: process.argv.slice(2),
    options: { prune: { type: 'boolean' }, 'base-guard': { type: 'boolean' }, base: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const shape: string[] = [];
  let revision: string | undefined;
  for (const token of tokens) {
    if (token.kind === 'option' && token.name !== 'base') {
      if (token.name === 'help' || token.name === 'prune' || token.name === 'base-guard') {
        shape.push(token.name);
        continue;
      }
    }
    if (token.kind === 'option' && token.name === 'base') {
      if (typeof token.value !== 'string') throw new Error(USAGE);
      revision = token.value;
      shape.push('base', token.value);
      continue;
    }
    throw new Error(USAGE);
  }
  if (shape.length === 1 && shape[0] === 'help') {
    console.log(USAGE);
    process.exit(0);
  }
  const valid = shape.length === 0 || (shape.length === 1 && ['prune', 'base-guard'].includes(shape[0]!)) ||
    (shape.length === 3 && shape[0] === 'base-guard' && shape[1] === 'base' && !shape[2]!.startsWith('-'));
  if (!valid) throw new Error(USAGE);
  const listed = readUiBaseline(readFileSync(listPath, 'utf8'));
  if (shape.includes('base-guard')) {
    const base = revision ?? execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { cwd: root, encoding: 'utf8' }).trim();
    if (!base) throw new Error('--base requires a revision');
    const readAtBase = (path: string): string | null => {
      const held = execFileSync('git', ['ls-tree', '--name-only', base, '--', path], { cwd: root, encoding: 'utf8' }).trim();
      return held === '' ? null : execFileSync('git', ['show', `${base}:${path}`], { cwd: root, encoding: 'utf8' });
    };
    // The adoption commit introduces the frozen list; later commits may only shrink it.
    let listFailure = false;
    const listAtBase = readAtBase(UI_BASELINE);
    if (listAtBase === null) {
      console.log(`UI architecture: initial baseline adoption (no list at ${base})`);
    } else {
      const comparison = compareUiDebt(listed, readUiBaseline(listAtBase));
      for (const entry of comparison.added) console.error(`${resolve(root, entry.file)}:1: ${entry.rule}: baseline gained ${entry.subject} since ${base}`);
      listFailure = comparison.added.length > 0;
    }
    // The page ratchet is a count, and a count only shrinks. A base that holds no count is the adoption, and the adoption
    // starts at zero: a first budget above zero would let a page the templates do not draw through with a matching count.
    let pageFailure = false;
    const countAtBase = readAtBase(TEMPLATE_PAGE_BASELINE);
    const pageCount = readBudget();
    if (countAtBase === null) {
      if (pageCount !== 0) {
        pageFailure = true;
        console.error(`${budgetPath}:1: ui-template-ratchet: the page count is adopted at ${String(pageCount)} and the adoption starts at zero; a page the templates do not draw is not a starting point`);
      }
    } else if (pageCount > readTemplatePageBudget(countAtBase)) {
      pageFailure = true;
      console.error(`${budgetPath}:1: ui-template-ratchet: the frozen count grew by ${String(pageCount - readTemplatePageBudget(countAtBase))} since ${base}; the count only shrinks`);
    }
    // The list's findings and the page count are two refusals: neither one hides the other.
    process.exitCode = pageFailure || listFailure ? 1 : 0;
  } else {
    const found = scanUi(root);
    const comparison = compareUiDebt(found, listed);
    const locations = new Map(found.map(entry => [debtKey(entry), entry.line]));
    for (const entry of comparison.added) {
      const advice = UI_NO_BASELINE_RULES.includes(entry.rule)
        ? `${resolve(root, entry.file)}:${locations.get(debtKey(entry))}: ${entry.rule}: the app draws a picture of its own here; a page shows its picture through its diagram section's registered renderer`
        : `${resolve(root, entry.file)}:${locations.get(debtKey(entry))}: ${entry.rule}: new UI debt ${entry.subject}; compose components/ui instead`;
      console.error(advice);
    }
    for (const entry of comparison.duplicated) console.error(`${listPath}:1: duplicate ${debtKey(entry)}`);
    const budget = readBudget();
    const pages = writtenPages();
    const grown = Math.max(0, pages.length - budget);
    const spent = Math.max(0, budget - pages.length);
    reportPages(pages.slice(budget));
    if (spent > 0) console.error(`${budgetPath}:1: ui-template-ratchet: the frozen count is ${String(budget)} and the app writes ${String(pages.length)}; record the smaller count with --prune`);
    // `--prune` is what writes a smaller list and a smaller count down; a new entry, a duplicate, or a page the frozen count
    // does not hold is no reason to run it and no reason it may overwrite either file.
    const blocked = comparison.added.length + comparison.duplicated.length > 0 || grown > 0;
    if (shape.includes('prune') && !blocked) {
      writeFileSync(listPath, renderUiBaseline(found));
      writeFileSync(budgetPath, renderTemplatePageBudget(pages.length));
      console.log(`UI architecture: removed ${comparison.stale.length} resolved entries; ${found.length} remain; ${pages.length} pages written by the app`);
    } else {
      for (const entry of comparison.stale) console.error(`${listPath}:1: stale ${debtKey(entry)}; remove resolved debt with --prune`);
      // Each way the app or the debt list breaks the ratchet is its own refusal: a smaller page count never pays for a new
      // entry of the debt list, and a new entry never pays for a spent count.
      process.exitCode = blocked || comparison.stale.length > 0 || spent > 0 ? 1 : 0;
      console.log(`UI architecture: ${found.length} violations found; ${listed.length} listed; ${pages.length} pages written by the app against a frozen ${budget}`);
    }
  }
} catch (error) {
  console.error(`${listPath}:1: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
