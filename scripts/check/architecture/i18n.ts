/**
 * Locale coverage of the wiki app (ALX-3463): every key a page asks `t(...)` for must be a word both catalogues hold, so
 * no page can print a raw `common.saving` where a sentence belongs.
 *
 * The check is static and needs no browser and no model: it reads the call sites the way TypeScript parses them and the
 * catalogues as they stand, so a key that one language lacks — or that both lack — fails the build instead of reaching the
 * reader. The shape of a call matters, and every part of it has to be readable:
 *
 *   - a conditional contributes its two branches and not the value it compares;
 *   - a fallback (`??`, `||`) contributes both sides, and a side the check cannot read is a refusal, never a pass — a key
 *     hidden behind `busy ? 'common.saving' : someVariable` must not slip through on the branch that is a word;
 *   - a template is checked as a mask of its literal parts (`settings.roles.*.typo`), so a suffix after a substitution is
 *     part of what must exist, and a template whose first substitution comes before any `.` is refused;
 *   - an index into a table of words the file declares (`planLabels[entry.label]`) contributes every word of that table;
 *   - a wrapper over `t` (`const say = (key) => t(\`journal.${key}\`)`) is read at its call sites, with the caller's
 *     argument put in place of its parameter, so `say('missing')` asks for `journal.missing` rather than for a family.
 *
 * A call whose key cannot be read at all is refused unless its file, line and expression are listed in
 * `UNREADABLE_EXCEPTIONS`, with the reason the value is known to be a catalogue key and the words it can ask for. An
 * exception that no longer matches a refused call is itself reported, so the list cannot outlive what it stood for.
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

/** One word a call site asks for: a whole key, or a mask when the call builds the key from a value the page reads. */
export interface I18nWord {
  /** The key, or the mask when `mask` is set (`settings.roles.*` for a template). */
  key: string;
  /** Whether `key` is a mask of the call's literal parts rather than a whole key. */
  mask: boolean;
}

/** One call site: the word it asks for, and where it stands. */
export interface I18nCallSite extends I18nWord {
  /** The path as the check reports it, relative to the repository root. */
  file: string;
  /** The 1-based line of the call. */
  line: number;
}

/** A call whose key the check cannot read, as it stands in the source. */
export interface UnreadableCall {
  line: number;
  text: string;
  callee: string;
}

export type I18nRule = 'missing-key' | 'missing-mask' | 'unreadable-call' | 'stale-exception';

/** A refusal: a word a catalogue cannot answer, a call the check cannot read, or an exception that no longer matches. */
export interface I18nFinding {
  file: string;
  line: number;
  key: string;
  rule: I18nRule;
  /** The catalogue that cannot answer; absent for a refusal that names no language. */
  language?: I18nLanguage;
}

/**
 * The calls whose key the check cannot read, each for a stated reason: the place the app resolves a word through a value
 * rather than naming it, and the words it can ask for, so the fence is verified rather than opaque. The key is
 * `<file>:<line>: <callee>(<argument>)` — one call site, not a file-wide signature.
 */
export interface UnreadableException {
  /** Why the key cannot be read from the call. */
  readonly reason: string;
  /** The keys this call can ask for, checked against both catalogues. */
  readonly keys?: readonly string[];
  /** The masks this call can ask for; each is checked by its literal parts. */
  readonly masks?: readonly string[];
}

export const UNREADABLE_EXCEPTIONS: Readonly<Record<string, UnreadableException>> = {
  'wiki/app/src/components/logs.tsx:45: t(counter.key)': {
    reason: 'the evidence figures are the module\'s own table, EVIDENCE_COUNTERS, whose keys are named below',
    keys: ['logs.evidence.vertices', 'logs.evidence.edges', 'logs.evidence.files', 'logs.evidence.bytes'],
  },
};

/** Every leaf path a catalogue holds, `a.b.c` for a nested word; a leaf that is no word answers nothing. */
export function leafKeys(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') return value === '' ? [] : [prefix];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    leafKeys(child, prefix === '' ? key : `${prefix}.${key}`));
}

/** Whether a catalogue answers `key`: the word itself, or one of its plural forms. */
export function answers(words: ReadonlySet<string>, key: string): boolean {
  if (words.has(key)) return true;
  return PLURAL_SUFFIXES.some(suffix => words.has(`${key}_${suffix}`));
}

/** Whether `pattern` matches `text`, `*` standing for any run of characters, `''` included. */
function maskMatches(pattern: string, text: string): boolean {
  let at = 0;
  let inText = 0;
  let star = -1;
  let starText = 0;
  while (inText < text.length) {
    if (pattern[at] === '*') {
      star = at;
      starText = inText;
      at += 1;
    } else if (at < pattern.length && pattern[at] === text[inText]) {
      at += 1;
      inText += 1;
    } else if (star >= 0) {
      at = star + 1;
      starText += 1;
      inText = starText;
    } else return false;
  }
  while (pattern[at] === '*') at += 1;
  return at === pattern.length;
}

/** Whether a catalogue holds a word the template's literal parts name. */
export function answersMask(words: ReadonlySet<string>, mask: string): boolean {
  for (const word of words) if (maskMatches(mask, word)) return true;
  return false;
}

/** The two catalogues as the sets of words they hold, keyed by language. */
export type I18nCatalogues = Readonly<Record<I18nLanguage, ReadonlySet<string>>>;

/** What an expression asks for, and the parts of it the check could not read. */
interface ExpressionReading {
  keys: I18nWord[];
  unreadable: string[];
}

/** A function whose body asks `t` for the key handed to it, so a call to it is a call to `t`. */
interface Forwarder {
  /** The argument the body hands to `t`. */
  argument: ts.Expression;
  /** The parameter whose value becomes the key. */
  param: string;
}

/** What a file declares that the check has to know to read its calls. */
interface ReadingContext {
  /** Names that are `t` under another name, or a callback type that promises to answer a key. */
  translators: Set<string>;
  /** Functions the file declares that forward their argument to `t`, by name. */
  forwarders: Map<string, Forwarder>;
  /** Tables of words the file declares, by the variable that holds them. */
  tables: Map<string, readonly string[]>;
  /** The `t(...)` calls inside those forwarders: read through the forwarders' call sites. */
  bodies: Set<ts.Node>;
}

/** The text of a string literal, or `undefined` when the node is not one. */
function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

/**
 * Whether the argument is the forwarder's parameter and nothing else — the parameter itself, or a template whose every
 * substitution is that parameter. A page that hands `t` a value computed from a parameter (`t(labels[label] ?? 'x')`) is
 * not forwarding: its call is a call site of its own, and hiding it would hide the words it asks for.
 */
function isKeyOfParam(argument: ts.Expression, param: string): boolean {
  if (ts.isIdentifier(argument)) return argument.text === param;
  if (ts.isTemplateExpression(argument)) {
    return argument.templateSpans.every(span => ts.isIdentifier(span.expression) && span.expression.text === param);
  }
  return false;
}

/** Whether a call asks `t` itself (`t(...)` or `something.t(...)`), as a forwarder's body must. */
function callsTranslate(node: ts.CallExpression): boolean {
  if (ts.isIdentifier(node.expression)) return node.expression.text === 't';
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text === 't';
  return false;
}

/** The first `t(...)` in `body` that hands it the parameter `param`, if the body has one. */
function forwardingCall(body: ts.Node, param: string): ts.CallExpression | undefined {
  let found: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    if (ts.isCallExpression(node) && callsTranslate(node)) {
      const argument = node.arguments[0];
      if (argument !== undefined && isKeyOfParam(argument, param)) {
        found = node;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** Every string a table of words holds, in the order it holds them. */
function tableWords(node: ts.Expression): string[] | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const words: string[] = [];
  const collect = (value: ts.Node): void => {
    const literal = literalText(value);
    if (literal !== undefined) {
      if (literal !== '') words.push(literal);
      return;
    }
    ts.forEachChild(value, collect);
  };
  for (const property of node.properties) {
    if (ts.isPropertyAssignment(property)) collect(property.initializer);
    else if (ts.isShorthandPropertyAssignment(property) || ts.isSpreadAssignment(property)) return undefined;
  }
  return words;
}

/** The first parameter of a function-like node, when it is a plain name. */
function firstParamName(node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration): string | undefined {
  const first = node.parameters[0];
  if (first === undefined || !ts.isIdentifier(first.name)) return undefined;
  return first.name.text;
}

/**
 * What a file declares that bears on reading its calls: the names that are `t` (a variable bound to `t`, `i18n.getFixedT`,
 * the destructured `{ t: translate }`, and a callback typed to answer a key with a string), the wrappers that forward
 * their argument to `t`, and the tables of words their calls index into.
 */
function readingContext(parsed: ts.SourceFile): ReadingContext {
  const context: ReadingContext = { translators: new Set(), forwarders: new Map(), tables: new Map(), bodies: new Set() };
  const addForwarder = (name: string, node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration): void => {
    const param = firstParamName(node);
    if (param === undefined) return;
    const call = forwardingCall(node.body ?? node, param);
    if (call === undefined) return;
    const argument = call.arguments[0];
    if (argument === undefined) return;
    context.forwarders.set(name, { argument, param });
    context.bodies.add(call);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name)) {
        const name = node.name.text;
        const initializer = node.initializer;
        if (initializer !== undefined && ts.isIdentifier(initializer) && initializer.text === 't') context.translators.add(name);
        if (initializer !== undefined && ts.isCallExpression(initializer)
          && ts.isPropertyAccessExpression(initializer.expression) && initializer.expression.name.text === 'getFixedT') {
          context.translators.add(name);
        }
        if (initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
          addForwarder(name, initializer);
        }
        if (initializer !== undefined) {
          const words = tableWords(initializer);
          if (words !== undefined) context.tables.set(name, words);
        }
      } else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const property = element.propertyName;
          if (property !== undefined && ts.isIdentifier(property) && property.text === 't') context.translators.add(element.name.text);
        }
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) addForwarder(node.name.text, node);
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.type !== undefined && ts.isFunctionTypeNode(node.type)) {
      const first = node.type.parameters[0];
      const returned = node.type.type;
      // A callback that promises a string for a key is the page's own `t` (`provenanceParts(..., translate)`); one that
      // returns nothing or something else is a plain callback whose parameter merely happens to be named `key`.
      if (first !== undefined && first.name.getText(parsed) === 'key' && returned !== undefined && returned.kind === ts.SyntaxKind.StringKeyword) {
        context.translators.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return context;
}

/** The mask a template names: its literal parts, with `*` where a value is substituted. */
function templateMask(node: ts.TemplateExpression, substitution?: { param: string; actual: ts.Expression }): string {
  let mask = node.head.text;
  for (const span of node.templateSpans) {
    let inserted = '*';
    if (substitution !== undefined && ts.isIdentifier(span.expression) && span.expression.text === substitution.param) {
      const substituted = literalText(substitution.actual);
      if (substituted !== undefined && substituted !== '') inserted = substituted;
    } else {
      const constant = literalText(span.expression);
      if (constant !== undefined && constant !== '') inserted = constant;
    }
    mask += inserted + span.literal.text;
  }
  return mask;
}

/** Whether a mask names a segment of keys: a `.` before its first substitution. */
function isMaskOfSegment(mask: string): boolean {
  const firstSubstitution = mask.indexOf('*');
  const before = firstSubstitution < 0 ? mask : mask.slice(0, firstSubstitution);
  return before.includes('.');
}

/** The words of the table a call indexes into, when the file declares the table it indexes. */
function tableOf(node: ts.Expression, context: ReadingContext): readonly string[] | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  return context.tables.get(node.text);
}

/** The reading of an expression, with the forwarder's parameter replaced by what its caller hands it. */
function readKeyExpression(
  node: ts.Expression,
  context: ReadingContext,
  substitution?: { param: string; actual: ts.Expression },
): ExpressionReading {
  if (substitution !== undefined && ts.isIdentifier(node) && node.text === substitution.param) {
    return readKeyExpression(substitution.actual, context);
  }
  const literal = literalText(node);
  if (literal !== undefined) {
    if (literal === '') return { keys: [], unreadable: [node.getText()] };
    return { keys: [{ key: literal, mask: false }], unreadable: [] };
  }
  if (ts.isTemplateExpression(node)) {
    const mask = templateMask(node, substitution);
    if (!isMaskOfSegment(mask)) return { keys: [], unreadable: [node.getText()] };
    return { keys: [{ key: mask, mask: mask.includes('*') }], unreadable: [] };
  }
  if (ts.isParenthesizedExpression(node)) return readKeyExpression(node.expression, context, substitution);
  if (ts.isConditionalExpression(node)) {
    const branches = [readKeyExpression(node.whenTrue, context, substitution), readKeyExpression(node.whenFalse, context, substitution)];
    return { keys: branches.flatMap(branch => branch.keys), unreadable: branches.flatMap(branch => branch.unreadable) };
  }
  if (ts.isBinaryExpression(node)
    && (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
    const sides = [readKeyExpression(node.left, context, substitution), readKeyExpression(node.right, context, substitution)];
    return { keys: sides.flatMap(side => side.keys), unreadable: sides.flatMap(side => side.unreadable) };
  }
  if (ts.isElementAccessExpression(node)) {
    // `planLabels[entry.label ?? '']` asks for one of the table's words, and the table is the file's own: every word it
    // holds is a word the page can print, so each one has to exist.
    const words = tableOf(node.expression, context);
    if (words !== undefined) return { keys: words.map(key => ({ key, mask: false })), unreadable: [] };
    return { keys: [], unreadable: [node.getText()] };
  }
  return { keys: [], unreadable: [node.getText()] };
}

/** Whether a call is the app asking for a word: `t(...)`, `i18n.t(...)`, or a name the file binds to one. */
function isTranslateCall(node: ts.CallExpression, context: ReadingContext): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === 't' || context.translators.has(callee.text);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 't';
  return false;
}

/**
 * Every word a source file asks for, with the line it asks on, every part of a key the check could not read, and the
 * calls whose key is not a key at all. A wrapper's own body is not a call site: its callers are.
 */
export function callSites(file: string, source: string): { sites: I18nCallSite[]; unreadable: UnreadableCall[] } {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const context = readingContext(parsed);
  const sites: I18nCallSite[] = [];
  const unreadable: UnreadableCall[] = [];
  const report = (line: number, reading: ExpressionReading, callee: string): void => {
    for (const word of reading.keys) sites.push({ file, line, key: word.key, mask: word.mask });
    for (const text of reading.unreadable) unreadable.push({ line, text, callee });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
      const argument = node.arguments[0]!;
      const calleeName = ts.isIdentifier(node.expression) ? node.expression.text : 't';
      const forwarder = ts.isIdentifier(node.expression) ? context.forwarders.get(node.expression.text) : undefined;
      if (forwarder !== undefined) {
        report(line, readKeyExpression(forwarder.argument, context, { param: forwarder.param, actual: argument }), calleeName);
      } else if (!context.bodies.has(node) && isTranslateCall(node, context)) {
        report(line, readKeyExpression(argument, context), calleeName);
      }
    }
    if (ts.isJsxAttribute(node) && node.name.getText(parsed) === 'i18nKey') {
      const line = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
      const initializer = node.initializer;
      const literal = initializer !== undefined && ts.isStringLiteral(initializer) ? initializer.text : undefined;
      if (literal !== undefined && literal !== '') sites.push({ file, line, key: literal, mask: false });
      else unreadable.push({ line, text: initializer?.getText(parsed) ?? '', callee: 'i18nKey' });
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

/** The refusals one file's words earn against both catalogues. */
export function findingsFor(file: string, sites: readonly I18nCallSite[], catalogues: I18nCatalogues): I18nFinding[] {
  const findings: I18nFinding[] = [];
  for (const site of sites) {
    for (const language of Object.keys(catalogues) as I18nLanguage[]) {
      const words = catalogues[language]!;
      const held = site.mask ? answersMask(words, site.key) : answers(words, site.key);
      if (!held) findings.push({ file, line: site.line, key: site.key, language, rule: site.mask ? 'missing-mask' : 'missing-key' });
    }
  }
  return findings;
}

/** The place an exception names, as `file` and `line`. */
function placeOf(exceptionKey: string): { file: string; line: number; text: string } {
  const separator = exceptionKey.indexOf(': ');
  if (separator < 0) return { file: exceptionKey, line: 0, text: '' };
  const place = exceptionKey.slice(0, separator);
  const lastColon = place.lastIndexOf(':');
  if (lastColon < 0) return { file: place, line: 0, text: exceptionKey.slice(separator + 2) };
  return { file: place.slice(0, lastColon), line: Number(place.slice(lastColon + 1)), text: exceptionKey.slice(separator + 2) };
}

/**
 * The refusals of a whole scan: the words a catalogue cannot answer, the calls the check cannot read, and the exceptions
 * that no longer stand for one.
 */
export function scanI18n(
  files: readonly { file: string; source: string }[],
  catalogues: I18nCatalogues,
  exceptions: Readonly<Record<string, UnreadableException>> = UNREADABLE_EXCEPTIONS,
): I18nFinding[] {
  const findings: I18nFinding[] = [];
  const matched = new Set<string>();
  for (const { file, source } of files) {
    const { sites, unreadable } = callSites(file, source);
    findings.push(...findingsFor(file, sites, catalogues));
    for (const call of unreadable) {
      const exceptionKey = `${file}:${call.line}: ${call.callee}(${call.text})`;
      const exception = exceptions[exceptionKey];
      if (exception === undefined) {
        findings.push({ file, line: call.line, key: `${call.callee}(${call.text})`, rule: 'unreadable-call' });
        continue;
      }
      matched.add(exceptionKey);
      // An exception states the words it stands for, so the fence itself is checked rather than taken on trust.
      const claimed: I18nCallSite[] = [
        ...(exception.keys ?? []).map(key => ({ file, line: call.line, key, mask: false })),
        ...(exception.masks ?? []).map(key => ({ file, line: call.line, key, mask: true })),
      ];
      findings.push(...findingsFor(file, claimed, catalogues));
    }
  }
  const scanned = new Set(files.map(entry => entry.file));
  for (const exceptionKey of Object.keys(exceptions)) {
    if (matched.has(exceptionKey)) continue;
    const place = placeOf(exceptionKey);
    // An exception is only judged where its file was read: a fixture root that holds one page says nothing about another.
    if (!scanned.has(place.file)) continue;
    findings.push({ file: place.file, line: place.line, key: place.text, rule: 'stale-exception' });
  }
  return findings;
}

/** Every key a catalogue holds, read from the JSON file it is; a malformed catalogue is the caller's to report. */
export function readCatalogue(path: string): Set<string> {
  return new Set(leafKeys(JSON.parse(readFileSync(path, 'utf8'))));
}
