import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { checkAccess, checkCast, checkComponent, checkJsx, type Binding, type State } from "./sdk-contract-checks.ts";
import type { ContractCatalog } from "./sdk-contracts.ts";

const CONTRACT_PKG_RE = /^@madarch\/(?:contract-[a-z0-9-]+|plugin-api)$/;
const WRAPPERS = new Set(["Omit", "Pick", "Partial", "Required", "Readonly"]);
const isContractPkg = (pkg: string): boolean => CONTRACT_PKG_RE.test(pkg);
const isComponentCall = (n: ts.CallExpression): boolean =>
  ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "component";

function addImportBindings(stmt: ts.ImportDeclaration, map: Map<string, Binding>): void {
  if (!ts.isStringLiteral(stmt.moduleSpecifier) || !isContractPkg(stmt.moduleSpecifier.text)) return;
  const named = stmt.importClause?.namedBindings;
  if (!named || !ts.isNamedImports(named)) return;
  for (const el of named.elements) {
    map.set(el.name.text, { pkg: stmt.moduleSpecifier.text, exported: (el.propertyName ?? el.name).text });
  }
}

function collectImports(sf: ts.SourceFile): Map<string, Binding> {
  const map = new Map<string, Binding>();
  for (const stmt of sf.statements) if (ts.isImportDeclaration(stmt)) addImportBindings(stmt, map);
  return map;
}

function unwrapWrapper(node: ts.TypeReferenceNode, imports: ReadonlyMap<string, Binding>): string | undefined {
  const first = node.typeArguments?.[0];
  return ts.isIdentifier(node.typeName) && WRAPPERS.has(node.typeName.text) && first
    ? refContract(first, imports)
    : undefined;
}

function refContract(node: ts.TypeNode, imports: ReadonlyMap<string, Binding>): string | undefined {
  if (ts.isParenthesizedTypeNode(node)) return refContract(node.type, imports);
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName)) return undefined;
  return imports.get(node.typeName.text)?.exported ?? unwrapWrapper(node, imports);
}

function checkTypeAlias(stmt: ts.TypeAliasDeclaration, sf: ts.SourceFile, file: string, st: State, out: Violation[]) {
  if (!ts.isIntersectionTypeNode(stmt.type)) return;
  const base = stmt.type.types.map((part) => refContract(part, st.imports)).find(Boolean);
  if (!base) return;
  st.extTypes.add(stmt.name.text);
  add(out, "sdk/no-contract-extension", file, lineOf(sf, stmt.getStart(sf)), `do not extend ${base} locally`);
}

function checkExtendsClause(
  clause: ts.HeritageClause,
  name: string,
  sf: ts.SourceFile,
  file: string,
  st: State,
  out: Violation[],
): void {
  const isUi = file.startsWith("plugins/ui/");
  for (const expr of clause.types) {
    const b = ts.isIdentifier(expr.expression) ? st.imports.get(expr.expression.text) : undefined;
    if (!b || (b.exported === "UiHtmlProps" && isUi)) continue;
    st.extTypes.add(name);
    add(out, "sdk/no-contract-extension", file, lineOf(sf, expr.getStart(sf)), `do not extend ${b.exported} locally`);
  }
}

function checkInterface(stmt: ts.InterfaceDeclaration, sf: ts.SourceFile, file: string, st: State, out: Violation[]) {
  for (const c of stmt.heritageClauses ?? []) {
    if (c.token === ts.SyntaxKind.ExtendsKeyword) checkExtendsClause(c, stmt.name.text, sf, file, st, out);
  }
}

function typedBinding(node: ts.Node, imports: ReadonlyMap<string, Binding>): [string, string] | undefined {
  if (!ts.isParameter(node) && !ts.isVariableDeclaration(node)) return undefined;
  if (!ts.isIdentifier(node.name) || !node.type || !ts.isTypeReferenceNode(node.type)) return undefined;
  const name = ts.isIdentifier(node.type.typeName) ? node.type.typeName.text : "";
  const b = imports.get(name);
  return b ? [node.name.text, b.exported] : undefined;
}

function recordVar(node: ts.Node, st: State): void {
  const entry = typedBinding(node, st.imports);
  const frame = st.scopes[st.scopes.length - 1];
  if (entry && frame) frame.vars.set(entry[0], entry[1]);
}

function checkDecl(node: ts.Node, sf: ts.SourceFile, file: string, st: State, out: Violation[]): boolean {
  if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && isContractPkg(node.name.text)) {
    add(out, "sdk/no-contract-extension", file, lineOf(sf, node.getStart(sf)), `cannot augment ${node.name.text}`);
    return true;
  }
  if (ts.isTypeAliasDeclaration(node)) {
    checkTypeAlias(node, sf, file, st, out);
    return true;
  }
  if (ts.isInterfaceDeclaration(node)) {
    checkInterface(node, sf, file, st, out);
    return true;
  }
  return false;
}

function isAccess(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

function isJsxOpen(node: ts.Node): node is ts.JsxOpeningLikeElement {
  return ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
}

function checkExpr(node: ts.Node, sf: ts.SourceFile, file: string, st: State, cat: ContractCatalog, out: Violation[]) {
  if (ts.isCallExpression(node)) {
    if (isComponentCall(node)) checkComponent(node, sf, file, st, cat, out);
  } else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    checkCast(node, sf, file, st, out);
  } else if (isAccess(node)) {
    checkAccess(node, sf, file, st, cat, out);
  } else if (isJsxOpen(node)) {
    checkJsx(node, sf, file, st, cat, out);
  }
}

export function checkSdkContracts(sf: ts.SourceFile, file: string, cat: ContractCatalog, out: Violation[]): void {
  const st: State = {
    imports: collectImports(sf),
    extTypes: new Set(),
    scopes: [{ vars: new Map(), comps: new Map() }],
  };
  const visit = (node: ts.Node): void => {
    const enter = ts.isFunctionLike(node);
    if (enter) st.scopes.push({ vars: new Map(), comps: new Map() });
    recordVar(node, st);
    if (!checkDecl(node, sf, file, st, out)) checkExpr(node, sf, file, st, cat, out);
    ts.forEachChild(node, visit);
    if (enter) st.scopes.pop();
  };
  visit(sf);
}
