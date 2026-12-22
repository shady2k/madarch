import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { checkAccess } from "./sdk-contract-access.ts";
import { checkComponent, checkJsx, type RuleState } from "./sdk-contract-checks.ts";
import type { ContractSymbol, SdkProgram } from "./sdk-contracts.ts";

const CONTRACT_AUG_RE = /^@madarch\/(?:contract-[a-z0-9-]+|plugin-api)$/;
const WRAPPERS = new Set(["Omit", "Pick", "Partial", "Required", "Readonly"]);

function unwrapContractRef(node: ts.TypeNode, sdk: SdkProgram): ContractSymbol | undefined {
  if (ts.isParenthesizedTypeNode(node)) return unwrapContractRef(node.type, sdk);
  if (!ts.isTypeReferenceNode(node)) return undefined;
  const direct = sdk.resolveContractSymbol(sdk.checker.getSymbolAtLocation(node.typeName));
  if (direct) return direct;
  const first = node.typeArguments?.[0];
  return ts.isIdentifier(node.typeName) && WRAPPERS.has(node.typeName.text) && first
    ? unwrapContractRef(first, sdk)
    : undefined;
}

function doubleCast(node: ts.AsExpression): boolean {
  const inner = ts.isParenthesizedExpression(node.expression) ? node.expression.expression : node.expression;
  if (!ts.isAsExpression(inner) && !ts.isTypeAssertionExpression(inner)) return false;
  return inner.type.kind === ts.SyntaxKind.UnknownKeyword || inner.type.kind === ts.SyntaxKind.AnyKeyword;
}

function checkCast(
  node: ts.AsExpression | ts.TypeAssertion,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
): void {
  const line = lineOf(sf, node.getStart(sf));
  if (node.type.kind === ts.SyntaxKind.AnyKeyword) {
    add(out, "sdk/no-unsafe-cast", file, line, "unsafe `as any` cast");
    return;
  }
  if (ts.isAsExpression(node) && doubleCast(node)) {
    add(out, "sdk/no-unsafe-cast", file, line, "unsafe double cast");
    return;
  }
  const sym = ts.isTypeReferenceNode(node.type) ? st.sdk.checker.getSymbolAtLocation(node.type.typeName) : undefined;
  if (sym && st.extTypes.has(sym)) {
    add(out, "sdk/no-unsafe-cast", file, line, `cast to extended contract type ${node.type.getText(sf)}`);
  }
}

function checkTypeAlias(
  stmt: ts.TypeAliasDeclaration,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
) {
  if (!ts.isIntersectionTypeNode(stmt.type)) return;
  const base = stmt.type.types.map((part) => unwrapContractRef(part, st.sdk)).find(Boolean);
  if (!base) return;
  const sym = st.sdk.checker.getSymbolAtLocation(stmt.name);
  if (sym) st.extTypes.add(sym);
  add(out, "sdk/no-contract-extension", file, lineOf(sf, stmt.getStart(sf)), `do not extend ${base.key} locally`);
}

function isAllowedUiHtmlMixin(base: ContractSymbol, file: string): boolean {
  return base.key === "@madarch/contract-ui::UiHtmlProps" && file.startsWith("plugins/ui/");
}

function checkExtendsClause(
  clause: ts.HeritageClause,
  ifaceName: ts.Identifier,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
): void {
  for (const expr of clause.types) {
    const base = st.sdk.resolveContractSymbol(st.sdk.checker.getSymbolAtLocation(expr.expression));
    if (!base || isAllowedUiHtmlMixin(base, file)) continue;
    const sym = st.sdk.checker.getSymbolAtLocation(ifaceName);
    if (sym) st.extTypes.add(sym);
    add(out, "sdk/no-contract-extension", file, lineOf(sf, expr.getStart(sf)), `do not extend ${base.key} locally`);
  }
}

function checkInterface(
  stmt: ts.InterfaceDeclaration,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
) {
  for (const c of stmt.heritageClauses ?? []) {
    if (c.token === ts.SyntaxKind.ExtendsKeyword) checkExtendsClause(c, stmt.name, sf, file, st, out);
  }
}

function recordTypedBinding(node: ts.Node, st: RuleState): void {
  if (!ts.isParameter(node) && !ts.isVariableDeclaration(node)) return;
  if (!ts.isIdentifier(node.name) || !node.type) return;
  const origin = unwrapContractRef(node.type, st.sdk);
  const sym = origin ? st.sdk.checker.getSymbolAtLocation(node.name) : undefined;
  if (origin && sym) st.contractVars.set(sym, origin);
}

function isContractModuleAug(
  node: ts.Node,
  sdk: SdkProgram,
): node is ts.ModuleDeclaration & { name: ts.StringLiteral } {
  if (!ts.isModuleDeclaration(node) || !ts.isStringLiteral(node.name)) return false;
  return sdk.contractPkgs.has(node.name.text) || CONTRACT_AUG_RE.test(node.name.text);
}

function checkDecl(node: ts.Node, sf: ts.SourceFile, file: string, st: RuleState, out: Violation[]): boolean {
  if (isContractModuleAug(node, st.sdk)) {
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

function checkExpr(node: ts.Node, sf: ts.SourceFile, file: string, st: RuleState, out: Violation[]): void {
  if (ts.isCallExpression(node) && st.sdk.isSdkComponentCall(node)) {
    checkComponent(node, sf, file, st, out);
  } else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    checkCast(node, sf, file, st, out);
  } else if (isAccess(node)) {
    checkAccess(node, sf, file, st.sdk, st.contractVars, out);
  } else if (isJsxOpen(node)) {
    checkJsx(node, sf, file, st, out);
  }
}

export function checkSdkContracts(sf: ts.SourceFile, file: string, sdk: SdkProgram, out: Violation[]): void {
  const st: RuleState = { sdk, extTypes: new Set(), contractVars: new Map(), compVars: new Map() };
  const visit = (node: ts.Node): void => {
    recordTypedBinding(node, st);
    if (!checkDecl(node, sf, file, st, out)) checkExpr(node, sf, file, st, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
