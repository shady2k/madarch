/**
 * The locale coverage gate (ALX-3463): a page asks `t(...)` for a word, and the gate refuses a word one of the two
 * catalogues cannot answer — so a raw `common.saving` cannot reach the reader through a button's text, its disabled
 * reason, an aria-label or a title.
 *
 * The scan is read from the syntax tree, so the shapes a page writes decide what is checked, and each shape has its case
 * here: a comparison in a conditional is not a key and its two branches are; a branch nothing can read is a refusal, not a
 * pass; a template is a mask of its literal parts, suffix included; an index into a table of the file's own contributes
 * every word of it; and a wrapper over `t` is read at its call sites. The gate's own refusals are checked end to end on a
 * fixture repository, so the check that has been adopted is the check that runs.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  answers, answersMask, callSites, I18N_CATALOGUES, type I18nLanguage, isInterfaceSource, leafKeys, readCatalogue, scanI18n,
  UNREADABLE_EXCEPTIONS, type UnreadableException,
} from '../scripts/check/architecture/i18n.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const repository = resolve(import.meta.dir, '..');
const catalogue = (language: I18nLanguage): Set<string> => readCatalogue(join(repository, I18N_CATALOGUES[language]));
const catalogues = (): Record<I18nLanguage, Set<string>> => ({ en: catalogue('en'), ru: catalogue('ru') });
/** The words a snippet asks for, as the check reads them. */
const keysOf = (source: string): string[] => callSites('wiki/app/src/fixture.tsx', source).sites.map(site => site.key);
/** The refusals a snippet earns, each as `rule:key` or `rule:key:language`. */
const refused = (
  source: string,
  words = catalogues(),
  exceptions: Readonly<Record<string, UnreadableException>> = {},
): string[] => scanI18n([{ file: 'wiki/app/src/fixture.tsx', source }], words, exceptions)
  .map(finding => `${finding.rule}:${finding.key}${finding.language === undefined ? '' : `:${finding.language}`}`);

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

describe('a catalogue answers a word', () => {
  test('a whole key, or its numbered plural forms, and no word that is null or empty', () => {
    const words = new Set(leafKeys({ a: { b: 'x' }, n_one: 'one', n_other: 'other', blank: '', missing: null }));
    expect([...words].sort()).toEqual(['a.b', 'n_one', 'n_other']);
    expect(answers(words, 'a.b')).toBe(true);
    expect(answers(words, 'n')).toBe(true);
    expect(answers(words, 'a.c')).toBe(false);
    expect(answers(words, 'blank')).toBe(false);
  });

  test('a mask is matched by every literal part of the template, its tail included', () => {
    const words = new Set(['kit.colours', 'settings.roles.admin.typo', 'settings.roles.admin.name']);
    expect(answersMask(words, 'kit.*')).toBe(true);
    expect(answersMask(words, 'settings.roles.*.typo')).toBe(true);
    expect(answersMask(words, 'settings.roles.*.absent')).toBe(false);
    expect(answersMask(words, 'absent.*')).toBe(false);
    // A tail after the substitution is part of what must exist: no word of `settings.roles.` ends in `.typo.extra`.
    expect(answersMask(words, 'settings.roles.*.typo.extra')).toBe(false);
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

describe('the words a call site asks for', () => {
  test('a plain key, a short one, and a template\u2019s mask', () => {
    expect(keysOf("const a = t('knowledge.source.open');")).toEqual(['knowledge.source.open']);
    expect(callSites('wiki/app/src/f.tsx', 'const a = t(`settings.roles.${role}`);').sites).toEqual([
      { file: 'wiki/app/src/f.tsx', line: 1, key: 'settings.roles.*', mask: true },
    ]);
  });

  test('a conditional contributes its branches and not the value it compares', () => {
    expect(keysOf("const a = t(option === 'true' ? 'authored.true' : 'authored.false');")).toEqual(['authored.true', 'authored.false']);
    expect(keysOf("const a = t(code === 'ru' ? 'navigation.russian' : 'navigation.english');"))
      .toEqual(['navigation.russian', 'navigation.english']);
  });

  test('a fallback contributes both sides, and an index, a property a call never reads, is no word', () => {
    expect(keysOf("const a = t(snapshot === undefined ? 'knowledge.source.unavailable' : 'knowledge.source.retainedUnavailable');"))
      .toEqual(['knowledge.source.unavailable', 'knowledge.source.retainedUnavailable']);
    // `counter.key` is a value the module's table holds, not a word the call names: it is refused, never guessed.
    expect(callSites('wiki/app/src/f.tsx', 'const a = t(counter.key);').unreadable).toEqual([{ line: 1, text: 'counter.key', callee: 't' }]);
  });

  test('a branch nothing can read is a refusal, not a pass through the branch that is a word', () => {
    expect(refused("const a = t(busy ? 'common.saving' : someMissingVariable);"))
      .toEqual(['unreadable-call:t(someMissingVariable)']);
    expect(refused("const a = t(dynamicKey ?? 'common.saving');")).toEqual(['unreadable-call:t(dynamicKey)']);
    expect(refused("const a = t(known || 'common.saving');")).toEqual(['unreadable-call:t(known)']);
  });

  test('an index into a table of the file\u2019s own contributes every word the table holds', () => {
    const source = [
      "const planLabels: Readonly<Record<string, string>> = {",
      "  'Read graph': 'journal.readGraph',",
      "  'Check evidence': 'journal.checkEvidence',",
      '};',
      "export const a = (label: string) => t(planLabels[label] ?? 'journal.noDescription');",
    ].join('\n');
    expect(keysOf(source)).toEqual(['journal.readGraph', 'journal.checkEvidence', 'journal.noDescription']);
    // A table the check cannot see into is a refusal of that branch, and the word beside it is still checked.
    expect(refused("const a = t(labelsFromSomewhere[label] ?? 'journal.noDescription');"))
      .toEqual(['unreadable-call:t(labelsFromSomewhere[label])']);
  });

  test('a column of the file\u2019s own table of rows contributes every literal it holds, mapped or looped over', () => {
    const source = [
      'const PARTS = [',
      "  { key: 'input', label: 'knowledge.fillRun.tokenCategories.input', paletteIndex: 1 },",
      "  { key: 'output', label: 'knowledge.fillRun.tokenCategories.output', paletteIndex: 2 },",
      '] as const;',
      'const COUNTERS: readonly { readonly field: string; readonly key: string }[] = [',
      "  { field: 'edges', key: 'logs.evidence.edges' },",
      '];',
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
      'export const b = (t: TFunction) => PARTS.flatMap((part) => [t(part.label)]);',
      'export const c = (t: TFunction) => PARTS.forEach((part) => { t(part.label); });',
      'export const d = (t: TFunction) => { for (const counter of COUNTERS) { t(counter.key); } };',
    ].join('\n');
    // Each iteration method is its own case: dropping one from the set the gate reads fails here.
    const read = keysOf(source);
    expect(read.filter(key => key === 'knowledge.fillRun.tokenCategories.input')).toHaveLength(3);
    expect(read.filter(key => key === 'knowledge.fillRun.tokenCategories.output')).toHaveLength(3);
    expect(read.filter(key => key === 'logs.evidence.edges')).toHaveLength(1);
  });

  test('a column one element of the table lacks, or states as no literal, is refused rather than half-read', () => {
    const missing = [
      'const PARTS = [',
      "  { key: 'input', label: 'common.saving' },",
      "  { key: 'output' },",
      '] as const;',
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(missing)).toEqual(['unreadable-call:t(part.label)']);
    const computed = [
      'const PARTS = [',
      "  { key: 'input', label: 'common.saving' },",
      "  { key: 'output', label: whichLabel() },",
      '] as const;',
      'export const a = (t: TFunction) => { for (const part of PARTS) { t(part.label); } };',
    ].join('\n');
    expect(refused(computed)).toEqual(['unreadable-call:t(part.label)']);
  });

  test('a table of rows the check cannot see into is refused: a spread, a non-object element, a shallow property', () => {
    const spread = [
      "const BASE = [{ label: 'common.saving' }] as const;",
      'const PARTS = [...BASE] as const;',
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(spread)).toEqual(['unreadable-call:t(part.label)']);
    const mixed = [
      "const PARTS = [{ label: 'common.saving' }, 7] as const;",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(mixed)).toEqual(['unreadable-call:t(part.label)']);
    const shallow = [
      "const PARTS = [{ label: { nested: 'common.saving' } }] as const;",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(shallow)).toEqual(['unreadable-call:t(part.label)']);
    const objectSpread = [
      "const BASE = { label: 'common.saving' } as const;",
      "const PARTS = [{ ...BASE }, { label: 'common.saving' }] as const;",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(objectSpread)).toEqual(['unreadable-call:t(part.label)']);
    const shorthand = [
      "const label = 'common.saving';",
      'const PARTS = [{ label }, { label }] as const;',
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(shorthand)).toEqual(['unreadable-call:t(part.label)']);
  });

  test('a table the file writes to after declaring it is refused, so no word written later escapes the check', () => {
    const pushed = [
      "const PARTS = [{ label: 'common.saving' }];",
      "PARTS.push({ label: 'common.absent' });",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(pushed)).toEqual(['unreadable-call:t(part.label)']);
    const assigned = [
      "const PARTS = [{ label: 'common.saving' }];",
      "PARTS[0].label = 'common.absent';",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(assigned)).toEqual(['unreadable-call:t(part.label)']);
    const passed = [
      "const PARTS = [{ label: 'common.saving' }] as const;",
      'export const a = (t: TFunction, take: (rows: unknown) => void) => { take(PARTS); return PARTS.map((part) => t(part.label)); };',
    ].join('\n');
    expect(refused(passed)).toEqual(['unreadable-call:t(part.label)']);
    // A `let` is a table that can change: only a `const` stands still.
    const mutable = [
      "let PARTS = [{ label: 'common.saving' }];",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    expect(refused(mutable)).toEqual(['unreadable-call:t(part.label)']);
  });

  test('the name resolves to its own declaration, so another parameter named part is no read of the table', () => {
    // The table's own name taken by a parameter of the same name: the call reads the parameter, not the module's array.
    const shadowedTable = [
      "const PARTS = [{ label: 'common.saving' }] as const;",
      'export function render(PARTS: readonly { label: string }[], t: TFunction) { return PARTS.map((part) => t(part.label)); }',
    ].join('\n');
    expect(refused(shadowedTable)).toEqual(['unreadable-call:t(part.label)']);
    // A same-named parameter of a callback the gate does not read binds nothing: the outer `part` is not what it reads.
    const nested = [
      "const PARTS = [{ label: 'common.saving' }] as const;",
      'export const a = (t: TFunction, other: readonly { label: string }[]) => PARTS.map((part) => other.filter((part) => t(part.label)));',
    ].join('\n');
    expect(refused(nested)).toEqual(['unreadable-call:t(part.label)']);
    // A table of words is read the same way.
    const words = [
      "const planLabels = { read: 'journal.readGraph' };",
      'export function f(planLabels: Readonly<Record<string, string>>, label: string, t: TFunction) { return t(planLabels[label] ?? \'journal.noDescription\'); }',
    ].join('\n');
    expect(refused(words)).toEqual(['unreadable-call:t(planLabels[label])']);
  });

  test('a column of the table the check reads still has to be a word both catalogues hold', () => {
    const source = [
      "const PARTS = [{ label: 'common.saving' }, { label: 'common.absent' }] as const;",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
    ].join('\n');
    const words = { en: new Set(['common.saving']), ru: new Set(['common.saving']) } as Record<I18nLanguage, Set<string>>;
    expect(refused(source, words)).toEqual(['missing-key:common.absent:en', 'missing-key:common.absent:ru']);
  });

  test('a parameter that merely reuses the name of a loop variable is no read of the table', () => {
    const source = [
      "const PARTS = [{ label: 'common.saving' }] as const;",
      'export const a = (t: TFunction) => PARTS.map((part) => t(part.label));',
      'export const b = (t: TFunction, part: string) => t(part.label);',
    ].join('\n');
    expect(refused(source)).toEqual(['unreadable-call:t(part.label)']);
  });

  test('an options object\u2019s strings are values, never keys', () => {
    expect(keysOf("const a = t('knowledge.source.failed', { message: failure, defaultValue: 'plain' });")).toEqual(['knowledge.source.failed']);
  });

  test('a template whose first substitution precedes any point is refused', () => {
    expect(callSites('wiki/app/src/f.tsx', 'const a = t(`s${x}`);').sites).toEqual([]);
    expect(refused('const a = t(`s${x}`);')).toEqual(['unreadable-call:t(`s${x}`)']);
    expect(refused('const a = t(`${family}.word`);')).toEqual(['unreadable-call:t(`${family}.word`)']);
  });

  test('an empty key asked for is a refusal, not a word', () => {
    expect(refused("const a = t('');")).toEqual(["unreadable-call:t('')"]);
  });
});

describe('a wrapper over t is read at its call sites', () => {
  const wrapper = [
    'const say = (key: string, values: Record<string, string>) => t(key, { ...values });',
    'export const sentence = (code: string) => say(`loop.problemText.${code}`, {});',
    'export const fixed = (code: string) => say(`loop.problemText.${code}.missing`, {});',
  ].join('\n');

  test('the caller\u2019s argument stands in the wrapper\u2019s parameter, and the body is no call site of its own', () => {
    const read = callSites('wiki/app/src/f.tsx', wrapper);
    expect(read.sites).toEqual([
      { file: 'wiki/app/src/f.tsx', line: 2, key: 'loop.problemText.*', mask: true },
      { file: 'wiki/app/src/f.tsx', line: 3, key: 'loop.problemText.*.missing', mask: true },
    ]);
    // The wrapper's own `t(key)` is a placeholder, not a word the page prints: it is not refused, and not a site.
    expect(read.unreadable).toEqual([]);
  });

  test('a wrapper with a template in its body is read with the caller\u2019s literal in place of the parameter', () => {
    const source = [
      'const state = (key: string): string => t(`kit.${key}`);',
      "export const a = () => state('colours');",
      'export const b = (name: string) => state(name);',
    ].join('\n');
    expect(keysOf(source)).toEqual(['kit.colours', 'kit.*']);
  });

  test('a call through a wrapper cannot hide an absent word a catalogue lacks', () => {
    const words = { en: new Set(['kit.colours']), ru: new Set(['kit.colours']) } as Record<I18nLanguage, Set<string>>;
    expect(refused("const state = (key: string): string => t(`kit.${key}`);\nexport const a = () => state('absent');", words))
      .toEqual(['missing-key:kit.absent:en', 'missing-key:kit.absent:ru']);
  });

  test('a function declaration, a destructured t and getFixedT are all the page asking for a word', () => {
    const source = [
      'function say(key: string): string { return t(key); }',
      'const { t: translate } = useTranslation();',
      'const fixed = i18n.getFixedT(null);',
      "export const a = () => [say('one.known'), translate('two.known'), fixed('three.known'), i18n.t('four.known')];",
    ].join('\n');
    expect(keysOf(source)).toEqual(['one.known', 'two.known', 'three.known', 'four.known']);
  });

  test('a plain callback whose parameter happens to be named key is not a translator', () => {
    const source = [
      'export const page = (onSelect: (key: string) => void, lookup: (key: string) => Item | undefined) => {',
      '  onSelect(id);',
      '  lookup(id);',
      '};',
    ].join('\n');
    expect(callSites('wiki/app/src/f.tsx', source)).toEqual({ sites: [], unreadable: [] });
    // One that promises a string for a key is the page's own `t`, and its words are checked.
    expect(keysOf('export const page = (translate: (key: string, values: Record<string, string>) => string) => translate(\'known.word\');'))
      .toEqual(['known.word']);
  });

  test('a JSX i18nKey is a word the gate reads, and a dynamic one is refused', () => {
    expect(keysOf("export const a = () => <Trans i18nKey=\"knowledge.source.open\" />;")).toEqual(['knowledge.source.open']);
    expect(refused('export const a = () => <Trans i18nKey={dynamic} />;')).toEqual(['unreadable-call:i18nKey({dynamic})']);
  });
});

describe('a word one catalogue lacks', () => {
  test('is refused in the language that lacks it, with its file and line', () => {
    const words = { en: new Set(['known.word']), ru: new Set<string>() } as Record<I18nLanguage, Set<string>>;
    expect(refused("const a = t('known.word');", words)).toEqual(['missing-key:known.word:ru']);
    expect(refused("const a = t('absent.word');", words)).toEqual(['missing-key:absent.word:en', 'missing-key:absent.word:ru']);
  });

  test('a mask with no word under it is refused in both languages', () => {
    const words = { en: new Set(['family.one']), ru: new Set(['family.two']) } as Record<I18nLanguage, Set<string>>;
    expect(refused('const a = t(`family.${key}`);', words)).toEqual([]);
    expect(refused('const a = t(`absent.${key}`);', words)).toEqual(['missing-mask:absent.*:en', 'missing-mask:absent.*:ru']);
    expect(refused('const a = t(`family.${key}.typo`);', words)).toEqual(['missing-mask:family.*.typo:en', 'missing-mask:family.*.typo:ru']);
  });

  test('an exception is matched by its own place, its words are checked, and one that no longer stands is reported', () => {
    const words = { en: new Set(['logs.evidence.vertices']), ru: new Set(['logs.evidence.vertices']) } as Record<I18nLanguage, Set<string>>;
    const exceptions: Record<string, UnreadableException> = {
      'wiki/app/src/fixture.tsx:2: t(counter.key)': { reason: 'the module holds the words', keys: ['logs.evidence.vertices'] },
    };
    expect(refused('const a = 1;\nconst b = t(counter.key);', words, exceptions)).toEqual([]);
    // The same call one line later is not the call the exception names, and the exception that no longer stands is said.
    expect(refused('const a = 1;\nconst b = 2;\nconst c = t(counter.key);', words, exceptions))
      .toEqual(['unreadable-call:t(counter.key)', 'stale-exception:t(counter.key)']);
    // A word the exception claims that a catalogue lacks is refused like any other.
    expect(refused('const a = 1;\nconst b = t(counter.key);', { en: new Set<string>(), ru: new Set<string>() }, exceptions))
      .toEqual(['missing-key:logs.evidence.vertices:en', 'missing-key:logs.evidence.vertices:ru']);
    // An exception left standing where no call is refused any more is itself a refusal.
    expect(refused('const a = 1;', words, exceptions)).toEqual(['stale-exception:t(counter.key)']);
  });
});

describe('the check as CI runs it', () => {
  const cataloguesOf = {
    'wiki/app/src/locales/en.json': '{\n "common": {\n  "saving": "Saving…"\n }\n}\n',
    'wiki/app/src/locales/ru.json': '{\n "common": {\n  "saving": "Сохранение…"\n }\n}\n',
  };

  test('a page asking only for held words passes', () => {
    const root = fixture({ ...cataloguesOf, 'wiki/app/src/page.tsx': "export const a = t('common.saving');\n" });
    const result = runCheck(root);
    expect(result).toMatchObject({ status: 0 });
    expect(result.stdout).toContain('1 interface files');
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

  test('a moved or empty source folder fails instead of answering that nothing asks for words', () => {
    const moved = runCheck(fixture({ 'wiki/app/page.tsx': "export const a = t('common.saving');\n" }));
    expect(moved.status).toBe(1);
    expect(moved.stderr).toContain('no interface sources at');
    const empty = runCheck(fixture({ 'wiki/app/src/components/.keep': '' }));
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('no interface sources under');
  });

  test('--list prints the words in file order, and --help says how to run it', () => {
    const root = fixture({
      ...cataloguesOf,
      'wiki/app/src/b.tsx': "export const b = t('common.saving');\n",
      'wiki/app/src/a.tsx': "export const a = t(`common.${key}`);\n",
    });
    const script = join(repository, 'scripts', 'check-i18n-coverage.ts');
    const listed = execFileSync(process.execPath, [script, '--list'], {
      cwd: repository, encoding: 'utf8', env: { ...process.env, MADARCH_I18N_CHECK_ROOT: root },
    });
    expect(listed.split('\n').slice(0, 2)).toEqual(['wiki/app/src/a.tsx:1 (mask) common.*', 'wiki/app/src/b.tsx:1 common.saving']);
    const help = execFileSync(process.execPath, [script, '--help'], { cwd: repository, encoding: 'utf8' });
    expect(help).toContain('usage: check-i18n-coverage.ts [--list]');
  });

  test('a page reading its own table of rows passes, and the exception list stands empty', () => {
    const root = fixture({
      ...cataloguesOf,
      'wiki/app/src/page.tsx': [
        "const PARTS = [{ label: 'common.saving' }] as const;",
        'export const a = (t: (key: string) => string) => PARTS.map((part) => t(part.label));',
      ].join('\n'),
    });
    expect(runCheck(root).status).toBe(0);
    expect(Object.keys(UNREADABLE_EXCEPTIONS)).toEqual([]);
  });

  test('the app as it stands asks only for words both catalogues hold', () => {
    const result = runCheck(repository);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^\d+ interface files ask only for words both catalogues hold\n$/u);
    // The two keys ALX-3463 found raw in the interface are words in both languages now.
    for (const language of ['en', 'ru'] as I18nLanguage[]) {
      for (const key of ['common.saving', 'common.actionInProgress']) {
        expect([language, key, answers(catalogue(language), key)]).toEqual([language, key, true]);
      }
    }
    // The table the journal page indexes into is read like any other call site.
    const journal = readFileSync(join(repository, 'wiki/app/src/components/agent-journal.tsx'), 'utf8');
    expect(callSites('wiki/app/src/components/agent-journal.tsx', journal).sites.map(site => site.key))
      .toContain('journal.readGraph');
    // A table of rows is read through its column with no exception standing for it: both pages that name their words that
    // way refuse nothing, so the catalogue check above has seen their columns.
    for (const page of ['components/run.tsx', 'components/logs.tsx', 'kit-page.tsx']) {
      expect([page, callSites(`wiki/app/src/${page}`, readFileSync(join(repository, 'wiki/app/src', page), 'utf8')).unreadable])
        .toEqual([page, []]);
    }
    expect(Object.keys(UNREADABLE_EXCEPTIONS)).toEqual([]);
  });
});
