import ts from "typescript";
import { add, lineOf, type Violation } from "./scan.ts";
import { jsxAttribute, staticStrings } from "./ui-static-values.ts";

const SURFACE_TAGS = new Set(["section", "div", "article", "aside", "nav", "ul", "ol", "li", "a", "span", "p"]);
const LIST_OR_INLINE = new Set(["ul", "ol", "li", "a", "span"]);
const INLINE_TAGS = new Set(["a", "span"]);
const VARIANT_RE = /^(?:[a-z0-9-]+|\[[^\]]+\]):/;
const SIDE_BORDER_RE = /^border-([trblxyse])(?:-|$)/;
const BORDER_RESET_RE = /^border-(?:0|none|transparent|collapse|separate|spacing-)/;
const BORDER_WIDTH_RE = /^border(?:-(?:\d+|\[\d+(?:px|rem|em)?\]|solid|dashed|dotted|double))?$/;
const BG_ALLOW_RE =
  /^bg-(?:transparent|none|inherit|current|clip-|fixed|local|scroll|cover|contain|auto|center|no-repeat)/;
const VISUAL_SHAPE_RE =
  /^(?:rounded(?!-none$)(?:-|$)|shadow(?!-none$)(?:-|$)|ring(?!(?:-(?:0|none|transparent)$))(?:-|$)|outline(?!(?:-(?:none|hidden|0)$|-offset-))(?:-|$)|divide-(?!none$))/;

function stripVariants(token: string): string {
  let current = token;
  while (VARIANT_RE.test(current)) current = current.replace(VARIANT_RE, "");
  return current.startsWith("!") ? current.slice(1) : current;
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

function isBorderHit(norm: string, tag: string): boolean {
  if (!norm.startsWith("border") || BORDER_RESET_RE.test(norm)) return false;
  if (LIST_OR_INLINE.has(tag)) return true;
  return !SIDE_BORDER_RE.test(norm) && BORDER_WIDTH_RE.test(norm);
}

function visualReason(classes: readonly string[], tag: string): string | undefined {
  const norms = classes.map((raw) => ({ raw, norm: stripVariants(raw) })).filter(({ norm }) => norm.length > 0);
  const hits = norms.filter(({ norm }) => isSimpleVisual(norm, tag) || isBorderHit(norm, tag)).map(({ raw }) => raw);
  if (hits.length > 0) return `visual class(es) ${[...new Set(hits)].slice(0, 4).join(" ")} on <${tag}>`;
  const sides = new Set(
    norms.map(({ norm }) => sideBorderKey(norm)).filter((side): side is string => side !== undefined),
  );
  return isBoxBorder(sides) ? `box border sides on <${tag}>` : undefined;
}

function arrowReturn(fn: ts.ArrowFunction): ts.Expression | undefined {
  return ts.isBlock(fn.body) ? firstReturn(fn.body) : fn.body;
}

function firstReturn(body: ts.Block): ts.Expression | undefined {
  return body.statements.find((item): item is ts.ReturnStatement => ts.isReturnStatement(item))?.expression;
}

function declReturnExpr(decl: ts.Declaration): ts.Expression | undefined {
  if (ts.isFunctionDeclaration(decl)) return decl.body ? firstReturn(decl.body) : undefined;
  const init = ts.isVariableDeclaration(decl) ? decl.initializer : undefined;
  return init && ts.isArrowFunction(init) ? arrowReturn(init) : undefined;
}

function callReturnExpr(node: ts.CallExpression, checker: ts.TypeChecker): ts.Expression | undefined {
  if (!ts.isIdentifier(node.expression)) return undefined;
  const decl = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
  return decl ? declReturnExpr(decl) : undefined;
}

function classTokens(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): string[] {
  const init = jsxAttribute(node, "className")?.initializer;
  const expr = init && ts.isJsxExpression(init) ? init.expression : init;
  const direct = staticStrings(init, checker);
  const extra = expr && ts.isCallExpression(expr) ? staticStrings(callReturnExpr(expr, checker), checker) : [];
  return [...direct, ...extra].flatMap((value) => value.split(/\s+/)).filter(Boolean);
}

function isMapCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "map"
  );
}

function mapIndexParam(node: ts.Node): string | undefined {
  if (!isMapCall(node)) return undefined;
  const fn = node.arguments[0];
  if (!fn || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) return undefined;
  const second = fn.parameters[1]?.name;
  return second && ts.isIdentifier(second) ? second.text : undefined;
}

function enclosingMapIndexParams(node: ts.Node): Set<string> {
  const params = new Set<string>();
  let current: ts.Node = node;
  while (!ts.isSourceFile(current)) {
    current = current.parent;
    const param = mapIndexParam(current);
    if (param) params.add(param);
  }
  return params;
}

function isOnePlusIndex(node: ts.BinaryExpression, params: ReadonlySet<string>): boolean {
  if (node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return false;
  const isOne = (n: ts.Expression): boolean => ts.isNumericLiteral(n) && n.text === "1";
  const isParam = (n: ts.Expression): boolean => ts.isIdentifier(n) && params.has(n.text);
  return (isParam(node.left) && isOne(node.right)) || (isOne(node.left) && isParam(node.right));
}

function hasManualIndex(listItem: ts.JsxElement, params: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isBinaryExpression(node) && isOnePlusIndex(node, params)) found = true;
    ts.forEachChild(node, visit);
  };
  visit(listItem);
  return found;
}

function hasButtonRole(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): boolean {
  return staticStrings(jsxAttribute(node, "role")?.initializer, checker).some((role) => /\bbutton\b/.test(role));
}

export function checkVisualPrimitives(
  node: ts.JsxOpeningLikeElement,
  file: string,
  checker: ts.TypeChecker,
  out: Violation[],
): void {
  const tag = node.tagName.getText();
  if (!SURFACE_TAGS.has(tag)) return;
  const line = lineOf(node.getSourceFile(), node.getStart());
  if (hasButtonRole(node, checker)) {
    add(out, "ui-arch/no-handrolled-visual", file, line, `role="button" on <${tag}>; use ui.button`);
    return;
  }
  const reason = visualReason(classTokens(node, checker), tag);
  if (reason) {
    add(out, "ui-arch/no-handrolled-visual", file, line, `${reason}; compose UI Kit plugins instead`);
    return;
  }
  if (tag !== "li" || !ts.isJsxElement(node.parent)) return;
  const params = enclosingMapIndexParams(node.parent);
  if (params.size > 0 && hasManualIndex(node.parent, params)) {
    add(out, "ui-arch/no-handrolled-visual", file, line, "manual numbered <li> counter; use a UI Kit plugin");
  }
}
