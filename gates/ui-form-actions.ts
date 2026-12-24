import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

type JsxFormRole = "form" | "actions" | "button";
const FORM_ROLE_BY_NAME: Readonly<Record<string, JsxFormRole>> = {
  Form: "form",
  Button: "button",
};
const PROP_ACTIONS_NAMES = new Set(["FormActions", "Actions"]);
const COMPONENT_ROLE: Readonly<Record<string, JsxFormRole>> = {
  "ui.form": "form",
  "ui.form-actions": "actions",
  "ui.button": "button",
};

type AliasInfo = {
  readonly aliases: ReadonlyMap<string, JsxFormRole>;
  readonly localDeclarations: ReadonlySet<string>;
};
type FormScope = { readonly form: number; readonly actions: number };
type ScanContext = {
  readonly sf: ts.SourceFile;
  readonly file: string;
  readonly out: Violation[];
  readonly info: AliasInfo;
};

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression;
  return current;
}

function componentCallId(expr: ts.Expression | undefined): string | undefined {
  if (!expr) return undefined;
  const inner = unwrapExpression(expr);
  if (!ts.isCallExpression(inner)) return undefined;
  const first = inner.arguments[0];
  return first && ts.isStringLiteralLike(first) ? first.text : undefined;
}

function bindAlias(name: ts.BindingName, expr: ts.Expression | undefined, aliases: Map<string, JsxFormRole>): void {
  if (!ts.isIdentifier(name)) return;
  const id = componentCallId(expr);
  const role = id ? COMPONENT_ROLE[id] : undefined;
  if (role) aliases.set(name.text, role);
}

function bindArrayAliases(
  pattern: ts.ArrayBindingPattern,
  init: ts.Expression,
  aliases: Map<string, JsxFormRole>,
): void {
  if (!ts.isArrayLiteralExpression(init)) return;
  pattern.elements.forEach((element, index) => {
    if (ts.isBindingElement(element)) bindAlias(element.name, init.elements[index], aliases);
  });
}

function bindVariable(
  node: ts.VariableDeclaration,
  aliases: Map<string, JsxFormRole>,
  localDeclarations: Set<string>,
): void {
  if (!node.initializer) return;
  if (ts.isIdentifier(node.name)) {
    const id = componentCallId(node.initializer);
    if (id && COMPONENT_ROLE[id]) {
      bindAlias(node.name, node.initializer, aliases);
      return;
    }
    localDeclarations.add(node.name.text);
  } else if (ts.isArrayBindingPattern(node.name)) {
    bindArrayAliases(node.name, node.initializer, aliases);
  }
}

function collectFormAliases(sf: ts.SourceFile): AliasInfo {
  const aliases = new Map<string, JsxFormRole>();
  const localDeclarations = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) bindVariable(node, aliases, localDeclarations);
    else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name)
      localDeclarations.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { aliases, localDeclarations };
}

function identifierRole(tag: ts.Identifier, info: AliasInfo): JsxFormRole | undefined {
  if (tag.text === "form") return "form";
  if (tag.text === "button") return "button";
  const bound = info.aliases.get(tag.text);
  if (bound) return bound;
  if (PROP_ACTIONS_NAMES.has(tag.text)) return info.localDeclarations.has(tag.text) ? undefined : "actions";
  return FORM_ROLE_BY_NAME[tag.text];
}

function accessRole(tag: ts.PropertyAccessExpression): JsxFormRole | undefined {
  const name = tag.name.text;
  if (name === "form") return "form";
  if (name === "button") return "button";
  return FORM_ROLE_BY_NAME[name];
}

function jsxTagRole(tag: ts.JsxTagNameExpression, info: AliasInfo): JsxFormRole | undefined {
  if (ts.isIdentifier(tag)) return identifierRole(tag, info);
  if (ts.isPropertyAccessExpression(tag)) return accessRole(tag);
  return undefined;
}

function nextScope(scope: FormScope, role: JsxFormRole | undefined): FormScope {
  if (role === "form") return { form: scope.form + 1, actions: 0 };
  if (role === "actions" && scope.form > 0) return { form: scope.form, actions: scope.actions + 1 };
  return scope;
}

function reportRawAction(ctx: ScanContext, node: ts.Node): void {
  S.add(
    ctx.out,
    "ui-arch/raw-form-action",
    ctx.file,
    S.lineOf(ctx.sf, node.getStart(ctx.sf)),
    "action inside <Form> must be wrapped in <FormActions>",
  );
}

function isUnwrappedButton(ctx: ScanContext, scope: FormScope, tag: ts.JsxTagNameExpression): boolean {
  return scope.form > 0 && scope.actions === 0 && jsxTagRole(tag, ctx.info) === "button";
}

function visitTree(node: ts.Node, scope: FormScope, ctx: ScanContext): void {
  if (ts.isJsxElement(node)) {
    const role = jsxTagRole(node.openingElement.tagName, ctx.info);
    if (isUnwrappedButton(ctx, scope, node.openingElement.tagName)) reportRawAction(ctx, node.openingElement);
    const next = nextScope(scope, role);
    for (const child of node.children) visitTree(child, next, ctx);
    return;
  }
  if (ts.isJsxSelfClosingElement(node)) {
    if (isUnwrappedButton(ctx, scope, node.tagName)) reportRawAction(ctx, node);
    return;
  }
  ts.forEachChild(node, (child) => {
    visitTree(child, scope, ctx);
  });
}

export function checkFormActionsTree(sf: ts.SourceFile, file: string, out: Violation[]): void {
  const ctx: ScanContext = { sf, file, out, info: collectFormAliases(sf) };
  visitTree(sf, { form: 0, actions: 0 }, ctx);
}

export function scanFormActionsFile(root: string, file: string, out: Violation[]): void {
  checkFormActionsTree(S.parseTs(root, file), file, out);
}
