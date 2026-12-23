import ts from "typescript";
import { add, CODE_EXTS, lineOf, parseTs, walkFiles, type Violation } from "./scan.ts";

const REQUIRED_LANGS = ["en", "ru"] as const;
const OP_FILE = /^(plugins|packages)\/(?!contracts\/)/;
const SKIP_FILE = /(^|\/)(test|tests|__tests__|fixtures)\/|\.test\.[cm]?[jt]sx?$/;

function propName(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (!prop.name) return undefined;
  return ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) ? prop.name.text : undefined;
}

function getProp(obj: ts.ObjectLiteralExpression, key: string): ts.ObjectLiteralElementLike | undefined {
  return obj.properties.find((prop) => propName(prop) === key);
}

function isNonEmptyTitle(node: ts.Expression): boolean {
  if (ts.isStringLiteralLike(node)) return node.text.trim() !== "";
  if (ts.isTemplateExpression(node)) return true;
  if (ts.isConditionalExpression(node)) return isNonEmptyTitle(node.whenTrue) && isNonEmptyTitle(node.whenFalse);
  return true;
}

function checkLocaleObject(obj: ts.ObjectLiteralExpression, report: (node: ts.Node, message: string) => void): void {
  for (const lang of REQUIRED_LANGS) {
    const langProp = getProp(obj, lang);
    if (!langProp || !ts.isPropertyAssignment(langProp)) {
      report(obj, `Operation locales missing "${lang}.title"`);
      continue;
    }
    const init = langProp.initializer;
    if (!ts.isObjectLiteralExpression(init)) continue;
    const titleProp = getProp(init, "title");
    if (!titleProp || !ts.isPropertyAssignment(titleProp) || !isNonEmptyTitle(titleProp.initializer)) {
      report(init, `Operation locales "${lang}.title" must be a non-empty string`);
    }
  }
}

function isOperationSpecLiteral(obj: ts.ObjectLiteralExpression): boolean {
  const has = (key: string) => Boolean(getProp(obj, key));
  return has("name") && has("description") && has("permission") && (has("handler") || has("inputSchema"));
}

function operationLabel(obj: ts.ObjectLiteralExpression, source: ts.SourceFile): string {
  const nameProp = getProp(obj, "name");
  return nameProp && ts.isPropertyAssignment(nameProp) ? nameProp.initializer.getText(source) : "operation";
}

function checkLocaleExpr(expr: ts.Expression, report: (node: ts.Node, message: string) => void): void {
  if (ts.isObjectLiteralExpression(expr)) checkLocaleObject(expr, report);
  else if (ts.isConditionalExpression(expr)) {
    checkLocaleExpr(expr.whenTrue, report);
    checkLocaleExpr(expr.whenFalse, report);
  }
}

function checkOperationNode(obj: ts.ObjectLiteralExpression, source: ts.SourceFile, out: Violation[]): void {
  const report = (node: ts.Node, message: string) => {
    add(out, "i18n/missing-operation-locales", source.fileName, lineOf(source, node.getStart(source)), message);
  };
  const locProp = getProp(obj, "locales");
  if (!locProp) {
    report(obj, `Operation ${operationLabel(obj, source)} must define locales.{en,ru}.title in metadata`);
    return;
  }
  if (ts.isPropertyAssignment(locProp)) checkLocaleExpr(locProp.initializer, report);
}

function scanOperationLocales(source: ts.SourceFile, out: Violation[]): void {
  function visit(node: ts.Node): void {
    if (ts.isObjectLiteralExpression(node) && isOperationSpecLiteral(node)) {
      checkOperationNode(node, source, out);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

export function runOperationLocales(root: string): Violation[] {
  const out: Violation[] = [];
  const files = walkFiles(root, CODE_EXTS).filter((file) => OP_FILE.test(file) && !SKIP_FILE.test(file));
  for (const file of files) {
    scanOperationLocales(parseTs(root, file), out);
  }
  return out;
}
