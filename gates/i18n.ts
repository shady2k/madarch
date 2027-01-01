import path from "node:path";
import { runEventLocales } from "./event-locales.ts";
import {
  checkForeignRelationLabels,
  checkSchemaPresentationFieldPurposes,
  runEntityLocales,
} from "./entity-locales.ts";
import { isLocaleDictionary, LOCALE_FILE } from "./locale-format.ts";
import { runOperationLocales } from "./operation-locales.ts";
import ts from "typescript";
import {
  add,
  CODE_EXTS,
  lineOf,
  loadTsOptions,
  parseTs,
  readJson,
  walkFiles,
  type JsonObject,
  type JsonValue,
  type Violation,
} from "./scan.ts";

const presentationScope =
  /^plugins\/(entity\/[^/]+|preset\/[^/]+|nav\/[^/]+|ui\/[^/]+|view\/[^/]+|interface\/web)\/src\//;
const scope = /^plugins\/[^/]+\/[^/]+\/src\//;
const testFile = /(?:^|\/)(?:tests?|fixtures|__tests__)\/|\.(?:test|spec)\.[^.]+$/;
const attributes = /^(aria-label|placeholder|title|label|description|disabledReason|emptyMessage|menu|space)$/;
const constants = /^(TITLE|DESCRIPTION|ENTITY_SPECS)$/;
const samples = new Set(["plugins/preset/dev-workspace/src/seed.ts", "plugins/preset/dev-workspace/src/seed-data.ts"]);
const requiredLanguages = ["en", "ru"];
const pluralSuffix = /_(zero|one|two|few|many|other)$/;
const singleBracePlaceholder = /(?<!\{)\{\s*[\w-]+\s*\}(?!\})/g;
type Dictionaries = Map<string, JsonObject>;

function readDictionaries(root: string, out: Violation[]): Map<string, Dictionaries> {
  const plugins = new Map<string, Dictionaries>();
  for (const file of walkFiles(root, new Set([".json"]))) {
    const tag = LOCALE_FILE.exec(file)?.[1];
    if (!tag) continue;
    if (!isLocaleDictionary(root, file, tag)) {
      add(out, "i18n/invalid-dictionary", file, 1, "Expected a BCP 47 locale and a flat dictionary of strings");
      continue;
    }
    const dir = path.dirname(path.dirname(file));
    const dictionaries = plugins.get(dir) ?? new Map<string, JsonObject>();
    dictionaries.set(tag, readJson(path.join(root, file)));
    plugins.set(dir, dictionaries);
  }
  return plugins;
}

function hasText(value: JsonValue | undefined): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function hasKey(values: JsonObject, key: string, language: string, plural: boolean): boolean {
  if (!plural) return hasText(values[key]);
  const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  return forms.every((form) => hasText(values[`${key}_${form}`]));
}

function checkParity(dir: string, dictionaries: Dictionaries, out: Violation[]): void {
  const keys = new Set([...dictionaries.values()].flatMap((values) => Object.keys(values)));
  const pluralRoots = new Set(
    [...keys].filter((key) => pluralSuffix.test(key)).map((key) => key.replace(pluralSuffix, "")),
  );
  for (const [language, values] of dictionaries) {
    for (const key of keys) {
      if (pluralRoots.has(key.replace(pluralSuffix, ""))) continue;
      if (!hasKey(values, key, language, false))
        add(out, "i18n/dictionary-parity", `${dir}/locales/${language}.json`, 1, `Missing translation: ${key}`);
    }
    for (const key of pluralRoots) {
      if (!hasKey(values, key, language, true))
        add(out, "i18n/dictionary-parity", `${dir}/locales/${language}.json`, 1, `Missing plural forms: ${key}`);
    }
  }
}

function checkPlaceholders(dir: string, dictionaries: Dictionaries, out: Violation[]): void {
  for (const [language, values] of dictionaries) {
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== "string") continue;
      const matches = value.match(singleBracePlaceholder);
      if (!matches?.length) continue;
      add(
        out,
        "i18n/single-brace-placeholder",
        `${dir}/locales/${language}.json`,
        1,
        `Use double braces for interpolation in ${key}: ${matches.join(", ")}`,
      );
    }
  }
}

function isTranslation(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t";
}

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) return node.text.trim();
  if (ts.isTemplateExpression(node))
    return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join("").trim();
  return undefined;
}

function isPresentation(node: ts.Node): boolean {
  if (ts.isJsxText(node)) return true;
  return isPresentationValue(node, node.parent) || nestedPresentation(node, node.parent);
}

function isPresentationValue(node: ts.Node, parent: ts.Node): boolean {
  if (ts.isJsxAttribute(parent) || ts.isPropertyAssignment(parent)) {
    return parent.initializer === node && attributes.test(parent.name.getText().replace(/^["']|["']$/g, ""));
  }
  if (ts.isVariableDeclaration(parent)) return parent.initializer === node && constants.test(parent.name.getText());
  return false;
}

function wrapsPresentation(node: ts.Node, parent: ts.Node): boolean {
  if (ts.isConditionalExpression(parent)) return parent.condition !== node;
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return parent.right === node;
    return [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.PlusToken].includes(operator);
  }
  if (ts.isArrayLiteralExpression(parent))
    return !ts.isArrayLiteralExpression(parent.parent) || parent.elements[0] !== node;
  return ts.isParenthesizedExpression(parent);
}
function nestedPresentation(node: ts.Node, parent: ts.Node): boolean {
  if (ts.isJsxExpression(parent))
    return ts.isJsxElement(parent.parent) || ts.isJsxFragment(parent.parent) || isPresentation(parent);
  return wrapsPresentation(node, parent) && isPresentation(parent);
}

function operationDescription(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isConditionalExpression(parent)) return operationDescription(parent);
  return ts.isPropertyAssignment(parent) && parent.name.getText() === "description";
}

function insideOperationLocales(node: ts.Node): boolean {
  let cur = node.parent as ts.Node | undefined;
  while (cur) {
    if (ts.isPropertyAssignment(cur) && cur.name.getText().replace(/^["']|["']$/g, "") === "locales") return true;
    cur = cur.parent as ts.Node | undefined;
  }
  return false;
}

function isHardcodedPresentation(node: ts.Node, file: string): boolean {
  const value = literalText(node);
  if (!value || !/\p{L}/u.test(value) || samples.has(file)) return false;
  if (!isPresentation(node) || insideOperationLocales(node)) return false;
  return !file.startsWith("plugins/entity/") || !operationDescription(node);
}

function scanFile(source: ts.SourceFile, dictionaries: Dictionaries, out: Violation[], keysFor: KeyResolver): void {
  const file = source.fileName;
  const report = (node: ts.Node, rule: string, message: string) => {
    add(out, `i18n/${rule}`, file, lineOf(source, node.getStart(source)), message);
  };
  function visit(node: ts.Node): void {
    if (isTranslation(node)) checkCall(node, dictionaries, report, keysFor);
    checkLookupEntityNamespace(node, report);
    if (presentationScope.test(file) && isHardcodedPresentation(node, file))
      report(node, "hardcoded", "Move presentation text into the plugin locale dictionaries");
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function hasCount(values: ts.Expression | undefined): boolean {
  return Boolean(
    values &&
    ts.isObjectLiteralExpression(values) &&
    values.properties.some((property) => property.name?.getText().replace(/^["']|["']$/g, "") === "count"),
  );
}

function isLookupLabelCall(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "lookupLabel";
}

function isLocalesAccess(node: ts.Expression): boolean {
  return (ts.isPropertyAccessExpression(node) || ts.isPropertyAccessChain(node)) && node.name.text === "locales";
}

function checkLookupEntityNamespace(
  node: ts.Node,
  report: (node: ts.Node, rule: string, message: string) => void,
): void {
  if (!isLookupLabelCall(node)) return;
  const [namespace, dictionaries] = node.arguments;
  if (!namespace || !dictionaries || !isLocalesAccess(dictionaries)) return;
  if (ts.isPropertyAccessExpression(namespace) && namespace.name.text === "owner") {
    report(
      namespace,
      "entity-namespace",
      "Use the canonical entity.<owner> namespace when calling lookupLabel with entity collection locales",
    );
  }
}

function checkCall(
  node: ts.CallExpression,
  dictionaries: Dictionaries,
  report: (node: ts.Node, rule: string, message: string) => void,
  keysFor: KeyResolver,
): void {
  const [key, values] = node.arguments;
  const keys = key && keysFor(key);
  if (!keys?.length) {
    report(node, "unreadable-call", "Translation key must be a nonempty literal or a finite union of literals");
    return;
  }
  const plural = hasCount(values);
  for (const language of new Set([...requiredLanguages, ...dictionaries.keys()])) {
    for (const label of keys) {
      if (!hasKey(dictionaries.get(language) ?? {}, label, language, plural)) {
        report(node, "missing-key", `${language}: ${label}`);
      }
    }
  }
}

type KeyResolver = (node: ts.Expression) => readonly string[] | undefined;

function keyResolver(root: string, files: readonly string[]): KeyResolver {
  let program: ts.Program | undefined;
  return (node) => {
    if (ts.isStringLiteralLike(node)) return node.text ? [node.text] : undefined;
    program ??= sourceProgram(root, files);
    const source = program.getSourceFile(path.join(root, node.getSourceFile().fileName));
    if (!source) return undefined;
    const checker = program.getTypeChecker();
    const bound = findNode(source, node.pos, node.end, node.kind);
    if (!bound) return undefined;
    const type = checker.getTypeAtLocation(bound);
    const candidates: readonly ts.Type[] = type.isUnion() ? type.types : [type];
    if (candidates.every((part): part is ts.StringLiteralType => part.isStringLiteral() && !!part.value))
      return candidates.map((part) => part.value);
    return undefined;
  };
}

function findNode(node: ts.Node, start: number, end: number, kind: ts.SyntaxKind): ts.Node | undefined {
  if (node.pos > start || node.end < end) return undefined;
  if (node.kind === kind && node.pos === start && node.end === end) return node;
  return ts.forEachChild(node, (child) => findNode(child, start, end, kind));
}

function sourceProgram(root: string, files: readonly string[]): ts.Program {
  return ts.createProgram(
    files.map((file) => path.join(root, file)),
    { ...loadTsOptions(root), noEmit: true },
  );
}

function scanPluginCalls(root: string, files: readonly string[], plugins: Map<string, Dictionaries>, out: Violation[]) {
  const keysFor = keyResolver(root, files);
  for (const file of files) {
    const dir = file.split("/").slice(0, 3).join("/");
    const dictionaries = plugins.get(dir) ?? new Map<string, JsonObject>();
    scanFile(parseTs(root, file), dictionaries, out, keysFor);
  }
}

const SYSTEM_QUERY_MARK = "isDefault";

function hasPropertyNamed(node: ts.Node, name: string): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (ts.isPropertyAssignment(child) || ts.isShorthandPropertyAssignment(child)) {
      if (ts.isIdentifier(child.name) && child.name.text === name) found = true;
    }
    if (!found) ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function findFunction(source: ts.SourceFile, name: string): ts.FunctionDeclaration | undefined {
  return source.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name,
  );
}

function readsMarkAsString(node: ts.Node, mark: string): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (ts.isStringLiteralLike(child) && child.text === mark) found = true;
    if (!found) ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function checkSystemQueryContract(root: string, files: readonly string[], out: Violation[]): void {
  const report = (file: string, message: string): void => {
    add(out, "i18n/default-query-title", path.join(root, file), 1, message);
  };
  const schemaFile = "plugins/entity/data-query/src/schema.ts";
  const defaultsFile = "plugins/entity/data-query/src/defaults.ts";
  const modelFile = "plugins/page/object/src/model.ts";
  if (files.includes(schemaFile) && !hasPropertyNamed(parseTs(root, schemaFile), SYSTEM_QUERY_MARK))
    report(schemaFile, `data-query schema must declare an explicit "${SYSTEM_QUERY_MARK}" field for system queries`);
  if (files.includes(defaultsFile) && !functionHas(root, defaultsFile, "buildDefaultQueryNode", hasPropertyNamed))
    report(defaultsFile, `buildDefaultQueryNode must set "${SYSTEM_QUERY_MARK}" on system queries`);
  if (files.includes(modelFile) && !functionHas(root, modelFile, "defaultQuerySourceOperation", readsMarkAsString))
    report(modelFile, `Object model must localize system query titles from the stored "${SYSTEM_QUERY_MARK}" flag`);
}

function functionHas(root: string, file: string, name: string, has: (node: ts.Node, mark: string) => boolean): boolean {
  const fn = findFunction(parseTs(root, file), name);
  return fn !== undefined && has(fn, SYSTEM_QUERY_MARK);
}

function checkNoBrowserSubtleCrypto(root: string, files: readonly string[], out: Violation[]): void {
  for (const file of files) {
    if (!/^plugins\/(page|ui|nav)\//.test(file)) continue;
    const source = parseTs(root, file);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "subtle")
        add(
          out,
          "i18n/browser-subtle-crypto",
          path.join(root, file),
          lineOf(source, node.getStart()),
          "crypto.subtle is unavailable on plain-HTTP stands; send the value from the server contract instead",
        );
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}

export function runI18n(root: string): Violation[] {
  const out: Violation[] = [];
  const files = walkFiles(root, CODE_EXTS).filter((file) => scope.test(file) && !testFile.test(file));
  if (!files.length) add(out, "i18n/empty-scan", ".", 1, "No plugin source files scanned");
  const plugins = readDictionaries(root, out);
  for (const [dir, dictionaries] of plugins) {
    checkParity(dir, dictionaries, out);
    checkPlaceholders(dir, dictionaries, out);
  }
  scanPluginCalls(root, files, plugins, out);
  out.push(...runEventLocales(root, plugins));
  out.push(...runOperationLocales(root));
  checkForeignRelationLabels(plugins, out);
  checkSchemaPresentationFieldPurposes(out);
  checkSystemQueryContract(root, walkFiles(root, CODE_EXTS), out);
  checkNoBrowserSubtleCrypto(root, files, out);
  out.push(
    ...runEntityLocales(
      root,
      files.filter((file) => presentationScope.test(file)),
      plugins,
    ),
  );
  return out;
}
