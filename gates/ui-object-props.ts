import ts from "typescript";
import { resolveComponentIds, resolveConstDecl, unwrapExpr } from "./ui-component-ids.ts";

export type PropValue =
  | { readonly kind: "absent" }
  | { readonly kind: "unresolved" }
  | { readonly kind: "exprs"; readonly exprs: readonly ts.Expression[] };

export interface ResolvedObject {
  readonly slot: PropValue;
  readonly componentId: PropValue;
  readonly hasUrl: boolean;
  readonly literals: readonly ts.ObjectLiteralExpression[];
  readonly spreadSources: readonly ts.ObjectLiteralExpression[];
}

const ABSENT: PropValue = { kind: "absent" };
const UNRESOLVED: PropValue = { kind: "unresolved" };
const EMPTY: ResolvedObject = { slot: ABSENT, componentId: ABSENT, hasUrl: false, literals: [], spreadSources: [] };

function mergeProp(base: PropValue, next: PropValue): PropValue {
  return next.kind === "absent" ? base : next;
}

function mergeObjects(base: ResolvedObject, next: ResolvedObject): ResolvedObject {
  return {
    slot: mergeProp(base.slot, next.slot),
    componentId: mergeProp(base.componentId, next.componentId),
    hasUrl: base.hasUrl || next.hasUrl,
    literals: [...base.literals, ...next.literals],
    spreadSources: [...base.spreadSources, ...next.spreadSources],
  };
}

function applyNamed(states: readonly ResolvedObject[], key: string, value: PropValue): ResolvedObject[] {
  if (key !== "slot" && key !== "componentId" && key !== "url") return [...states];
  return states.map((state) => ({
    ...state,
    ...(key === "slot" ? { slot: value } : {}),
    ...(key === "componentId" ? { componentId: value } : {}),
    ...(key === "url" ? { hasUrl: value.kind !== "absent" } : {}),
  }));
}

function staticPropKeys(name: ts.PropertyName, checker: ts.TypeChecker, active: Set<ts.Node>): string[] | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return [name.text];
  }
  return ts.isComputedPropertyName(name) ? resolveComponentIds(name.expression, checker, active) : null;
}

function taintAll(states: readonly ResolvedObject[]): ResolvedObject[] {
  return states.map((state) => ({ ...state, slot: UNRESOLVED, componentId: UNRESOLVED }));
}

function applyAssignment(
  states: readonly ResolvedObject[],
  prop: ts.PropertyAssignment,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): ResolvedObject[] {
  const keys = staticPropKeys(prop.name, checker, active);
  if (!keys?.length) return taintAll(states);
  const val: PropValue = { kind: "exprs", exprs: [prop.initializer] };
  return keys.length === 1 && keys[0]
    ? applyNamed(states, keys[0], val)
    : keys.flatMap((key) => applyNamed(states, key, val));
}

function applyShorthand(states: readonly ResolvedObject[], prop: ts.ShorthandPropertyAssignment): ResolvedObject[] {
  return applyNamed(states, prop.name.text, { kind: "exprs", exprs: [prop.name] });
}

function applyAccessorOrMethod(
  states: readonly ResolvedObject[],
  prop: ts.ObjectLiteralElementLike,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): ResolvedObject[] {
  if (!prop.name) return taintAll(states);
  const keys = staticPropKeys(prop.name, checker, active);
  if (!keys?.length) return taintAll(states);
  return keys.flatMap((key) => applyNamed(states, key, UNRESOLVED));
}

function applySpread(
  states: readonly ResolvedObject[],
  prop: ts.SpreadAssignment,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): ResolvedObject[] {
  const nested = resolveObjects(prop.expression, checker, active);
  if (!nested) return taintAll(states);
  const out: ResolvedObject[] = [];
  for (const base of states) {
    for (const part of nested) {
      out.push({
        ...mergeObjects(base, part),
        spreadSources: [...base.spreadSources, ...part.literals, ...part.spreadSources],
      });
    }
  }
  return out;
}

function applyProperty(
  states: readonly ResolvedObject[],
  prop: ts.ObjectLiteralElementLike,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): ResolvedObject[] {
  if (ts.isPropertyAssignment(prop)) return applyAssignment(states, prop, checker, active);
  if (ts.isShorthandPropertyAssignment(prop)) return applyShorthand(states, prop);
  if (ts.isSpreadAssignment(prop)) return applySpread(states, prop, checker, active);
  return applyAccessorOrMethod(states, prop, checker, active);
}

function resolveLiteral(
  node: ts.ObjectLiteralExpression,
  checker: ts.TypeChecker,
  active: Set<ts.Node>,
): ResolvedObject[] {
  let states: ResolvedObject[] = [{ ...EMPTY, literals: [node] }];
  for (const prop of node.properties) states = applyProperty(states, prop, checker, active);
  return states;
}

function resolveNode(node: ts.Expression, checker: ts.TypeChecker, active: Set<ts.Node>): ResolvedObject[] | null {
  if (ts.isObjectLiteralExpression(node)) return resolveLiteral(node, checker, active);
  if (ts.isIdentifier(node)) {
    const decl = resolveConstDecl(node, checker);
    return decl?.initializer ? resolveObjects(decl.initializer, checker, active) : null;
  }
  if (ts.isConditionalExpression(node)) {
    const left = resolveObjects(node.whenTrue, checker, active);
    const right = resolveObjects(node.whenFalse, checker, active);
    return left && right ? [...left, ...right] : null;
  }
  return null;
}

export function resolveObjects(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  active = new Set<ts.Node>(),
): ResolvedObject[] | null {
  if (!raw) return null;
  const node = unwrapExpr(raw);
  if (active.has(node)) return null;
  active.add(node);
  try {
    return resolveNode(node, checker, active);
  } finally {
    active.delete(node);
  }
}

export function resolvePropStrings(prop: PropValue, checker: ts.TypeChecker): string[] | null {
  if (prop.kind === "absent") return [];
  if (prop.kind === "unresolved") return null;
  const out: string[] = [];
  for (const expr of prop.exprs) {
    const resolved = resolveComponentIds(expr, checker);
    if (!resolved?.length) return null;
    out.push(...resolved);
  }
  return out;
}
