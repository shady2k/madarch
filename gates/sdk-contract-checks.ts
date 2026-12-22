import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import type { ContractCatalog } from "./sdk-contracts.ts";

export interface Binding {
  readonly pkg: string;
  readonly exported: string;
}

export interface Scope {
  readonly vars: Map<string, string>;
  readonly comps: Map<string, string>;
}

export interface State {
  readonly imports: Map<string, Binding>;
  readonly extTypes: Set<string>;
  readonly scopes: Scope[];
}

const isLocalRef = (node: ts.TypeNode | undefined): node is ts.TypeReferenceNode & { typeName: ts.Identifier } =>
  Boolean(node && ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName));

const lookup = (scopes: readonly Scope[], name: string, key: "vars" | "comps"): string | undefined => {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const val = scopes[i]?.[key].get(name);
    if (val) return val;
  }
  return undefined;
};

function genericProp(node: ts.CallExpression, sf: ts.SourceFile, file: string, st: State, out: Violation[]) {
  const args = node.typeArguments;
  if (!args?.length) return undefined;
  const arg = args[0];
  const b = args.length === 1 && isLocalRef(arg) ? st.imports.get(arg.typeName.text) : undefined;
  if (b?.pkg === "@madarch/contract-ui") return b.exported;
  add(out, "sdk/no-component-generic-ext", file, lineOf(sf, (arg ?? node).getStart(sf)), "use @madarch/contract-ui");
  return undefined;
}

function bindComponentVar(node: ts.CallExpression, type: string | undefined, st: State): void {
  const parent = node.parent;
  const frame = st.scopes[st.scopes.length - 1];
  if (type && frame && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    frame.comps.set(parent.name.text, type);
  }
}

export function checkComponent(
  node: ts.CallExpression,
  sf: ts.SourceFile,
  file: string,
  st: State,
  cat: ContractCatalog,
  out: Violation[],
): void {
  const idArg = node.arguments[0];
  const fromId = idArg && ts.isStringLiteralLike(idArg) ? cat.resolveComponentProps(idArg.text) : undefined;
  const generic = genericProp(node, sf, file, st, out);
  const type = generic && cat.interfaces.has(generic) ? generic : fromId;
  bindComponentVar(node, type, st);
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
  st: State,
  out: Violation[],
): void {
  const line = lineOf(sf, node.getStart(sf));
  if (node.type.kind === ts.SyntaxKind.AnyKeyword) add(out, "sdk/no-unsafe-cast", file, line, "unsafe `as any` cast");
  else if (ts.isAsExpression(node) && doubleCast(node))
    add(out, "sdk/no-unsafe-cast", file, line, "unsafe double cast");
  else if (isLocalRef(node.type) && st.extTypes.has(node.type.typeName.text)) {
    const t = node.type.typeName.text;
    add(out, "sdk/no-unsafe-cast", file, line, `cast to extended contract type ${t}`);
  }
}

function propOf(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

function reportAccess(
  file: string,
  line: number,
  prop: string,
  iface: string | undefined,
  cat: ContractCatalog,
  out: Violation[],
): void {
  if (prop.startsWith("_")) {
    add(out, "sdk/no-private-contract-prop", file, line, `private .${prop} forbidden`);
    return;
  }
  const allowed = iface ? cat.interfaces.get(iface) : undefined;
  if (iface && allowed && !allowed.has(prop)) {
    add(out, "sdk/no-private-contract-prop", file, line, `${prop} is not declared on ${iface}`);
  }
}

export function checkAccess(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  sf: ts.SourceFile,
  file: string,
  st: State,
  cat: ContractCatalog,
  out: Violation[],
): void {
  if (!ts.isIdentifier(node.expression)) return;
  const prop = propOf(node);
  if (!prop) return;
  const iface = lookup(st.scopes, node.expression.text, "vars");
  const isSdkHint = /^(?:ctx|context|props)$/.test(node.expression.text) && prop.startsWith("_");
  if (!iface && !isSdkHint) return;
  reportAccess(file, lineOf(sf, node.getStart(sf)), prop, iface, cat, out);
}

function badJsxAttr(attr: ts.JsxAttributeLike, allowed: ReadonlySet<string>): ts.JsxAttribute | undefined {
  if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name) || attr.name.text === "key") return undefined;
  return allowed.has(attr.name.text) ? undefined : attr;
}

export function checkJsx(
  node: ts.JsxOpeningLikeElement,
  sf: ts.SourceFile,
  file: string,
  st: State,
  cat: ContractCatalog,
  out: Violation[],
): void {
  const iface = ts.isIdentifier(node.tagName) ? lookup(st.scopes, node.tagName.text, "comps") : undefined;
  const allowed = iface ? cat.interfaces.get(iface) : undefined;
  if (!iface || !allowed) return;
  for (const raw of node.attributes.properties) {
    const bad = badJsxAttr(raw, allowed);
    if (!bad) continue;
    add(
      out,
      "sdk/no-private-contract-prop",
      file,
      lineOf(sf, bad.getStart(sf)),
      `"${bad.name.getText(sf)}" not on ${iface}`,
    );
  }
}
