import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { isHostNodeDelegation } from "./sdk-contract-access.ts";
import type { ContractSymbol, SdkProgram } from "./sdk-contracts.ts";
import { resolveIds } from "./ui-contributions.ts";
import { constInit, unwrapValueExpr } from "./ui-slot-eval.ts";

export interface RuleState {
  readonly sdk: SdkProgram;
  readonly extTypes: Set<ts.Symbol>;
  readonly contractVars: Map<ts.Symbol, ContractSymbol>;
  readonly compVars: Map<ts.Symbol, readonly (readonly ContractSymbol[])[]>;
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

function checkGenericAgainstId(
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

function checkOneId(
  id: string,
  n: ts.CallExpression,
  generic: ContractSymbol | undefined,
  sf: ts.SourceFile,
  f: string,
  st: RuleState,
  out: Violation[],
): readonly ContractSymbol[] | undefined {
  const entry = st.sdk.resolveComponent(id);
  if (!entry || entry.unresolved || entry.contracts.length === 0) {
    add(out, "sdk/no-component-generic-ext", f, lineOf(sf, n.getStart(sf)), `unresolved public contract for ${id}`);
    return undefined;
  }
  checkGenericAgainstId(generic, entry.contracts, id, n, sf, f, out);
  const matched = generic ? entry.contracts.find((c) => c.key === generic.key) : undefined;
  return matched ? [matched] : entry.contracts;
}

function resolveIdGroups(
  n: ts.CallExpression,
  generic: ContractSymbol | undefined,
  sf: ts.SourceFile,
  f: string,
  st: RuleState,
  out: Violation[],
): (readonly ContractSymbol[])[] {
  const ids = resolveIds(n.arguments[0], st.sdk.checker);
  if (ids.length === 0) {
    add(out, "sdk/no-component-generic-ext", f, lineOf(sf, n.getStart(sf)), "unresolved component ID contract");
    return generic ? [[generic]] : [];
  }
  return ids
    .map((id) => checkOneId(id, n, generic, sf, f, st, out))
    .filter((group): group is readonly ContractSymbol[] => group !== undefined);
}

function bindTarget(node: ts.CallExpression, groups: readonly (readonly ContractSymbol[])[], st: RuleState): void {
  if (!groups.length || !ts.isVariableDeclaration(node.parent) || !ts.isIdentifier(node.parent.name)) return;
  const sym = st.sdk.checker.getSymbolAtLocation(node.parent.name);
  if (sym) st.compVars.set(sym, groups);
}

export function checkComponent(n: ts.CallExpression, sf: ts.SourceFile, f: string, st: RuleState, out: Violation[]) {
  const generic = directUiGeneric(n, sf, f, st, out);
  if (isHostNodeDelegation(n, f, st.sdk)) return;
  const groups = resolveIdGroups(n, generic, sf, f, st, out);
  bindTarget(n, groups, st);
}

function allowedForGroups(groups: readonly (readonly ContractSymbol[])[]) {
  const sets: Set<string>[] = [];
  for (const group of groups) {
    if (group.some((c) => c.open)) continue;
    sets.push(new Set(group.flatMap((c) => [...c.members])));
  }
  if (sets.length === 0) return null;
  const [first, ...rest] = sets;
  const allowed = new Set([...(first ?? [])].filter((name) => rest.every((s) => s.has(name))));
  const label = groups.map((g) => g.map((c) => c.name).join(" | ")).join(" & ");
  return { allowed, label };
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
  const branches = st.sdk.spreadBranches(st.sdk.checker.getTypeAtLocation(attr.expression));
  const line = lineOf(sf, attr.getStart(sf));
  const reported = new Set<string>();
  for (const info of branches) {
    if (info.open) {
      add(out, "sdk/no-private-contract-prop", file, line, `unverified JSX spread onto ${label}`);
      return;
    }
    for (const name of info.members) {
      if (name === "key" || allowed.has(name) || reported.has(name)) continue;
      reported.add(name);
      add(out, "sdk/no-private-contract-prop", file, line, `spread "${name}" not on ${label}`);
    }
  }
}

function checkJsxAttr(
  raw: ts.JsxAttributeLike,
  target: { readonly allowed: ReadonlySet<string>; readonly label: string },
  sf: ts.SourceFile,
  f: string,
  st: RuleState,
  out: Violation[],
): void {
  if (ts.isJsxSpreadAttribute(raw)) {
    checkSpread(raw, target.allowed, target.label, sf, f, st, out);
    return;
  }
  if (!ts.isIdentifier(raw.name) || raw.name.text === "key" || target.allowed.has(raw.name.text)) return;
  const line = lineOf(sf, raw.getStart(sf));
  add(out, "sdk/no-private-contract-prop", f, line, `"${raw.name.text}" not on ${target.label}`);
}

function resolveCompGroups(
  sym: ts.Symbol | undefined,
  st: RuleState,
  seen = new Set<ts.Symbol>(),
): readonly (readonly ContractSymbol[])[] | undefined {
  if (!sym || seen.has(sym)) return undefined;
  const direct = st.compVars.get(sym);
  if (direct) return direct;
  seen.add(sym);
  const init = constInit(sym);
  const expr = init ? unwrapValueExpr(init) : undefined;
  return expr && ts.isIdentifier(expr)
    ? resolveCompGroups(st.sdk.checker.getSymbolAtLocation(expr), st, seen)
    : undefined;
}

export function checkJsx(n: ts.JsxOpeningLikeElement, sf: ts.SourceFile, f: string, st: RuleState, out: Violation[]) {
  const sym = ts.isIdentifier(n.tagName) ? st.sdk.checker.getSymbolAtLocation(n.tagName) : undefined;
  const groups = resolveCompGroups(sym, st);
  const target = groups ? allowedForGroups(groups) : null;
  if (!target) return;
  for (const raw of n.attributes.properties) checkJsxAttr(raw, target, sf, f, st, out);
}
