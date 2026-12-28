import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { unwrapExpr } from "./ui-component-ids.ts";
import { extractAttrValues } from "./ui-jsx-classes.ts";
import { jsxAttribute } from "./ui-static-values.ts";

const SURFACE_TAGS = new Set(["section", "div", "article", "aside", "nav", "ul", "ol", "li", "a", "span", "p"]);
const LIST_OR_INLINE = new Set(["ul", "ol", "li", "a", "span"]);
const INLINE_TAGS = new Set(["a", "span"]);
const INTRINSIC_TAG_RE = /^[a-z]/;
const NATIVE_BUTTON_TAGS = new Set(["button", "input"]);
const VARIANT_RE = /^(?:[a-z0-9-]+|\[[^\]]+\]):/;
const SIDE_BORDER_RE = /^border-([trblxyse])(?:-|$)/;
const BORDER_RESET_RE = /^border-(?:(?:[trblxyse]-)?(?:0|none|transparent)$|collapse$|separate$|spacing-)/;
const BORDER_WIDTH_RE = /^border(?:-(?:\d+|\[\d+(?:px|rem|em)?\]|solid|dashed|dotted|double))?$/;
const BG_ALLOW_RE =
  /^bg-(?:transparent|none|inherit|current|clip-|fixed|local|scroll|cover|contain|auto|center|no-repeat)/;
const VISUAL_SHAPE_RE =
  /^(?:rounded(?!-none$)(?:-|$)|shadow(?!-none$)(?:-|$)|ring(?!(?:-(?:0|none|transparent)$))(?:-|$)|outline(?!(?:-(?:none|hidden|0)$|-offset-))(?:-|$)|divide-(?!none$))/;
const STR_CONV_METHODS = new Set(["toString", "toLocaleString", "padStart", "padEnd"]);

type ClassPart = { readonly raw: string; readonly variant: string; readonly norm: string };
type IndexDecls = ReadonlySet<ts.ParameterDeclaration>;

function splitVariant(token: string): ClassPart {
  const parts: string[] = [];
  let current = token;
  while (VARIANT_RE.test(current)) {
    const match = VARIANT_RE.exec(current);
    if (!match) break;
    parts.push(match[0]);
    current = current.slice(match[0].length);
  }
  return { raw: token, variant: parts.sort().join(""), norm: current.startsWith("!") ? current.slice(1) : current };
}

function isSimpleVisual(norm: string, tag: string): boolean {
  return (
    VISUAL_SHAPE_RE.test(norm) ||
    (norm.startsWith("bg-") && !BG_ALLOW_RE.test(norm)) ||
    (INLINE_TAGS.has(tag) && /^p[xy]?-(?!0$)/.test(norm)) ||
    (tag === "ol" && norm === "list-none")
  );
}

const sideBorderKey = (norm: string): string | undefined =>
  BORDER_RESET_RE.test(norm) ? undefined : SIDE_BORDER_RE.exec(norm)?.[1];

const isBoxBorder = (sides: ReadonlySet<string>): boolean =>
  (sides.has("x") && sides.has("y")) || ["t", "b", "l", "r"].filter((side) => sides.has(side)).length >= 3;

function hasVariantBoxBorder(parts: readonly ClassPart[]): boolean {
  const base = new Set<string>();
  const byVar = new Map<string, Set<string>>();
  for (const part of parts) {
    const side = sideBorderKey(part.norm);
    if (!side) continue;
    if (!part.variant) base.add(side);
    else (byVar.get(part.variant) ?? byVar.set(part.variant, new Set()).get(part.variant))?.add(side);
  }
  return isBoxBorder(base) || [...byVar.values()].some((group) => isBoxBorder(new Set([...base, ...group])));
}

function isBorderHit(norm: string, tag: string): boolean {
  if (!norm.startsWith("border") || BORDER_RESET_RE.test(norm)) return false;
  return LIST_OR_INLINE.has(tag) || (!SIDE_BORDER_RE.test(norm) && BORDER_WIDTH_RE.test(norm));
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
const mapIndexParam = (node: ts.Node): ts.ParameterDeclaration | undefined =>
  isMapCall(node) && isMapCb(node.arguments[0]) ? node.arguments[0].parameters[1] : undefined;

function enclosingMapIndexDecls(node: ts.Node): Set<ts.ParameterDeclaration> {
  const decls = new Set<ts.ParameterDeclaration>();
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    const param = mapIndexParam(current);
    if (param) decls.add(param);
  }
  return decls;
}

const isOne = (n: ts.Expression): boolean => ts.isNumericLiteral(n) && n.text === "1";
const isIndexParam = (n: ts.Expression, decls: IndexDecls, checker: ts.TypeChecker): boolean => {
  const decl = ts.isIdentifier(n) ? checker.getSymbolAtLocation(n)?.valueDeclaration : undefined;
  return !!decl && ts.isParameter(decl) && decls.has(decl);
};
const isOnePlusIndex = (node: ts.BinaryExpression, decls: IndexDecls, checker: ts.TypeChecker): boolean =>
  node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
  ((isIndexParam(node.left, decls, checker) && isOne(node.right)) ||
    (isOne(node.left) && isIndexParam(node.right, decls, checker)));

const isStrFn = (fn: ts.Expression): boolean => ts.isIdentifier(fn) && (fn.text === "String" || fn.text === "Number");
const isMapCb = (cb: ts.Expression | undefined): cb is ts.ArrowFunction | ts.FunctionExpression =>
  !!cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb));

function callRendersCounter(call: ts.CallExpression, decls: IndexDecls, checker: ts.TypeChecker): boolean {
  const fn = call.expression;
  if (isStrFn(fn)) return !!call.arguments[0] && exprRendersCounter(call.arguments[0], decls, checker);
  if (ts.isPropertyAccessExpression(fn) && STR_CONV_METHODS.has(fn.name.text))
    return exprRendersCounter(fn.expression, decls, checker);
  return isMapCall(call) && isMapCb(call.arguments[0]) && exprRendersCounter(call.arguments[0].body, decls, checker);
}

function binaryRendersCounter(node: ts.BinaryExpression, decls: IndexDecls, checker: ts.TypeChecker): boolean {
  const op = node.operatorToken.kind;
  const check = (e: ts.Expression) => exprRendersCounter(e, decls, checker);
  if (op === ts.SyntaxKind.PlusToken)
    return isOnePlusIndex(node, decls, checker) || check(node.left) || check(node.right);
  if (op === ts.SyntaxKind.AmpersandAmpersandToken) return check(node.right);
  return (
    (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) &&
    (check(node.left) || check(node.right))
  );
}

function containerRendersCounter(node: ts.Node, decls: IndexDecls, checker: ts.TypeChecker): boolean {
  const check = (n: ts.Node) => exprRendersCounter(n, decls, checker);
  if (ts.isConditionalExpression(node)) return check(node.whenTrue) || check(node.whenFalse);
  if (ts.isTemplateExpression(node)) return node.templateSpans.some((s) => check(s.expression));
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(check);
  return ts.isCallExpression(node) && callRendersCounter(node, decls, checker);
}

function exprRendersCounter(raw: ts.Node, decls: IndexDecls, checker: ts.TypeChecker): boolean {
  const node = ts.isExpression(raw) ? unwrapExpr(raw) : raw;
  if (ts.isNonNullExpression(node)) return exprRendersCounter(node.expression, decls, checker);
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return scanRenderedChildren(node.children, decls, checker);
  if (ts.isBinaryExpression(node)) return binaryRendersCounter(node, decls, checker);
  return containerRendersCounter(node, decls, checker);
}

const scanRenderedChildren = (children: readonly ts.JsxChild[], decls: IndexDecls, checker: ts.TypeChecker): boolean =>
  children.some((child) =>
    ts.isJsxElement(child) || ts.isJsxFragment(child)
      ? scanRenderedChildren(child.children, decls, checker)
      : ts.isJsxExpression(child) && !!child.expression && exprRendersCounter(child.expression, decls, checker),
  );

const isButtonRoleViolation = (tag: string, node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean =>
  INTRINSIC_TAG_RE.test(tag) &&
  !NATIVE_BUTTON_TAGS.has(tag) &&
  extractAttrValues(node, "role", checker).some((role) => /\bbutton\b/.test(role));

function hasManualListCounter(tag: string, node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean {
  if (tag !== "li" || !ts.isJsxElement(node.parent)) return false;
  const decls = enclosingMapIndexDecls(node.parent);
  return decls.size > 0 && scanRenderedChildren(node.parent.children, decls, checker);
}

const LIVE_REGION_HINT = "use ui.page-loading, ui.alert, ui.toast, or ui.collection-message";
const LIVE_REGION_ROLE_RE = /\b(?:status|alert)\b/;

export function checkLiveRegion(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  out: Violation[],
): void {
  const tag = node.tagName.getText();
  if (!INTRINSIC_TAG_RE.test(tag)) return;
  const line = lineOf(node.getSourceFile(), node.getStart());
  const role = extractAttrValues(node, "role", checker).find((value) => LIVE_REGION_ROLE_RE.test(value));
  if (role) {
    add(out, "ui-arch/no-handrolled-visual", file, line, `role="${role}" on <${tag}>; ${LIVE_REGION_HINT}`);
    return;
  }
  if (jsxAttribute(node, "aria-live") || extractAttrValues(node, "aria-live", checker).length > 0) {
    add(out, "ui-arch/no-handrolled-visual", file, line, `aria-live on <${tag}>; ${LIVE_REGION_HINT}`);
  }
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
  else if (hasManualListCounter(tag, node, checker))
    add(out, "ui-arch/no-handrolled-visual", file, line, "manual numbered <li> counter; use a UI Kit plugin");
}
