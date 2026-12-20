import ts from "typescript";

export function unwrap(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

export function isFreezeCall(expr: ts.Expression): expr is ts.CallExpression {
  return ts.isCallExpression(expr) && expr.expression.getText() === "Object.freeze" && expr.arguments[0] !== undefined;
}

export function keyText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrap(name.expression);
    return ts.isStringLiteralLike(inner) ? inner.text : undefined;
  }
  return undefined;
}

export function collectBindings(sf: ts.SourceFile): Map<string, ts.Expression> {
  const map = new Map<string, ts.Expression>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) map.set(decl.name.text, unwrap(decl.initializer));
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !map.has(node.name.text)) {
      map.set(node.name.text, unwrap(node.initializer));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return map;
}

type Bindings = ReadonlyMap<string, ts.Expression>;

function foldJoin(call: ts.CallExpression, bindings: Bindings, seen: Set<ts.Node>): string | null {
  if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "join") return null;
  const target = unwrap(call.expression.expression);
  if (!ts.isArrayLiteralExpression(target)) return null;
  const sep = call.arguments[0] ? foldString(call.arguments[0], bindings, seen) : ",";
  if (sep === null) return null;
  const parts: string[] = [];
  for (const el of target.elements) {
    const part = foldString(el, bindings, seen);
    if (part === null) return null;
    parts.push(part);
  }
  return parts.join(sep);
}

function foldTemplate(tpl: ts.TemplateExpression, bindings: Bindings, seen: Set<ts.Node>): string | null {
  let acc = tpl.head.text;
  for (const span of tpl.templateSpans) {
    const part = foldString(span.expression, bindings, seen);
    if (part === null) return null;
    acc += part + span.literal.text;
  }
  return acc;
}

function foldProp(expr: ts.PropertyAccessExpression, bindings: Bindings, seen: Set<ts.Node>): string | null {
  const base = unwrap(expr.expression);
  const obj = ts.isIdentifier(base) ? bindings.get(base.text) : base;
  if (!obj || !ts.isObjectLiteralExpression(obj)) return null;
  const prop = obj.properties.find(
    (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && keyText(p.name) === expr.name.text,
  );
  return prop ? foldString(prop.initializer, bindings, seen) : null;
}

function foldBinary(expr: ts.BinaryExpression, bindings: Bindings, seen: Set<ts.Node>): string | null {
  if (expr.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
  const left = foldString(expr.left, bindings, seen);
  const right = foldString(expr.right, bindings, seen);
  return left !== null && right !== null ? left + right : null;
}

function foldCompound(cur: ts.Expression, bindings: Bindings, seen: Set<ts.Node>): string | null {
  if (ts.isBinaryExpression(cur)) return foldBinary(cur, bindings, seen);
  if (ts.isTemplateExpression(cur)) return foldTemplate(cur, bindings, seen);
  if (ts.isCallExpression(cur)) return foldJoin(cur, bindings, seen);
  return ts.isPropertyAccessExpression(cur) ? foldProp(cur, bindings, seen) : null;
}

export function foldString(node: ts.Node, bindings: Bindings, seen = new Set<ts.Node>()): string | null {
  if (seen.has(node) || !ts.isExpression(node)) return null;
  seen.add(node);
  const cur = unwrap(node);
  if (ts.isStringLiteralLike(cur)) return cur.text;
  if (ts.isIdentifier(cur)) {
    const bound = bindings.get(cur.text);
    return bound ? foldString(bound, bindings, seen) : null;
  }
  return foldCompound(cur, bindings, seen);
}

export function findRegexDomainTerm(pattern: string, terms: ReadonlySet<string>, nsRe: RegExp): string | null {
  if (nsRe.test(pattern)) return pattern;
  const cleaned = pattern.replace(/\\([._:-])/g, "$1").replace(/\\[bBAzZdDsSwWtrnfv0]/g, " ");
  for (const match of cleaned.matchAll(/[a-zA-Z0-9][a-zA-Z0-9._-]*/g)) {
    const token = match[0];
    if (terms.has(token) || terms.has(token.toLowerCase())) return token;
  }
  return null;
}
