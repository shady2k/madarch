import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const TARGET_ROOTS = ["packages", "plugins", "apps"];
const RULE_PARSE = "operation-schema/legacy-parse";
const RULE_EMPTY = "operation-schema/empty-schema";
const RULE_OPEN = "operation-schema/open-schema";
const RULE_ANY = "operation-schema/any-schema";

type Report = (rule: string, node: ts.Node, message: string) => void;

function propName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

function isAnyAssertion(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isAnyAssertion(node.expression);
  if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return false;
  return node.type.kind === ts.SyntaxKind.AnyKeyword || isAnyAssertion(node.expression);
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function checkNestedValue(val: ts.Expression, report: Report): void {
  if (ts.isObjectLiteralExpression(val)) inspectObject(val, false, report, true);
  if (!ts.isArrayLiteralExpression(val)) return;
  for (const element of val.elements) {
    const item = unwrapExpression(element);
    if (ts.isObjectLiteralExpression(item)) inspectObject(item, false, report, true);
  }
}

function checkPropertyValue(key: string | undefined, init: ts.Expression, report: Report, recurse: boolean): void {
  if (isAnyAssertion(init)) report(RULE_ANY, init, "any type assertion is forbidden in operation inputSchema");
  const val = unwrapExpression(init);
  if (key === "additionalProperties" && val.kind === ts.SyntaxKind.TrueKeyword) {
    report(RULE_OPEN, init.parent, "additionalProperties: true is forbidden in operation inputSchema");
  }
  if (key === "type" && ts.isStringLiteral(val) && val.text === "any") {
    report(RULE_ANY, init.parent, 'type: "any" is forbidden in operation inputSchema');
  }
  if (recurse) checkNestedValue(val, report);
}

function checkProperty(prop: ts.ObjectLiteralElementLike, report: Report, recurse: boolean): void {
  if (!ts.isMethodDeclaration(prop) && !ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop))
    return;
  const key = propName(prop.name);
  if (key === "parse") report(RULE_PARSE, prop, "Legacy { parse } validator is forbidden in operation inputSchema");
  if (ts.isPropertyAssignment(prop)) checkPropertyValue(key, prop.initializer, report, recurse);
}

function inspectObject(obj: ts.ObjectLiteralExpression, requireNonEmpty: boolean, report: Report, recurse: boolean) {
  if (requireNonEmpty && obj.properties.length === 0) {
    report(RULE_EMPTY, obj, "Empty object literal {} is forbidden in operation inputSchema");
    return;
  }
  for (const prop of obj.properties) checkProperty(prop, report, recurse);
}

function checkInputSchemaProperty(node: ts.PropertyAssignment, report: Report): void {
  if (isAnyAssertion(node.initializer)) report(RULE_ANY, node.initializer, "any type assertion is forbidden");
  const val = unwrapExpression(node.initializer);
  if (ts.isObjectLiteralExpression(val)) inspectObject(val, true, report, true);
}

function checkInputSchemaSignature(node: ts.PropertySignature, report: Report): void {
  if (node.type?.kind === ts.SyntaxKind.AnyKeyword) report(RULE_ANY, node.type, "any type annotation is forbidden");
}

function checkNode(node: ts.Node, isSchemaFile: boolean, report: Report): void {
  if (ts.isPropertyAssignment(node) && propName(node.name) === "inputSchema") {
    checkInputSchemaProperty(node, report);
    return;
  }
  if (ts.isPropertySignature(node) && propName(node.name) === "inputSchema") {
    checkInputSchemaSignature(node, report);
    return;
  }
  if (isSchemaFile && ts.isObjectLiteralExpression(node)) inspectObject(node, true, report, false);
}

function checkFile(root: string, file: string): Violation[] {
  const text = fs.readFileSync(path.join(root, file), "utf8");
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const isSchemaFile = file.endsWith(".operation-schemas.ts");
  const violations: Violation[] = [];
  const report: Report = (rule, node, message) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push({ rule, file, line: line + 1, message });
  };
  const visit = (node: ts.Node) => {
    checkNode(node, isSchemaFile, report);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

export function checkOperationSchemaPolicy(root: string): Violation[] {
  const files = walkFiles(root, TS_EXTS).filter(
    (file) => TARGET_ROOTS.some((dir) => file.startsWith(`${dir}/`)) && !file.endsWith(".d.ts"),
  );
  return files.flatMap((file) => checkFile(root, file));
}
