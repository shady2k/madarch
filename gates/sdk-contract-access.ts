import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import type { RuleState } from "./sdk-contract-checks.ts";
import type { ContractSymbol } from "./sdk-contracts.ts";

const propOf = (n: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined =>
  ts.isPropertyAccessExpression(n)
    ? n.name.text
    : ts.isStringLiteralLike(n.argumentExpression)
      ? n.argumentExpression.text
      : undefined;

function checkOriginProp(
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
  if (prop && origin) checkOriginProp(node, prop, origin, sf, file, st, out);
}
