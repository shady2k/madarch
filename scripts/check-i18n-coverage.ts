#!/usr/bin/env bun
/**
 * Locale coverage gate (ALX-3463): every key the wiki app asks `t(...)` for must be a word both catalogues hold, and a call
 * whose key cannot be read statically is refused rather than skipped.
 *
 *   bun scripts/check-i18n-coverage.ts           refuse a word one language cannot answer
 *   bun scripts/check-i18n-coverage.ts --list    print every word the app asks for, with its call site
 *
 * The root is the repository this run reads; `MADARCH_I18N_CHECK_ROOT` points it at a fixture, so the gate's own refusals are
 * checked end to end without a copy of this module (`test/i18n-coverage.test.ts`).
 *
 * A raw key reaches the reader as the word `common.saving`, in a button's disabled reason, an aria-label or a title alike, so
 * the check reads every call site rather than the visible text alone. A run that finds no interface source at all fails: a
 * moved folder must not leave the gate green with nothing checked. It is the app's `bun run check` and CI that run it
 * (`wiki/app/package.json`, `.github/workflows/ci.yml`), and the root's `bun run check` runs it too.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  callSites, I18N_CATALOGUES, I18N_SOURCE_ROOT, type I18nFinding, type I18nLanguage, isInterfaceSource, readCatalogue, scanI18n,
} from './check/architecture/i18n.js';

const USAGE = 'usage: check-i18n-coverage.ts [--list]\n\n  --list  print every word the interface asks for, with its call site';
const { values } = parseArgs({ options: { list: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } });

/** The repository this run reads. */
function repositoryRoot(env: Record<string, string | undefined> = process.env): string {
  return resolve(env['MADARCH_I18N_CHECK_ROOT'] ?? fileURLToPath(new URL('..', import.meta.url)));
}

/** Every source file of the interface, as the check reads it (the app's own pages, not its tests), in code-point order. */
function interfaceFiles(root: string): { file: string; source: string }[] {
  const sources = join(root, I18N_SOURCE_ROOT);
  if (!existsSync(sources)) throw new Error(`no interface sources at ${sources}`);
  const read = (folder: string): { file: string; source: string }[] => {
    const entries = readdirSync(folder, { withFileTypes: true }).sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    return entries.flatMap(entry => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return read(path);
      const file = relative(root, path).split('\\').join('/');
      return isInterfaceSource(file) ? [{ file, source: readFileSync(path, 'utf8') }] : [];
    });
  };
  return read(sources);
}

/** A refusal in words the reader of the build log can act on. */
function describe(finding: I18nFinding): string {
  if (finding.rule === 'unreadable-call') {
    return `${finding.file}:${finding.line}: the key of ${finding.key} cannot be read statically; name it, or list the call in UNREADABLE_EXCEPTIONS`;
  }
  if (finding.rule === 'stale-exception') {
    return `${finding.file}:${finding.line}: UNREADABLE_EXCEPTIONS lists ${finding.key}, and no refused call stands there any more`;
  }
  const kind = finding.rule === 'missing-mask' ? `no word of the mask ${finding.key}` : `the key ${finding.key}`;
  return `${finding.file}:${finding.line}: ${kind} is missing from ${finding.language}.json`;
}

function main(): void {
  if (values.help === true) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const root = repositoryRoot();
  let files: { file: string; source: string }[];
  try {
    files = interfaceFiles(root);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(1);
  }
  if (files.length === 0) {
    process.stderr.write(`no interface sources under ${join(root, I18N_SOURCE_ROOT)}\n`);
    process.exit(1);
  }
  const catalogues = Object.fromEntries(
    (Object.keys(I18N_CATALOGUES) as I18nLanguage[]).map(language => [language, readCatalogue(join(root, I18N_CATALOGUES[language]))]),
  ) as Record<I18nLanguage, Set<string>>;
  if (values.list === true) {
    for (const { file, source } of files) {
      for (const site of callSites(file, source).sites) {
        process.stdout.write(`${site.file}:${site.line}${site.mask ? ' (mask)' : ''} ${site.key}\n`);
      }
    }
  }
  const findings = scanI18n(files, catalogues);
  if (findings.length > 0) {
    for (const finding of findings) process.stderr.write(`${describe(finding)}\n`);
    process.stderr.write(`${findings.length} locale refusals in ${files.length} interface files\n`);
    process.exit(1);
  }
  process.stdout.write(`${files.length} interface files ask only for words both catalogues hold\n`);
}

if (import.meta.main) main();
