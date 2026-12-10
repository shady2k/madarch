/**
 * The locale coverage gate (ALX-3463): a page asks `t(...)` for a word, and the gate refuses a word one of the two
 * catalogues cannot answer — so a raw `common.saving` cannot reach the reader through a button's text, its disabled
 * reason, an aria-label or a title.
 *
 * The scan is read from the syntax tree, so the shapes a page writes matter and each has its case here: a comparison in a
 * conditional is not a key, the two branches are; a template contributes its prefix; an options object's strings are not
 * keys; and a wrapper over `t` is seen through rather than trusted. The gate's own refusals are checked end to end on a
 * fixture repository, so the check that has been adopted is the check that runs.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  answers, callSites, I18N_CATALOGUES, type I18nLanguage, isInterfaceSource, leafKeys, readCatalogue, scanI18n,
} from '../scripts/check/architecture/i18n.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const repository = resolve(import.meta.dir, '..');
const catalogue = (language: I18nLanguage): Set<string> => readCatalogue(join(repository, I18N_CATALOGUES[language]));
const catalogues = (): Record<I18nLanguage, Set<string>> => ({ en: catalogue('en'), ru: catalogue('ru') });
/** The keys a snippet asks for, as the check reads them. */
const keysOf = (source: string): string[] => callSites('wiki/app/src/fixture.tsx', source).sites.map(site => site.key);
const refused = (source: string, words = catalogues()): string[] =>
  scanI18n([{ file: 'wiki/app/src/fixture.tsx', source }], words).map(finding => `${finding.rule}:${finding.key}:${finding.language}`);

/** A fixture repository the check reads as its own root. */
function fixture(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-i18n-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** The check's exit status and streams for one root. */
function runCheck(root: string): { status: number; stdout: string; stderr: string } {
  const script = join(repository, 'scripts', 'check-i18n-coverage.ts');
  try {
    const stdout = execFileSync(process.execPath, [script], {
      cwd: repository, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, MADARCH_I18N_CHECK_ROOT: root },
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const held = error as { status?: number; stdout?: string; stderr?: string };
    return { status: held.status ?? -1, stdout: held.stdout ?? '', stderr: held.stderr ?? '' };
  }
}

describe('a catalogue answers a key', () => {
  test('a whole key, or its numbered plural forms', () => {
    const words = new Set(leafKeys({ a: { b: 'x' }, n_one: 'one', n_other: 'other' }));
    expect(answers(words, 'a.b')).toBe(true);
    expect(answers(words, 'n')).toBe(true);
    expect(answers(words, 'a.c')).toBe(false);
  });

  test('only the app\u2019s own pages are read, never its tests or its catalogues', () => {
    expect(isInterfaceSource('wiki/app/src/components/prepare.tsx')).toBe(true);
    expect(isInterfaceSource('wiki/app/src/i18n.ts')).toBe(true);
    expect(isInterfaceSource('wiki/app/src/i18n.test.ts')).toBe(false);
    expect(isInterfaceSource('wiki/app/src/components/run.test.tsx')).toBe(false);
    expect(isInterfaceSource('wiki/app/src/locales/en.json')).toBe(false);
    expect(isInterfaceSource('src/adapters/postgres.ts')).toBe(false);
  });
});

describe('the keys a call site asks for', () => {
  test('a plain key, a short one, and a template\u2019s prefix', () => {
    expect(keysOf("const a = t('knowledge.source.open');")).toEqual(['knowledge.source.open']);
    expect(callSites('wiki/app/src/f.tsx', 'const a = t(`settings.roles.${role}`);').sites).toEqual([
      { file: 'wiki/app/src/f.tsx', line: 1, key: 'settings.roles.', prefix: true },
    ]);
  });

  test('a conditional contributes its branches and not the value it compares', () => {
    expect(keysOf("const a = t(option === 'true' ? 'authored.true' : 'authored.false');")).toEqual(['authored.true', 'authored.false']);
    expect(keysOf("const a = t(code === 'ru' ? 'navigation.russian' : 'navigation.english');"))
      .toEqual(['navigation.russian', 'navigation.english']);
  });

  test('a fallback between two words contributes both, and an index is not read as a key', () => {
    expect(keysOf("const a = t(planLabels[label] ?? 'journal.noDescription');")).toEqual(['journal.noDescription']);
    expect(keysOf("const a = t(snapshot === undefined ? 'knowledge.source.unavailable' : 'knowledge.source.retainedUnavailable');"))
      .toEqual(['knowledge.source.unavailable', 'knowledge.source.retainedUnavailable']);
  });

  test('an options object\u2019s strings are values, not keys', () => {
    expect(keysOf("const a = t('knowledge.source.failed', { message: failure, defaultValue: 'plain' });")).toEqual(['knowledge.source.failed']);
  });

  test('a wrapper over t is seen through rather than trusted', () => {
    const source = [
      'const say = (key: string, values: Record<string, string>) => t(key, { ...values });',
      'export const sentence = (code: string) => say(`loop.problemText.${code}`, {});',
    ].join('\n');
    expect(callSites('wiki/app/src/f.tsx', source).sites).toEqual([
      { file: 'wiki/app/src/f.tsx', line: 2, key: 'loop.problemText.', prefix: true },
    ]);
    // The call inside the wrapper is still a call the check cannot read: it is refused, not skipped.
    expect(callSites('wiki/app/src/f.tsx', source).unreadable).toEqual([{ line: 1, text: 'key', callee: 't' }]);
  });

  test('a call whose key no one can read is refused, never skipped', () => {
    expect(refused('const a = t(someVariable);')).toEqual(['unreadable-call:t(someVariable):en']);
    // A template that starts inside its substitution has no prefix to check, so it is refused too.
    expect(refused('const a = t(`${family}.word`);')).toEqual(['unreadable-call:t(`${family}.word`):en']);
  });
});

describe('a word one catalogue lacks', () => {
  test('is refused in the language that lacks it, with its file and line', () => {
    const words = { en: new Set(['known.word']), ru: new Set<string>() } as Record<I18nLanguage, Set<string>>;
    expect(refused("const a = t('known.word');", words)).toEqual(['missing-key:known.word:ru']);
    expect(refused("const a = t('absent.word');", words)).toEqual(['missing-key:absent.word:en', 'missing-key:absent.word:ru']);
  });

  test('a template family with no word at all is refused, and one with a word is kept', () => {
    const words = { en: new Set(['family.one']), ru: new Set(['family.two']) } as Record<I18nLanguage, Set<string>>;
    expect(refused('const a = t(`family.${key}`);', words)).toEqual([]);
    expect(refused('const a = t(`absent.${key}`);', words)).toEqual(['missing-prefix:absent.:en', 'missing-prefix:absent.:ru']);
  });
});

describe('the check as CI runs it', () => {
  const cataloguesOf = { 'wiki/app/src/locales/en.json': '{\n "common": {\n  "saving": "Saving…"\n }\n}\n',
    'wiki/app/src/locales/ru.json': '{\n "common": {\n  "saving": "Сохранение…"\n }\n}\n' };

  test('a page asking only for held words passes', () => {
    const root = fixture({ ...cataloguesOf, 'wiki/app/src/page.tsx': "export const a = t('common.saving');\n" });
    expect(runCheck(root)).toMatchObject({ status: 0 });
    expect(runCheck(root).stdout).toContain('1 interface files');
  });

  test('a page asking for a word one language lacks fails with its file and line', () => {
    const root = fixture({
      ...cataloguesOf,
      'wiki/app/src/locales/ru.json': '{\n "common": {\n }\n}\n',
      'wiki/app/src/page.tsx': "export const a = t('common.actionInProgress');\n",
    });
    const result = runCheck(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('wiki/app/src/page.tsx:1');
    expect(result.stderr).toContain('common.actionInProgress');
    expect(result.stderr).toContain('ru.json');
  });

  test('the negative fixture the check must refuse — an empty catalogue and a call it cannot read — passes only when fixed', () => {
    const broken = fixture({
      ...cataloguesOf,
      'wiki/app/src/locales/en.json': '{\n "common": {\n }\n}\n',
      'wiki/app/src/locales/ru.json': '{\n "common": {\n }\n}\n',
      'wiki/app/src/page.tsx': "export const a = t('common.saving');\nexport const b = t(held);\n",
    });
    const result = runCheck(broken);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the key common.saving is missing from en.json');
    expect(result.stderr).toContain('the key of t(held) cannot be read statically');
    expect(runCheck(fixture({ ...cataloguesOf, 'wiki/app/src/page.tsx': "export const a = t('common.saving');\n" })).status).toBe(0);
  });

  test('the app as it stands asks only for words both catalogues hold', () => {
    expect(scanI18n([{ file: 'wiki/app/src/components/prepare.tsx', source: readFileSync(join(repository, 'wiki/app/src/components/prepare.tsx'), 'utf8') }], catalogues()))
      .toEqual([]);
    // The two keys ALX-3463 found raw in the interface are words in both languages now.
    for (const language of ['en', 'ru'] as I18nLanguage[]) {
      for (const key of ['common.saving', 'common.actionInProgress']) expect([language, key, answers(catalogue(language), key)]).toEqual([language, key, true]);
    }
  });
});
