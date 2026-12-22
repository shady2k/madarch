import ts from "typescript";
import { resolveConstDecl, unwrapExpr } from "./ui-component-ids.ts";

const MAX_DEPTH = 6;
const MAX_TEMPLATE_RESULTS = 32;
const CLASS_HELPER_RE = /^(?:cn|clsx|classNames)$/;
type AttrResult = { readonly values: string[]; readonly definitive: boolean };
type ScanCtx = { readonly checker: ts.TypeChecker; readonly active: Set<ts.Node>; readonly depth: number };
const EMPTY_ATTR: AttrResult = { values: [], definitive: false };
const next = (c: ScanCtx): ScanCtx => ({ ...c, depth: c.depth + 1 });

function collectReturnExprs(node: ts.Node, out: ts.Expression[]): void {
  if (ts.isReturnStatement(node)) {
    if (node.expression) out.push(node.expression);
  } else if (!ts.isFunctionLike(node)) {
    ts.forEachChild(node, (child) => {
      collectReturnExprs(child, out);
    });
  }
}

const declFn = (d: ts.Declaration | undefined): ts.FunctionLikeDeclaration | undefined =>
  d && ts.isFunctionDeclaration(d)
    ? d
    : d && ts.isVariableDeclaration(d) && d.initializer && ts.isFunctionLike(d.initializer)
      ? d.initializer
      : undefined;

function callReturnExprs(node: ts.CallExpression, checker: ts.TypeChecker): ts.Expression[] {
  if (!ts.isIdentifier(node.expression)) return [];
  const fn = declFn(checker.getSymbolAtLocation(node.expression)?.valueDeclaration);
  if (!fn?.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const out: ts.Expression[] = [];
  collectReturnExprs(fn.body, out);
  return out;
}

const staticPropName = (n: ts.PropertyName): string | undefined =>
  ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : undefined;

function extractCallStrings(node: ts.CallExpression, c: ScanCtx): string[] {
  const rec = (child: ts.Node | undefined): string[] => extractExprStrings(child, next(c));
  if (ts.isIdentifier(node.expression) && CLASS_HELPER_RE.test(node.expression.text))
    return node.arguments.flatMap(rec);
  if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "join") {
    return rec(node.expression.expression);
  }
  return callReturnExprs(node, c.checker).flatMap(rec);
}

function appendTemplatePart(acc: string[], part: readonly string[], tail: string): string[] | null {
  const opts = part.length > 0 ? part : ["*"];
  if (acc.length * opts.length > MAX_TEMPLATE_RESULTS) return null;
  return acc.flatMap((prefix) => opts.map((mid) => `${prefix}${mid}${tail}`));
}

function extractTemplate(node: ts.TemplateExpression, c: ScanCtx): string[] {
  const rec = (child: ts.Node | undefined): string[] => extractExprStrings(child, next(c));
  const parts = node.templateSpans.map((s) => ({ mid: rec(s.expression), tail: s.literal.text }));
  let acc: string[] | null = [node.head.text];
  for (const part of parts) {
    acc = appendTemplatePart(acc, part.mid, part.tail);
    if (!acc) return [node.head.text, ...parts.flatMap((p) => [...p.mid, p.tail])];
  }
  return acc;
}

function extractComposed(node: ts.Node, c: ScanCtx): string[] {
  const rec = (child: ts.Node | undefined): string[] => extractExprStrings(child, next(c));
  if (ts.isTemplateExpression(node)) return extractTemplate(node, c);
  if (ts.isConditionalExpression(node)) return [...rec(node.whenTrue), ...rec(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return [...rec(node.left), ...rec(node.right)];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(rec);
  if (ts.isCallExpression(node)) return extractCallStrings(node, c);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap((p) => (p.name ? (staticPropName(p.name) ?? []) : []));
  }
  return [];
}

function extractExprNode(node: ts.Node, c: ScanCtx): string[] {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return [node.text];
  if (ts.isIdentifier(node)) return extractExprStrings(resolveConstDecl(node, c.checker)?.initializer, next(c));
  if (ts.isJsxExpression(node) || ts.isSpreadElement(node)) return extractExprStrings(node.expression, next(c));
  return extractComposed(node, c);
}

function extractExprStrings(raw: ts.Node | undefined, c: ScanCtx): string[] {
  if (!raw || c.depth > MAX_DEPTH) return [];
  const node = ts.isExpression(raw) ? unwrapExpr(raw) : raw;
  if (c.active.has(node)) return [];
  c.active.add(node);
  try {
    return extractExprNode(node, c);
  } finally {
    c.active.delete(node);
  }
}

const mergeAttr = (cur: AttrResult, nxt: AttrResult): AttrResult =>
  nxt.definitive ? nxt : { values: [...cur.values, ...nxt.values], definitive: cur.definitive || nxt.definitive };

function resolveLiteralAttr(node: ts.ObjectLiteralExpression, attr: string, c: ScanCtx): AttrResult {
  let acc = EMPTY_ATTR;
  for (const prop of node.properties) {
    if (ts.isSpreadAssignment(prop)) acc = mergeAttr(acc, resolveObjAttr(prop.expression, attr, next(c)));
    else if (ts.isPropertyAssignment(prop) && staticPropName(prop.name) === attr) {
      acc = { values: extractExprStrings(prop.initializer, next(c)), definitive: true };
    } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === attr) {
      acc = { values: extractExprStrings(prop.name, next(c)), definitive: true };
    }
  }
  return acc;
}

function resolveBranchAttr(node: ts.ConditionalExpression | ts.CallExpression, attr: string, c: ScanCtx): AttrResult {
  const rec = (expr: ts.Expression): AttrResult => resolveObjAttr(expr, attr, next(c));
  if (ts.isConditionalExpression(node)) {
    const a = rec(node.whenTrue);
    const b = rec(node.whenFalse);
    return { values: [...a.values, ...b.values], definitive: a.definitive && b.definitive };
  }
  const outs = callReturnExprs(node, c.checker).map(rec);
  return { values: outs.flatMap((o) => o.values), definitive: outs.length > 0 && outs.every((o) => o.definitive) };
}

function resolveObjNode(node: ts.Expression, attr: string, c: ScanCtx): AttrResult {
  if (ts.isObjectLiteralExpression(node)) return resolveLiteralAttr(node, attr, c);
  if (ts.isIdentifier(node)) {
    const init = resolveConstDecl(node, c.checker)?.initializer;
    return init ? resolveObjAttr(init, attr, next(c)) : EMPTY_ATTR;
  }
  return ts.isConditionalExpression(node) || ts.isCallExpression(node) ? resolveBranchAttr(node, attr, c) : EMPTY_ATTR;
}

function resolveObjAttr(raw: ts.Expression, attr: string, c: ScanCtx): AttrResult {
  if (c.depth > MAX_DEPTH) return EMPTY_ATTR;
  const node = unwrapExpr(raw);
  if (c.active.has(node)) return EMPTY_ATTR;
  c.active.add(node);
  try {
    return resolveObjNode(node, attr, c);
  } finally {
    c.active.delete(node);
  }
}

export function extractAttrValues(node: ts.JsxOpeningLikeElement, attrName: string, checker: ts.TypeChecker): string[] {
  const ctx: ScanCtx = { checker, active: new Set<ts.Node>(), depth: 0 };
  let values: string[] = [];
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === attrName) {
      values = extractExprStrings(prop.initializer, ctx);
    } else if (ts.isJsxSpreadAttribute(prop)) {
      const res = resolveObjAttr(prop.expression, attrName, ctx);
      values = res.definitive ? res.values : [...values, ...res.values];
    }
  }
  return values;
}
