import ts from "typescript";
import { collectBindings, findRegexDomainTerm, foldString, keyText } from "./entity-runtime-fold.ts";
import { collectDomainTerms } from "./entity-runtime-terms.ts";
import { add, lineOf, parseTs, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const RULE = "G2/entity-runtime-no-domain-rule";
const RUNTIME_DIR = "packages/entity-runtime/";
const DOMAIN_NS = /^(?:code|doc|ops|org|work|c4|container|product|component)\.[a-z0-9._-]+$/;
const DOMAIN_NS_PREFIX = /^(?:code|doc|ops|org|work|c4|container|product|component)\./;
const DOMAIN_NS_RE = /(?:code|doc|ops|org|work|c4|container|product|component)\\\./;

type Bindings = ReadonlyMap<string, ts.Expression>;

const isModuleSpec = (node: ts.Node): boolean => {
  const parent = node.parent as ts.Node | undefined;
  return (
    parent !== undefined &&
    (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
    parent.moduleSpecifier === node
  );
};

const isDomainValue = (val: string, terms: ReadonlySet<string>): boolean => terms.has(val) || DOMAIN_NS.test(val);

function isInsideNamedScope(node: ts.Node, name: string): boolean {
  let cur: ts.Node = node.parent;
  while (!ts.isSourceFile(cur)) {
    if (ts.isFunctionDeclaration(cur) && cur.name?.text === name) return true;
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name) && cur.name.text === name) return true;
    cur = cur.parent;
  }
  return false;
}

const isPropName = (node: ts.Node, expected: string): boolean =>
  ts.isIdentifier(node) && node.text === expected && ts.isPropertyAssignment(node.parent) && node.parent.name === node;

const isCallArgObj = (node: ts.Node, matchesCallee: (expr: ts.Expression) => boolean): boolean => {
  const obj = node.parent.parent;
  if (!ts.isObjectLiteralExpression(obj) || !ts.isCallExpression(obj.parent)) return false;
  return obj.parent.arguments[0] === obj && matchesCallee(obj.parent.expression);
};

const isElementAccessKey = (node: ts.Node, targetName: string): boolean =>
  ts.isStringLiteral(node) &&
  ts.isElementAccessExpression(node.parent) &&
  node.parent.argumentExpression === node &&
  ts.isIdentifier(node.parent.expression) &&
  node.parent.expression.text === targetName;

const isRelationInputsNote = (node: ts.Node, value: string): boolean =>
  value === "note" &&
  isPropName(node, "note") &&
  isCallArgObj(node, (expr) => ts.isIdentifier(expr) && expr.text === "closed") &&
  isInsideNamedScope(node, "link") &&
  isInsideNamedScope(node, "relationInputs");

const isRelationsNoteAccess = (node: ts.Node, value: string): boolean =>
  value === "note" &&
  ((isElementAccessKey(node, "fields") && isInsideNamedScope(node, "relTarget")) ||
    (isElementAccessKey(node, "prev") && isInsideNamedScope(node, "mergeData")));

const isSchemaDepKey = (node: ts.Node, value: string): boolean =>
  (value === "role" || value === "targets") &&
  isPropName(node, value) &&
  isCallArgObj(
    node,
    (expr) =>
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "dependencies" &&
      expr.name.text === "push",
  ) &&
  isInsideNamedScope(node, "describeDependencies");

const isListFilterLeafOp = (node: ts.Node, value: string): boolean => {
  if (value !== "contains" || !ts.isStringLiteral(node)) return false;
  const arr = node.parent;
  if (!ts.isArrayLiteralExpression(arr)) return false;
  const asConst = arr.parent;
  if (!ts.isAsExpression(asConst) || !ts.isVariableDeclaration(asConst.parent)) return false;
  return ts.isIdentifier(asConst.parent.name) && asConst.parent.name.text === "LEAF_OPS";
};

const GENERIC_RUNTIME_KEYS: Readonly<Record<string, (node: ts.Node, value: string) => boolean>> = {
  // "contains" in LEAF_OPS is a NodeListFilter operator, not a graph relation term.
  "packages/entity-runtime/src/list-query.ts": isListFilterLeafOp,
  "packages/entity-runtime/src/relation-inputs.ts": isRelationInputsNote,
  "packages/entity-runtime/src/relations.ts": isRelationsNoteAccess,
  "packages/entity-runtime/src/schema.ts": isSchemaDepKey,
};

function checkMemberName(
  node: ts.PropertyAssignment | ts.MethodDeclaration | ts.PropertyDeclaration,
  terms: ReadonlySet<string>,
  bindings: Bindings,
  report: (n: ts.Node, v: string) => void,
): void {
  const k = ts.isComputedPropertyName(node.name) ? foldString(node.name.expression, bindings) : keyText(node.name);
  if (k && isDomainValue(k, terms)) report(node.name, k);
}

function regExpArg(node: ts.Node): ts.Expression | undefined {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return undefined;
  return ts.isIdentifier(node.expression) && node.expression.text === "RegExp" ? node.arguments?.[0] : undefined;
}

function checkRegExpCall(
  node: ts.Node,
  terms: ReadonlySet<string>,
  bindings: Bindings,
  report: (n: ts.Node, v: string) => void,
): boolean {
  const arg = regExpArg(node);
  const pat = arg ? foldString(arg, bindings) : null;
  const hit = pat !== null ? findRegexDomainTerm(pat, terms, DOMAIN_NS_RE) : null;
  if (!hit || pat === null) return false;
  report(node, hit === pat ? pat : `${pat} (${hit})`);
  return true;
}

function checkSpecial(
  node: ts.Node,
  terms: ReadonlySet<string>,
  bindings: Bindings,
  report: (n: ts.Node, v: string) => void,
): boolean {
  if (ts.isRegularExpressionLiteral(node)) {
    const body = node.text.slice(1, node.text.lastIndexOf("/"));
    const hit = findRegexDomainTerm(body, terms, DOMAIN_NS_RE);
    if (!hit) return false;
    report(node, hit === body ? node.text : `${node.text} (${hit})`);
    return true;
  }
  if (checkRegExpCall(node, terms, bindings, report)) return true;
  if (ts.isTemplateExpression(node) && DOMAIN_NS_PREFIX.test(node.head.text)) {
    report(node, `${node.head.text}...`);
    return true;
  }
  return false;
}

function checkNode(
  node: ts.Node,
  terms: ReadonlySet<string>,
  bindings: Bindings,
  report: (n: ts.Node, v: string) => void,
): void {
  if (isModuleSpec(node) || checkSpecial(node, terms, bindings, report)) return;
  if (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) {
    checkMemberName(node, terms, bindings, report);
    return;
  }
  const val = foldString(node, bindings);
  if (val !== null && isDomainValue(val, terms)) report(node, val);
}

export function checkEntityRuntimeBoundary(root: string): Violation[] {
  const files = walkFiles(root, TS_EXTS);
  const terms = collectDomainTerms(root, files);
  const out: Violation[] = [];
  for (const file of files) {
    if (!file.startsWith(RUNTIME_DIR)) continue;
    const sf = parseTs(root, file);
    const bindings = collectBindings(sf);
    const seen = new Set<string>();
    const allowed = GENERIC_RUNTIME_KEYS[file];
    const report = (node: ts.Node, value: string): void => {
      if (allowed?.(node, value)) return;
      const line = lineOf(sf, node.getStart(sf));
      const key = `${file}:${String(line)}:${value}`;
      if (seen.has(key)) return;
      seen.add(key);
      add(out, RULE, file, line, `Domain-specific rule literal in shared runtime: ${value}`);
    };
    const visit = (node: ts.Node): void => {
      checkNode(node, terms, bindings, report);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}
