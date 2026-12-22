import ts from "typescript";
import { keyText } from "./entity-runtime-fold.ts";
import { ModLoader } from "./entity-runtime-resolve.ts";

const ENTITY_META_FILE = /^plugins\/entity\/([^/]+)\/src\/(schema|spec)\.ts$/;
const SCALAR_KEYS = new Set(["prefix", "entityType", "kind", "catalogId", "target", "relationType"]);
const REL_LIST_KEYS = new Set(["out", "in", "keyOnly"]);

function addScalar(file: string, node: ts.Expression, loader: ModLoader, out: Set<string>): void {
  const val = loader.fold(file, node);
  if (val && val.trim()) out.add(val);
}

function isSetNew(expr: ts.Expression): expr is ts.NewExpression {
  return (
    ts.isNewExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "Set" &&
    expr.arguments?.[0] !== undefined
  );
}

function addFromResolved(
  file: string,
  expr: ts.Expression,
  loader: ModLoader,
  out: Set<string>,
  seen: Set<string>,
): void {
  if (isSetNew(expr)) {
    const arg = expr.arguments?.[0];
    if (arg) addFromList(file, arg, loader, out, seen);
    return;
  }
  if (ts.isArrayLiteralExpression(expr)) {
    for (const el of expr.elements) addFromList(file, el, loader, out, seen);
    return;
  }
  addScalar(file, expr, loader, out);
}

function addFromList(file: string, node: ts.Expression, loader: ModLoader, out: Set<string>, seen: Set<string>): void {
  if (ts.isSpreadElement(node)) {
    addFromList(file, node.expression, loader, out, seen);
    return;
  }
  const key = `${file}:${String(node.pos)}:${String(node.end)}`;
  if (seen.has(key)) return;
  seen.add(key);
  const resolved = loader.resolveExpr(file, node);
  if (resolved) addFromResolved(resolved.file, resolved.expr, loader, out, seen);
}

function addFromEndpoints(
  file: string,
  node: ts.Expression,
  loader: ModLoader,
  out: Set<string>,
  seen: Set<string>,
): void {
  const resolved = loader.resolveExpr(file, node);
  if (!resolved || !ts.isObjectLiteralExpression(resolved.expr)) return;
  for (const prop of resolved.expr.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const k = ts.isComputedPropertyName(prop.name)
      ? loader.fold(resolved.file, prop.name.expression)
      : keyText(prop.name);
    if (k) out.add(k);
    addFromList(resolved.file, prop.initializer, loader, out, seen);
  }
}

function addFromRelations(file: string, node: ts.Expression, loader: ModLoader, out: Set<string>): void {
  const resolved = loader.resolveExpr(file, node);
  if (!resolved || !ts.isObjectLiteralExpression(resolved.expr)) return;
  for (const prop of resolved.expr.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = keyText(prop.name);
    if (key === "endpoints") addFromEndpoints(resolved.file, prop.initializer, loader, out, new Set());
    else if (key && REL_LIST_KEYS.has(key)) addFromList(resolved.file, prop.initializer, loader, out, new Set());
  }
}

function collectMetaTerms(file: string, loader: ModLoader, out: Set<string>): void {
  const sf = loader.load(file).sf;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const key = keyText(node.name);
      if (key && SCALAR_KEYS.has(key)) addScalar(file, node.initializer, loader, out);
      else if (key === "relationTypes") addFromList(file, node.initializer, loader, out, new Set());
      else if (key === "relations") addFromRelations(file, node.initializer, loader, out);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function collectDomainTerms(root: string, files: readonly string[]): Set<string> {
  const loader = new ModLoader(root, new Set(files));
  const terms = new Set<string>();
  for (const file of files) {
    const match = ENTITY_META_FILE.exec(file);
    if (!match) continue;
    if (match[1]) terms.add(match[1]);
    collectMetaTerms(file, loader, terms);
  }
  return terms;
}
