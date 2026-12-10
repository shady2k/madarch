/**
 * Locale coverage of the wiki app (ALX-3463): every key a page asks `t(...)` for must be a word both catalogues hold, so
 * no page can print a raw `common.saving` where a sentence belongs.
 *
 * The check is static and needs no browser and no model: it reads the call sites the way TypeScript parses them and the
 * catalogues as they stand, so a key that one language lacks — or that both lack — fails the build instead of reaching the
 * reader. The shape of a call matters: a conditional contributes its two branches, a comparison inside it contributes
 * nothing, and a key assembled from a template is checked by its prefix.
 *
 * A call whose key cannot be read at all (`t(someVariable)`) is refused unless its file and expression are listed in
 * `UNREADABLE_EXCEPTIONS`, with the reason the value is known to be a catalogue key and the words it can ask for. The list
 * is a fence, not a baseline: it names the three call sites that choose a word for the catalogue from a value the page
 * reads, and a new one has to be read here before it can pass.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript-api';

/** The interface's sources: the app's own pages, not its tests. */
export const I18N_SOURCE_ROOT = 'wiki/app/src';

/** The two catalogues the reader's language is chosen from (decision 0031). */
export const I18N_CATALOGUES = {
  en: 'wiki/app/src/locales/en.json',
  ru: 'wiki/app/src/locales/ru.json',
} as const;

export type I18nLanguage = keyof typeof I18N_CATALOGUES;

/**
 * The plural forms i18next asks a catalogue for. A key `prepare.fieldsN` is written as `fieldsN_one`, `fieldsN_few` and so
 * on, so a call site that names the bare key is covered by its numbered forms.
 */
const PLURAL_SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;

/** One call site: the key it asks for, and where it stands. */
export interface I18nCallSite {
  /** The path as the check reports it, relative to the repository root. */
  file: string;
  /** The 1-based line of the call. */
  line: number;
  /** The key the call asks for; a template's prefix ends in `.` and names a family of keys. */
  key: string;
  /** Whether `key` is a template's prefix rather than a whole key. */
  prefix: boolean;
}

/** A refusal: a key one language cannot answer. */
export interface I18nFinding {
  file: string;
  line: number;
  key: string;
  language: I18nLanguage;
  /** `missing-key` for a whole key, `missing-prefix` for a template family, `unreadable-call` for a key the check cannot see. */
  rule: 'missing-key' | 'missing-prefix' | 'unreadable-call';
}

/**
 * The calls whose key the check cannot read, each for a stated reason: the one place the app resolves a word through a
 * helper of its own rather than naming it, and the words it can ask for, so the fence is verified rather than opaque.
 */
export interface UnreadableException {
  /** Why the key cannot be read from the call. */
  readonly reason: string;
  /** The keys this call can ask for, checked against both catalogues. */
  readonly keys?: readonly string[];
  /** The key families this call can ask for; each prefix ends in `.`. */
  readonly prefixes?: readonly string[];
}

export const UNREADABLE_EXCEPTIONS: Readonly<Record<string, UnreadableException>> = {
  'wiki/app/src/components/relations.tsx: t(key)': {
    reason: 'a provenance sentence is written for the catalogue by a caller that passes already-chosen keys (provenanceParts)',
    prefixes: ['knowledge.details.'],
  },
  'wiki/app/src/components/problems.tsx: t(key)': {
    reason: 'the sentence of a problem is chosen from the code the engine sent (madarch-64o5.92), read against PROBLEM_TEXT_CODES',
    prefixes: ['loop.problemText.'],
  },
  'wiki/app/src/components/logs.tsx: t(counter.key)': {
    reason: 'the evidence figures are the module\'s own table, EVIDENCE_COUNTERS, whose keys are named below',
    keys: ['logs.evidence.vertices', 'logs.evidence.edges', 'logs.evidence.files', 'logs.evidence.bytes'],
  },
};

/** Every leaf path a catalogue holds, `a.b.c` for a nested word; the catalogue's own keys are the words the app can say. */
export function leafKeys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    leafKeys(child, prefix === '' ? key : `${prefix}.${key}`));
}

/** Whether a catalogue answers `key`: the word itself, or one of its plural forms. */
export function answers(words: ReadonlySet<string>, key: string): boolean {
  if (words.has(key)) return true;
  return PLURAL_SUFFIXES.some(suffix => words.has(`${key}_${suffix}`));
}

/** Whether a catalogue holds a word under a template's `prefix` (which ends in `.`). */
export function answersPrefix(words: ReadonlySet<string>, prefix: string): boolean {
  for (const word of words) if (word.startsWith(prefix)) return true;
  return false;
}

/** The text of a string literal, or `undefined` when the node is not one. */
function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

/**
 * The keys one argument expression asks for: a conditional contributes its branches, a comparison contributes nothing, and
 * a template contributes its prefix. Nothing is guessed: an expression with no key under these rules yields nothing, and the
 * call is then refused as one the check cannot read.
 */
function keysOfExpression(node: ts.Expression, gather: (key: string, prefix: boolean) => void): void {
  const literal = literalText(node);
  if (literal !== undefined) {
    if (literal !== '') gather(literal, false);
    return;
  }
  if (ts.isTemplateExpression(node)) {
    const head = node.head.text;
    // A template that starts inside the first substitution (`${a}.key`) has no prefix to check.
    if (head !== '') gather(head, true);
    return;
  }
  if (ts.isParenthesizedExpression(node)) {
    keysOfExpression(node.expression, gather);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    keysOfExpression(node.whenTrue, gather);
    keysOfExpression(node.whenFalse, gather);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    // A key chosen between two words (`a ?? 'x'`, `a || 'x'`), never a value compared against one.
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      keysOfExpression(node.left, gather);
      keysOfExpression(node.right, gather);
    }
    return;
  }
  if (ts.isElementAccessExpression(node)) {
    // `planLabels[entry.label] ?? 'journal.noDescription'` asks for one of a table's words, not for its index.
    keysOfExpression(node.expression, gather);
  }
}

/** Whether a call is the app asking for a word: `t(...)`, `i18n.t(...)`, or a helper in the file that forwards to `t`. */
function isTranslateCall(node: ts.CallExpression, translators: ReadonlySet<string>): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === 't' || translators.has(callee.text);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 't';
  return false;
}

/**
 * The names a file gives an alias of `t`: a variable bound to `t` itself, or one bound to a function that asks `t` for the
 * key of its own first parameter (`const say = (key, values) => t(key, values)`). A wrapper the check can see through is
 * read like the call inside it, so hiding a key behind one more function name does not hide it from the gate.
 *
 * A function type whose first parameter is named `key` is the same promise one level further out: the page hands its `t` to
 * such a callback (`provenanceParts(..., translate)`), and the words inside the callback are still the catalogue's.
 */
function translatorNames(parsed: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  /** Whether a call asks `t` for the word of this wrapper's own first parameter. */
  const forwards = (call: ts.CallExpression, first: string): boolean =>
    ts.isIdentifier(call.expression) && call.expression.text === 't'
    && call.arguments[0] !== undefined && ts.isIdentifier(call.arguments[0]!) && call.arguments[0]!.text === first;
  /** Whether a wrapper's body asks `t` for its first parameter anywhere: a call to the wrapper is then a call to `t`. */
  const forwardsToT = (body: ts.Node, first: string): boolean => {
    let found = false;
    const visit = (child: ts.Node): void => {
      if (found) return;
      if (ts.isCallExpression(child) && forwards(child, first)) {
        found = true;
        return;
      }
      ts.forEachChild(child, visit);
    };
    visit(body);
    return found;
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      const initializer = (node as ts.VariableDeclaration).initializer;
      if (initializer !== undefined && ts.isIdentifier(initializer) && initializer.text === 't') names.add(name);
      if (initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
        const first = initializer.parameters[0];
        if (first !== undefined && ts.isIdentifier(first.name) && forwardsToT(initializer.body, first.name.text)) names.add(name);
      }
      const type = node.type;
      if (type !== undefined && ts.isFunctionTypeNode(type)) {
        const first = type.parameters[0];
        if (first !== undefined && first.name.getText(parsed) === 'key') names.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return names;
}

/** Every word a source file asks for, with the line it asks on and every call the check could not read. */
export function callSites(file: string, source: string): { sites: I18nCallSite[]; unreadable: { line: number; text: string; callee: string }[] } {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const translators = translatorNames(parsed);
  const sites: I18nCallSite[] = [];
  const unreadable: { line: number; text: string; callee: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isTranslateCall(node, translators) && node.arguments.length > 0) {
      const argument = node.arguments[0]!;
      const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
      const calleeName = ts.isIdentifier(node.expression) ? node.expression.text : 't';
      let found = false;
      keysOfExpression(argument, (key, prefix) => {
        found = true;
        sites.push({ file, line, key, prefix });
      });
      if (!found) unreadable.push({ line, text: argument.getText(parsed), callee: calleeName });
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return { sites, unreadable };
}

/** Whether a path is one the check reads: the app's own pages, never its tests or its catalogues. */
export function isInterfaceSource(file: string): boolean {
  if (!file.startsWith(`${I18N_SOURCE_ROOT}/`)) return false;
  if (file.startsWith(`${I18N_SOURCE_ROOT}/locales/`)) return false;
  if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) return false;
  return file.endsWith('.ts') || file.endsWith('.tsx');
}

/** The refusals a file's calls earn against both catalogues. */
export function findingsFor(file: string, sites: readonly I18nCallSite[], catalogues: Readonly<Record<I18nLanguage, ReadonlySet<string>>>): I18nFinding[] {
  const findings: I18nFinding[] = [];
  for (const site of sites) {
    for (const language of Object.keys(catalogues) as I18nLanguage[]) {
      const words = catalogues[language];
      const held = site.prefix ? answersPrefix(words, site.key) : answers(words, site.key);
      if (!held) findings.push({ file, line: site.line, key: site.key, language, rule: site.prefix ? 'missing-prefix' : 'missing-key' });
    }
  }
  return findings;
}

/** The exception a call site is covered by, if any. */
function exceptionFor(file: string, callee: string, text: string): UnreadableException | undefined {
  return UNREADABLE_EXCEPTIONS[`${file}: ${callee}(${text})`];
}

/** The refusals of a whole scan: missing words, and the words an unreadable call's exception claims checked. */
export function scanI18n(
  files: readonly { file: string; source: string }[],
  catalogues: Readonly<Record<I18nLanguage, ReadonlySet<string>>>,
): I18nFinding[] {
  const findings: I18nFinding[] = [];
  for (const { file, source } of files) {
    const { sites, unreadable } = callSites(file, source);
    findings.push(...findingsFor(file, sites, catalogues));
    for (const call of unreadable) {
      const exception = exceptionFor(file, call.callee, call.text);
      if (exception === undefined) {
        findings.push({ file, line: call.line, key: `${call.callee}(${call.text})`, language: 'en', rule: 'unreadable-call' });
        continue;
      }
      // An exception states the words it stands for, so the fence itself is checked rather than taken on trust.
      const claimed = [
        ...(exception.keys ?? []).map(key => ({ key, prefix: false })),
        ...(exception.prefixes ?? []).map(key => ({ key, prefix: true })),
      ];
      for (const site of claimed) findings.push(...findingsFor(file, [{ ...site, file, line: call.line }], catalogues));
    }
  }
  return findings;
}

/** Every key a catalogue holds, read from the JSON file it is; a malformed catalogue is the caller's to report. */
export function readCatalogue(path: string): Set<string> {
  return new Set(leafKeys(JSON.parse(readFileSync(path, 'utf8'))));
}
