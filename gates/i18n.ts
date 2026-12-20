import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, parseTs, readJson, walkFiles, type Violation } from "./scan.ts";

const scope = /^plugins\/(entity\/[^/]+|preset\/[^/]+|nav\/[^/]+|ui\/[^/]+|view\/[^/]+|interface\/web)\/src\//;
const attributes = /^(aria-label|placeholder|title|label|description|disabledReason|menu|space)$/;
const constants = /^(TITLE|DESCRIPTION)$/;
const samples = new Set(["plugins/preset/dev-workspace/src/seed.ts", "plugins/preset/dev-workspace/src/seed-data.ts"]);
const pluralKeys = { en: ["one", "other"], ru: ["one", "few", "many", "other"] };

type Dictionaries = Record<"en" | "ru", Readonly<Record<string, unknown>>>;

function dictionary(root: string, dir: string, language: keyof Dictionaries): Readonly<Record<string, unknown>> {
  const file = path.join(root, dir, "locales", `${language}.json`);
  try {
    return fs.existsSync(file) ? readJson(file) : {};
  } catch {
    return {};
  }
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

function hasKey(dictionaries: Dictionaries, key: string, language: keyof Dictionaries, plural: boolean): boolean {
  const values = dictionaries[language];
  return plural ? pluralKeys[language].every((form) => hasText(values[`${key}_${form}`])) : hasText(values[key]);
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

function nestedPresentation(node: ts.Node, parent: ts.Node): boolean {
  if (ts.isJsxExpression(parent))
    return ts.isJsxElement(parent.parent) || ts.isJsxFragment(parent.parent) || isPresentation(parent);
  if (ts.isConditionalExpression(parent)) return parent.condition !== node && isPresentation(parent);
  return false;
}

function operationDescription(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isConditionalExpression(parent)) return operationDescription(parent);
  return ts.isPropertyAssignment(parent) && parent.name.getText() === "description";
}

function scanFile(source: ts.SourceFile, dictionaries: Dictionaries, out: Violation[]): void {
  const report = (node: ts.Node, rule: string, message: string) => {
    add(out, `i18n/${rule}`, source.fileName, lineOf(source, node.getStart(source)), message);
  };
  function visit(node: ts.Node): void {
    if (isTranslation(node)) checkCall(node, dictionaries, report);
    const value = literalText(node);
    if (value && /\p{L}/u.test(value) && !samples.has(source.fileName) && isPresentation(node)) {
      if (!source.fileName.startsWith("plugins/entity/") || !operationDescription(node))
        report(node, "hardcoded", "Move presentation text into the plugin locale dictionaries");
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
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
  const plural = Boolean(
    values &&
    ts.isObjectLiteralExpression(values) &&
    values.properties.some((property) => property.name?.getText() === "count"),
  );
  for (const language of ["en", "ru"] as const) {
    if (!hasKey(dictionaries, key.text, language, plural)) {
      report(node, "missing-key", `${language}: ${key.text}`);
    }
  }
}

export function runI18n(root: string): Violation[] {
  const out: Violation[] = [];
  const files = walkFiles(root, CODE_EXTS).filter((file) => scope.test(file));
  if (!files.length) add(out, "i18n/empty-scan", ".", 1, "No plugin source files scanned");
  const cache = new Map<string, Dictionaries>();
  for (const file of files) {
    const dir = file.split("/").slice(0, 3).join("/");
    const dictionaries = cache.get(dir) ?? { en: dictionary(root, dir, "en"), ru: dictionary(root, dir, "ru") };
    cache.set(dir, dictionaries);
    scanFile(parseTs(root, file), dictionaries, out);
  }
  return out;
}
