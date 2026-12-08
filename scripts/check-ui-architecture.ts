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
 * bun run check:ui                         compare findings with the frozen debt
 * bun scripts/check-ui-architecture.ts --prune
 *                                         remove resolved debt; refuse new debt
 * bun scripts/check-ui-architecture.ts --base-guard [--base <revision>]
 *                                         refuse baseline additions since base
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
import { compareUiDebt, debtKey, readUiBaseline, renderUiBaseline, scanUi, UI_BASELINE, UI_NO_BASELINE_RULES } from './check/architecture/ui.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const listPath = resolve(root, UI_BASELINE);
const USAGE = 'usage: check-ui-architecture.ts [--prune | --base-guard [--base <revision>]]';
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
    const paths = execFileSync('git', ['ls-tree', '--name-only', base, '--', UI_BASELINE], { cwd: root, encoding: 'utf8' }).trim();
    // The adoption commit introduces the frozen list; later commits may only shrink it.
    if (!paths) {
      console.log(`UI architecture: initial baseline adoption (no list at ${base})`);
      process.exit(0);
    }
    const previous = readUiBaseline(execFileSync('git', ['show', `${base}:${UI_BASELINE}`], { cwd: root, encoding: 'utf8' }));
    const comparison = compareUiDebt(listed, previous);
    for (const entry of comparison.added) console.error(`${resolve(root, entry.file)}:1: ${entry.rule}: baseline gained ${entry.subject} since ${base}`);
    process.exitCode = comparison.added.length > 0 ? 1 : 0;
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
    if (shape.includes('prune') && comparison.added.length === 0 && comparison.duplicated.length === 0) {
      writeFileSync(listPath, renderUiBaseline(found));
      console.log(`UI architecture: removed ${comparison.stale.length} resolved entries; ${found.length} remain`);
    } else {
      for (const entry of comparison.stale) console.error(`${listPath}:1: stale ${debtKey(entry)}; remove resolved debt with --prune`);
      process.exitCode = comparison.added.length + comparison.stale.length + comparison.duplicated.length > 0 ? 1 : 0;
      console.log(`UI architecture: ${found.length} violations found; ${listed.length} listed`);
    }
  }
} catch (error) {
  console.error(`${listPath}:1: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
