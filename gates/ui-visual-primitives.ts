import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { extractAttrValues } from "./ui-jsx-classes.ts";

const SURFACE_TAGS = new Set(["section", "div", "article", "aside", "nav", "ul", "ol", "li", "a", "span", "p"]);
const LIST_OR_INLINE = new Set(["ul", "ol", "li", "a", "span"]);
const INLINE_TAGS = new Set(["a", "span"]);
const INTRINSIC_TAG_RE = /^[a-z]/;
const NATIVE_BUTTON_TAGS = new Set(["button", "input"]);
const VARIANT_RE = /^(?:[a-z0-9-]+|\[[^\]]+\]):/;
const SIDE_BORDER_RE = /^border-([trblxyse])(?:-|$)/;
const BORDER_RESET_RE = /^border-(?:0|none|transparent|collapse|separate|spacing-)/;
const BORDER_WIDTH_RE = /^border(?:-(?:\d+|\[\d+(?:px|rem|em)?\]|solid|dashed|dotted|double))?$/;
const BG_ALLOW_RE =
  /^bg-(?:transparent|none|inherit|current|clip-|fixed|local|scroll|cover|contain|auto|center|no-repeat)/;
const VISUAL_SHAPE_RE =
  /^(?:rounded(?!-none$)(?:-|$)|shadow(?!-none$)(?:-|$)|ring(?!(?:-(?:0|none|transparent)$))(?:-|$)|outline(?!(?:-(?:none|hidden|0)$|-offset-))(?:-|$)|divide-(?!none$))/;

type ClassPart = { readonly raw: string; readonly variant: string; readonly norm: string };

function splitVariant(token: string): ClassPart {
  const parts: string[] = [];
  let current = token;
  while (VARIANT_RE.test(current)) {
    const match = VARIANT_RE.exec(current);
    if (!match) break;
    parts.push(match[0]);
    current = current.slice(match[0].length);
  }
  const norm = current.startsWith("!") ? current.slice(1) : current;
  return { raw: token, variant: parts.sort().join(""), norm };
}

function isSimpleVisual(norm: string, tag: string): boolean {
  if (VISUAL_SHAPE_RE.test(norm)) return true;
  if (norm.startsWith("bg-") && !BG_ALLOW_RE.test(norm)) return true;
  if (INLINE_TAGS.has(tag) && /^p[xy]?-(?!0$)/.test(norm)) return true;
  return tag === "ol" && norm === "list-none";
}

function sideBorderKey(norm: string): string | undefined {
  return BORDER_RESET_RE.test(norm) ? undefined : SIDE_BORDER_RE.exec(norm)?.[1];
}

function isBoxBorder(sides: ReadonlySet<string>): boolean {
  if (sides.has("x") && sides.has("y")) return true;
  return ["t", "b", "l", "r"].filter((side) => sides.has(side)).length >= 3;
}

function hasVariantBoxBorder(parts: readonly ClassPart[]): boolean {
  const base = new Set<string>();
  const byVariant = new Map<string, Set<string>>();
  for (const part of parts) {
    const side = sideBorderKey(part.norm);
    if (!side) continue;
    if (!part.variant) base.add(side);
    else {
      const group = byVariant.get(part.variant) ?? new Set<string>();
      group.add(side);
      byVariant.set(part.variant, group);
    }
  }
  if (isBoxBorder(base)) return true;
  return [...byVariant.values()].some((group) => isBoxBorder(new Set([...base, ...group])));
}

function isBorderHit(norm: string, tag: string): boolean {
  if (!norm.startsWith("border") || BORDER_RESET_RE.test(norm)) return false;
  if (LIST_OR_INLINE.has(tag)) return true;
  return !SIDE_BORDER_RE.test(norm) && BORDER_WIDTH_RE.test(norm);
}

function visualReason(classes: readonly string[], tag: string): string | undefined {
  const parts = classes.map(splitVariant).filter(({ norm }) => norm.length > 0);
  const hits = parts.filter(({ norm }) => isSimpleVisual(norm, tag) || isBorderHit(norm, tag)).map(({ raw }) => raw);
  if (hits.length > 0) return `visual class(es) ${[...new Set(hits)].slice(0, 4).join(" ")} on <${tag}>`;
  return hasVariantBoxBorder(parts) ? `box border sides on <${tag}>` : undefined;
}

const classTokens = (node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): string[] =>
  extractAttrValues(node, "className", checker)
    .flatMap((v) => v.split(/\s+/))
    .filter(Boolean);

const isMapCall = (n: ts.Node): n is ts.CallExpression =>
  ts.isCallExpression(n) &&
  ts.isPropertyAccessExpression(n.expression) &&
  /^(?:map|flatMap)$/.test(n.expression.name.text);

function mapIndexParam(node: ts.Node): ts.ParameterDeclaration | undefined {
  if (!isMapCall(node)) return undefined;
  const fn = node.arguments[0];
  if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) return undefined;
  return fn.parameters[1];
}

function enclosingMapIndexDecls(node: ts.Node): Set<ts.ParameterDeclaration> {
  const decls = new Set<ts.ParameterDeclaration>();
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    const param = mapIndexParam(current);
    if (param) decls.add(param);
  }
  return decls;
}

function isOnePlusIndex(
  node: ts.BinaryExpression,
  decls: ReadonlySet<ts.ParameterDeclaration>,
  checker: ts.TypeChecker,
): boolean {
  if (node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return false;
  const isOne = (n: ts.Expression): boolean => ts.isNumericLiteral(n) && n.text === "1";
  const isParam = (n: ts.Expression): boolean => {
    if (!ts.isIdentifier(n)) return false;
    const decl = checker.getSymbolAtLocation(n)?.valueDeclaration;
    return !!decl && ts.isParameter(decl) && decls.has(decl);
  };
  return (isParam(node.left) && isOne(node.right)) || (isOne(node.left) && isParam(node.right));
}

function isRenderedMapCallback(node: ts.Node): boolean {
  return ts.isFunctionLike(node) && isMapCall(node.parent) && node.parent.arguments[0] === node;
}

function scanRenderedChildren(
  children: readonly ts.JsxChild[],
  decls: ReadonlySet<ts.ParameterDeclaration>,
  checker: ts.TypeChecker,
): boolean {
  const visitExpr = (node: ts.Node): boolean => {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return scanRenderedChildren(node.children, decls, checker);
    if (ts.isJsxSelfClosingElement(node)) return false;
    if (ts.isFunctionLike(node) && !isRenderedMapCallback(node)) return false;
    if (ts.isBinaryExpression(node) && isOnePlusIndex(node, decls, checker)) return true;
    return ts.forEachChild(node, (child) => (visitExpr(child) ? true : undefined)) === true;
  };
  return children.some((child) => {
    if (ts.isJsxElement(child) || ts.isJsxFragment(child)) return scanRenderedChildren(child.children, decls, checker);
    return ts.isJsxExpression(child) && !!child.expression && visitExpr(child.expression);
  });
}

function hasButtonRole(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean {
  return extractAttrValues(node, "role", checker).some((role) => /\bbutton\b/.test(role));
}

function isButtonRoleViolation(tag: string, node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean {
  return INTRINSIC_TAG_RE.test(tag) && !NATIVE_BUTTON_TAGS.has(tag) && hasButtonRole(node, checker);
}

function hasManualListCounter(tag: string, node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean {
  if (tag !== "li" || !ts.isJsxElement(node.parent)) return false;
  const decls = enclosingMapIndexDecls(node.parent);
  return decls.size > 0 && scanRenderedChildren(node.parent.children, decls, checker);
}

export function checkVisualPrimitives(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  out: Violation[],
): void {
  const tag = node.tagName.getText();
  const line = lineOf(node.getSourceFile(), node.getStart());
  if (isButtonRoleViolation(tag, node, checker)) {
    add(out, "ui-arch/no-handrolled-visual", file, line, `role="button" on <${tag}>; use ui.button`);
    return;
  }
  if (!SURFACE_TAGS.has(tag)) return;
  const reason = visualReason(classTokens(node, checker), tag);
  if (reason) add(out, "ui-arch/no-handrolled-visual", file, line, `${reason}; compose UI Kit plugins instead`);
  else if (hasManualListCounter(tag, node, checker)) {
    add(out, "ui-arch/no-handrolled-visual", file, line, "manual numbered <li> counter; use a UI Kit plugin");
  }
}
