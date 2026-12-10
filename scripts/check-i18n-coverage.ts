#!/usr/bin/env bun
/**
 * Locale coverage gate (ALX-3463): every key the wiki app asks `t(...)` for must be a word both catalogues hold, and a call
 * whose key cannot be read statically is refused rather than skipped.
 *
 *   bun scripts/check-i18n-coverage.ts              refuse a key one language cannot answer
 *   bun scripts/check-i18n-coverage.ts --list       print every key the app asks for, with its call site
 *
 * The root is the repository this run reads; `MADARCH_I18N_CHECK_ROOT` points it at a fixture, so the gate's own refusals are
 * checked end to end without a copy of this module (`test/i18n-coverage.test.ts`).
 *
 * A raw key reaches the reader as the word `common.saving`, in a button's disabled reason, an aria-label or a title alike, so
 * the check reads every call site rather than the visible text alone. It is the app's `bun run check` and CI that run it
 * (`.github/workflows/ci.yml`), with the app and the product both green.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  callSites, I18N_CATALOGUES, I18N_SOURCE_ROOT, type I18nFinding, type I18nLanguage, isInterfaceSource, readCatalogue, scanI18n,
} from './check/architecture/i18n.js';

const USAGE = 'usage: check-i18n-coverage.ts [--list]';
const { values } = parseArgs({ options: { list: { type: 'boolean', default: false } } });

/** The repository this run reads. */
function repositoryRoot(env: Record<string, string | undefined> = process.env): string {
  return resolve(env['MADARCH_I18N_CHECK_ROOT'] ?? fileURLToPath(new URL('..', import.meta.url)));
}

/** Every source file of the interface, as the check reads it (the app's own pages, not its tests). */
function interfaceFiles(root: string): { file: string; source: string }[] {
  const read = (folder: string): { file: string; source: string }[] => {
    let entries: ReturnType<typeof readdirSync>;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return [];
      throw error;
    }
    return entries.flatMap(entry => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return read(path);
      const file = relative(root, path).split('\\').join('/');
      return isInterfaceSource(file) ? [{ file, source: readFileSync(path, 'utf8') }] : [];
    });
  };
  return read(join(root, I18N_SOURCE_ROOT));
}

/** A refusal in words the reader of the build log can act on. */
function describe(finding: I18nFinding): string {
  if (finding.rule === 'unreadable-call') {
    return `${finding.file}:${finding.line}: the key of ${finding.key} cannot be read statically; name it, or list the call in UNREADABLE_EXCEPTIONS`;
  }
  const kind = finding.rule === 'missing-prefix' ? `no word under the prefix ${finding.key}` : `the key ${finding.key}`;
  return `${finding.file}:${finding.line}: ${kind} is missing from ${finding.language}.json`;
}

function main(): void {
  const root = repositoryRoot();
  const catalogues = Object.fromEntries(
    (Object.keys(I18N_CATALOGUES) as I18nLanguage[]).map(language => [language, readCatalogue(join(root, I18N_CATALOGUES[language]))]),
  ) as Record<I18nLanguage, Set<string>>;
  const files = interfaceFiles(root);
  if (values.list === true) {
    for (const { file, source } of files) {
      for (const site of callSites(file, source).sites) {
        process.stdout.write(`${site.file}:${site.line}${site.prefix ? ' (prefix)' : ''} ${site.key}\n`);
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
