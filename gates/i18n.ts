import path from "node:path";
import { runEntityLocales } from "./entity-locales.ts";
import { isLocaleDictionary, LOCALE_FILE } from "./locale-format.ts";
import { runOperationLocales } from "./operation-locales.ts";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, parseTs, readJson, walkFiles, type Violation } from "./scan.ts";

const scope = /^plugins\/(entity\/[^/]+|preset\/[^/]+|nav\/[^/]+|ui\/[^/]+|view\/[^/]+|interface\/web)\/src\//;
const attributes = /^(aria-label|placeholder|title|label|description|disabledReason|emptyMessage|menu|space)$/;
const constants = /^(TITLE|DESCRIPTION|ENTITY_SPECS)$/;
const samples = new Set(["plugins/preset/dev-workspace/src/seed.ts", "plugins/preset/dev-workspace/src/seed-data.ts"]);
const requiredLanguages = ["en", "ru"];
const pluralSuffix = /_(zero|one|two|few|many|other)$/;
type Dictionaries = Map<string, Readonly<Record<string, unknown>>>;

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
    const dictionaries = plugins.get(dir) ?? new Map<string, Readonly<Record<string, unknown>>>();
    dictionaries.set(tag, readJson(path.join(root, file)));
    plugins.set(dir, dictionaries);
  }
  return plugins;
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function hasKey(values: Readonly<Record<string, unknown>>, key: string, language: string, plural: boolean): boolean {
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

function isHardcodedPresentation(node: ts.Node, source: ts.SourceFile): boolean {
  const value = literalText(node);
  if (!value || !/\p{L}/u.test(value) || samples.has(source.fileName)) return false;
  if (!isPresentation(node) || insideOperationLocales(node)) return false;
  return !source.fileName.startsWith("plugins/entity/") || !operationDescription(node);
}

function scanFile(source: ts.SourceFile, dictionaries: Dictionaries, out: Violation[]): void {
  const report = (node: ts.Node, rule: string, message: string) => {
    add(out, `i18n/${rule}`, source.fileName, lineOf(source, node.getStart(source)), message);
  };
  function visit(node: ts.Node): void {
    if (isTranslation(node)) checkCall(node, dictionaries, report);
    if (isHardcodedPresentation(node, source))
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

function checkCall(
  node: ts.CallExpression,
  dictionaries: Dictionaries,
  report: (node: ts.Node, rule: string, message: string) => void,
): void {
  const [key, values] = node.arguments;
  if (!key || !ts.isStringLiteralLike(key) || !key.text) {
    report(node, "unreadable-call", "Translation key must be a nonempty string literal");
    return;
  }
  const plural = hasCount(values);
  for (const language of new Set([...requiredLanguages, ...dictionaries.keys()])) {
    if (!hasKey(dictionaries.get(language) ?? {}, key.text, language, plural)) {
      report(node, "missing-key", `${language}: ${key.text}`);
    }
  }
}

export function runI18n(root: string): Violation[] {
  const out: Violation[] = [];
  const files = walkFiles(root, CODE_EXTS).filter((file) => scope.test(file));
  if (!files.length) add(out, "i18n/empty-scan", ".", 1, "No plugin source files scanned");
  const plugins = readDictionaries(root, out);
  for (const [dir, dictionaries] of plugins) checkParity(dir, dictionaries, out);
  for (const file of files) {
    const dir = file.split("/").slice(0, 3).join("/");
    const dictionaries = plugins.get(dir) ?? new Map<string, Readonly<Record<string, unknown>>>();
    scanFile(parseTs(root, file), dictionaries, out);
  }
  out.push(...runOperationLocales(root));
  out.push(...runEntityLocales(root, files, plugins));
  return out;
}
