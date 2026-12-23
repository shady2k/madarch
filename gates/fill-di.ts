import ts from "typescript";
import { propertyName, resolveSymbol } from "./fill-values.ts";

type Flow = { param: ts.ParameterDeclaration; path: readonly string[] } | { expr: ts.Expression };
type CheckKind = (value: ts.Expression, ancestors: ReadonlySet<ts.Node>) => boolean;

function unwrapExpr(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return unwrapExpr(node.expression);
  return node;
}
function freezeArg(node: ts.Expression): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || node.expression.getText() !== "Object.freeze") return undefined;
  return node.arguments[0];
}
function flowFromDecl(
  checker: ts.TypeChecker,
  decl: ts.Declaration | undefined,
  path: readonly string[],
): Flow | undefined {
  if (decl && ts.isParameter(decl)) return { param: decl, path };
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return flowOf(checker, decl.initializer, path);
  return undefined;
}
function flowFromInner(checker: ts.TypeChecker, inner: ts.Expression, path: readonly string[]): Flow | undefined {
  if (ts.isObjectLiteralExpression(inner)) return flowFromObject(checker, inner, path);
  if (ts.isPropertyAccessExpression(inner)) return flowOf(checker, inner.expression, [inner.name.text, ...path]);
  const frozen = freezeArg(inner);
  if (frozen) return flowOf(checker, frozen, path);
  if (!ts.isIdentifier(inner)) return undefined;
  return flowFromDecl(checker, resolveSymbol(checker, inner)?.valueDeclaration, path);
}
function flowOf(checker: ts.TypeChecker, node: ts.Expression, path: readonly string[]): Flow | undefined {
  const inner = unwrapExpr(node);
  if (path.length === 0) return { expr: inner };
  return flowFromInner(checker, inner, path);
}
function flowFromObject(
  checker: ts.TypeChecker,
  obj: ts.ObjectLiteralExpression,
  path: readonly string[],
): Flow | undefined {
  const [prop, ...rest] = path;
  for (const member of obj.properties) {
    if (ts.isSpreadAssignment(member)) {
      const flow = flowOf(checker, member.expression, path);
      if (flow) return flow;
    }
    const named = ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member);
    if (named && propertyName(checker, member.name) === prop)
      return flowOf(checker, ts.isPropertyAssignment(member) ? member.initializer : member.name, rest);
  }
  return undefined;
}
function callSiteOwner(
  checker: ts.TypeChecker,
  flow: { param: ts.ParameterDeclaration; path: readonly string[] },
  arg: ts.Expression | undefined,
  check: CheckKind,
  ancestors: ReadonlySet<ts.Node>,
): boolean {
  const resolved = arg ? flowOf(checker, arg, flow.path) : undefined;
  if (!resolved || "param" in resolved) return false;
  return check(resolved.expr, ancestors);
}
type Trace = { target: ts.Symbol; fn: ts.FunctionDeclaration; index: number };
function traceTarget(
  checker: ts.TypeChecker,
  program: ts.Program | undefined,
  flow: { param: ts.ParameterDeclaration; path: readonly string[] },
): Trace | undefined {
  const fn = flow.param.parent;
  if (!program || !ts.isFunctionDeclaration(fn) || !fn.name) return undefined;
  const target = resolveSymbol(checker, fn.name);
  const index = fn.parameters.indexOf(flow.param);
  if (!target || index < 0) return undefined;
  return { target, fn, index };
}
function callSitesOwner(
  checker: ts.TypeChecker,
  program: ts.Program,
  trace: Trace,
  flow: { param: ts.ParameterDeclaration; path: readonly string[] },
  ancestors: ReadonlySet<ts.Node>,
  check: CheckKind,
): boolean {
  let calls = 0;
  let ok = true;
  for (const sf of program.getSourceFiles()) {
    const visit = (node: ts.Node): void => {
      if (ok && ts.isCallExpression(node) && resolveSymbol(checker, node.expression) === trace.target) {
        calls++;
        const arg = node.arguments[trace.index];
        if (!callSiteOwner(checker, flow, arg, check, ancestors)) ok = false;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(sf, visit);
  }
  return calls > 0 && ok;
}
export function memberOwner(
  checker: ts.TypeChecker,
  value: ts.PropertyAccessExpression,
  program: ts.Program | undefined,
  ancestors: ReadonlySet<ts.Node>,
  check: CheckKind,
): boolean | undefined {
  const flow = flowOf(checker, value.expression, [value.name.text]);
  if (!flow) return undefined;
  if (!("param" in flow)) return check(flow.expr, ancestors);
  const trace = traceTarget(checker, program, flow);
  return !!trace && !!program && callSitesOwner(checker, program, trace, flow, ancestors, check);
}
