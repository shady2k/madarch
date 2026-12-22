import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import type { ContractSymbol, SdkProgram } from "./sdk-contracts.ts";

export interface RuleState {
  readonly sdk: SdkProgram;
  readonly extTypes: Set<ts.Symbol>;
  readonly contractVars: Map<ts.Symbol, ContractSymbol>;
  readonly compVars: Map<ts.Symbol, readonly ContractSymbol[]>;
}
const isSingleTypeRef = (node: ts.CallExpression): ts.TypeReferenceNode | undefined => {
  const args = node.typeArguments;
  return args?.length === 1 && args[0] && ts.isTypeReferenceNode(args[0]) ? args[0] : undefined;
};
function directUiGeneric(node: ts.CallExpression, sf: ts.SourceFile, file: string, st: RuleState, out: Violation[]) {
  const arg = node.typeArguments?.[0];
  if (!arg) return undefined;
  const ref = isSingleTypeRef(node);
  const sym = ref ? st.sdk.resolveContractSymbol(st.sdk.checker.getSymbolAtLocation(ref.typeName)) : undefined;
  if (sym?.pkg === "@madarch/contract-ui") return sym;
  add(out, "sdk/no-component-generic-ext", file, lineOf(sf, arg.getStart(sf)), "use @madarch/contract-ui export");
  return undefined;
}
function checkGenericId(
  generic: ContractSymbol | undefined,
  fromId: readonly ContractSymbol[],
  id: string,
  node: ts.CallExpression,
  sf: ts.SourceFile,
  file: string,
  out: Violation[],
): void {
  if (!generic || !fromId.length || fromId.some((i) => i.key === generic.key)) return;
  const line = lineOf(sf, (node.typeArguments?.[0] ?? node).getStart(sf));
  const want = fromId.map((i) => i.name).join(" | ");
  add(out, "sdk/no-component-generic-ext", file, line, `${generic.key} != ${want} for ${id}`);
}
function boundContracts(generic: ContractSymbol | undefined, fromId: readonly ContractSymbol[]) {
  if (!fromId.length) return generic ? [generic] : [];
  return generic && fromId.find((i) => i.key === generic.key) ? [generic] : fromId;
}
function bindTarget(node: ts.CallExpression, contracts: readonly ContractSymbol[], st: RuleState): void {
  if (!contracts.length || !ts.isVariableDeclaration(node.parent) || !ts.isIdentifier(node.parent.name)) return;
  const sym = st.sdk.checker.getSymbolAtLocation(node.parent.name);
  if (sym) st.compVars.set(sym, contracts);
}
export function checkComponent(n: ts.CallExpression, sf: ts.SourceFile, f: string, st: RuleState, out: Violation[]) {
  const idArg = n.arguments[0];
  const id = idArg && ts.isStringLiteralLike(idArg) ? idArg.text : undefined;
  const fromId = id ? st.sdk.resolveComponent(id) : [];
  const generic = directUiGeneric(n, sf, f, st, out);
  if (id) checkGenericId(generic, fromId, id, n, sf, f, out);
  bindTarget(n, boundContracts(generic, fromId), st);
}
function doubleCast(node: ts.AsExpression): boolean {
  const inner = ts.isParenthesizedExpression(node.expression) ? node.expression.expression : node.expression;
  if (!ts.isAsExpression(inner) && !ts.isTypeAssertionExpression(inner)) return false;
  return inner.type.kind === ts.SyntaxKind.UnknownKeyword || inner.type.kind === ts.SyntaxKind.AnyKeyword;
}
export function checkCast(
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
const propOf = (n: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined =>
  ts.isPropertyAccessExpression(n)
    ? n.name.text
    : ts.isStringLiteralLike(n.argumentExpression)
      ? n.argumentExpression.text
      : undefined;
function checkPropMember(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  prop: string,
  origin: ContractSymbol,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
): void {
  const line = lineOf(sf, node.getStart(sf));
  if (prop.startsWith("_")) {
    add(out, "sdk/no-private-contract-prop", file, line, `private .${prop} forbidden on ${origin.key}`);
    return;
  }
  const info = st.sdk.typeInfo(st.sdk.checker.getTypeAtLocation(node.expression));
  if (!info.open && !info.members.has(prop)) {
    add(out, "sdk/no-private-contract-prop", file, line, `${prop} is not declared on ${origin.key}`);
  }
}
export function checkAccess(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
): void {
  const prop = propOf(node);
  const sym =
    prop && ts.isIdentifier(node.expression) ? st.sdk.checker.getSymbolAtLocation(node.expression) : undefined;
  const origin = sym ? st.contractVars.get(sym) : undefined;
  if (prop && origin) checkPropMember(node, prop, origin, sf, file, st, out);
}
function checkSpread(
  attr: ts.JsxSpreadAttribute,
  allowed: ReadonlySet<string>,
  label: string,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
): void {
  const info = st.sdk.typeInfo(st.sdk.checker.getTypeAtLocation(attr.expression));
  const line = lineOf(sf, attr.getStart(sf));
  if (info.open) {
    add(out, "sdk/no-private-contract-prop", file, line, `unverified JSX spread onto ${label}`);
    return;
  }
  for (const name of info.members) {
    if (name !== "key" && !allowed.has(name)) {
      add(out, "sdk/no-private-contract-prop", file, line, `spread "${name}" not on ${label}`);
    }
  }
}
function checkJsxProp(
  raw: ts.JsxAttributeLike,
  allowed: ReadonlySet<string>,
  label: string,
  sf: ts.SourceFile,
  file: string,
  st: RuleState,
  out: Violation[],
): void {
  if (ts.isJsxSpreadAttribute(raw)) {
    checkSpread(raw, allowed, label, sf, file, st, out);
    return;
  }
  if (!ts.isIdentifier(raw.name) || raw.name.text === "key" || allowed.has(raw.name.text)) return;
  add(out, "sdk/no-private-contract-prop", file, lineOf(sf, raw.getStart(sf)), `"${raw.name.text}" not on ${label}`);
}
export function checkJsx(n: ts.JsxOpeningLikeElement, sf: ts.SourceFile, f: string, st: RuleState, out: Violation[]) {
  const sym = ts.isIdentifier(n.tagName) ? st.sdk.checker.getSymbolAtLocation(n.tagName) : undefined;
  const contracts = sym ? st.compVars.get(sym) : undefined;
  if (!contracts?.length || contracts.some((c) => c.open)) return;
  const allowed = new Set(contracts.flatMap((c) => [...c.members]));
  const label = contracts.map((c) => c.name).join(" | ");
  for (const raw of n.attributes.properties) checkJsxProp(raw, allowed, label, sf, f, st, out);
}
