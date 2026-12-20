import ts from "typescript";
import { collectBindings, foldString, keyText, unwrap } from "./entity-runtime-fold.ts";
import { add, lineOf, parseTs, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

const RULE = "G2/entity-runtime-no-domain-rule";
const ENTITY_META_FILE = /^plugins\/entity\/([^/]+)\/src\/(schema|spec)\.ts$/;
const RUNTIME_DIR = "packages/entity-runtime/";
const DOMAIN_NS = /^(?:code|doc|ops|org|work|c4|container|product|component)\.[a-z0-9._-]+$/;
const DOMAIN_NS_PREFIX = /^(?:code|doc|ops|org|work|c4|container|product|component)\./;
const DOMAIN_NS_RE = /(?:code|doc|ops|org|work|c4|container|product|component)\\\./;
const SCALAR_KEYS = new Set(["prefix", "entityType", "kind", "catalogId", "target", "relationType"]);

type Bindings = ReadonlyMap<string, ts.Expression>;

function isFreezeCall(expr: ts.Expression): expr is ts.CallExpression {
  return ts.isCallExpression(expr) && expr.expression.getText() === "Object.freeze" && expr.arguments[0] !== undefined;
}

function addScalar(node: ts.Expression, out: Set<string>, bindings: Bindings): void {
  const val = foldString(node, bindings);
  if (val && val.trim()) out.add(val);
}

function addFromList(node: ts.Expression, out: Set<string>, bindings: Bindings): void {
  const raw = unwrap(node);
  if (ts.isIdentifier(raw)) {
    const bound = bindings.get(raw.text);
    if (bound && bound !== raw) addFromList(bound, out, bindings);
    return;
  }
  if (isFreezeCall(raw) && raw.arguments[0]) {
    addFromList(raw.arguments[0], out, bindings);
    return;
  }
  if (ts.isArrayLiteralExpression(raw)) {
    for (const el of raw.elements) addFromList(el, out, bindings);
    return;
  }
  addScalar(raw, out, bindings);
}

function addFromEndpoints(node: ts.Expression, out: Set<string>, bindings: Bindings): void {
  const raw = unwrap(node);
  if (isFreezeCall(raw) && raw.arguments[0]) {
    addFromEndpoints(raw.arguments[0], out, bindings);
    return;
  }
  if (!ts.isObjectLiteralExpression(raw)) return;
  for (const prop of raw.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = ts.isComputedPropertyName(prop.name) ? foldString(prop.name.expression, bindings) : keyText(prop.name);
    if (key) out.add(key);
    addFromList(prop.initializer, out, bindings);
  }
}

const REL_LIST_KEYS = new Set(["out", "in", "keyOnly"]);

function unwrapRef(node: ts.Expression, bindings: Bindings): ts.Expression | undefined {
  const raw = unwrap(node);
  if (ts.isIdentifier(raw)) {
    const bound = bindings.get(raw.text);
    return bound && bound !== raw ? unwrapRef(bound, bindings) : undefined;
  }
  return isFreezeCall(raw) && raw.arguments[0] ? unwrapRef(raw.arguments[0], bindings) : raw;
}

function addFromRelations(node: ts.Expression, out: Set<string>, bindings: Bindings): void {
  const raw = unwrapRef(node, bindings);
  if (!raw || !ts.isObjectLiteralExpression(raw)) return;
  for (const prop of raw.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = keyText(prop.name);
    if (key === "endpoints") addFromEndpoints(prop.initializer, out, bindings);
    else if (key && REL_LIST_KEYS.has(key)) addFromList(prop.initializer, out, bindings);
  }
}

function collectMetaTerms(sf: ts.SourceFile, out: Set<string>): void {
  const bindings = collectBindings(sf);
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const key = keyText(node.name);
      if (key && SCALAR_KEYS.has(key)) addScalar(node.initializer, out, bindings);
      else if (key === "relationTypes") addFromList(node.initializer, out, bindings);
      else if (key === "relations") addFromRelations(node.initializer, out, bindings);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function collectDomainTerms(root: string, files: readonly string[]): Set<string> {
  const terms = new Set<string>();
  for (const file of files) {
    const match = ENTITY_META_FILE.exec(file);
    if (!match) continue;
    if (match[1]) terms.add(match[1]);
    collectMetaTerms(parseTs(root, file), terms);
  }
  return terms;
}

const isModuleSpec = (node: ts.Node): boolean => {
  const parent = node.parent as ts.Node | undefined;
  return (
    parent !== undefined &&
    (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
    parent.moduleSpecifier === node
  );
};

const isDomainValue = (val: string, terms: ReadonlySet<string>): boolean => terms.has(val) || DOMAIN_NS.test(val);

function checkMemberName(
  node: ts.PropertyAssignment | ts.MethodDeclaration | ts.PropertyDeclaration,
  terms: ReadonlySet<string>,
  bindings: Bindings,
  report: (n: ts.Node, v: string) => void,
): void {
  const k = ts.isComputedPropertyName(node.name) ? foldString(node.name.expression, bindings) : keyText(node.name);
  if (k && isDomainValue(k, terms)) report(node.name, k);
}

function checkSpecial(node: ts.Node, report: (n: ts.Node, v: string) => void): boolean {
  if (ts.isRegularExpressionLiteral(node) && DOMAIN_NS_RE.test(node.text)) {
    report(node, node.text);
    return true;
  }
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
  if (isModuleSpec(node) || checkSpecial(node, report)) return;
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
    const report = (node: ts.Node, value: string): void => {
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
