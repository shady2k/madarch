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

const GENERIC_RUNTIME_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  "packages/entity-runtime/src/relation-inputs.ts": new Set(["note"]),
  "packages/entity-runtime/src/relations.ts": new Set(["note"]),
  "packages/entity-runtime/src/schema.ts": new Set(["role"]),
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
      if (allowed?.has(value)) return;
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
