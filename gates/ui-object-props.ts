import ts from "typescript";
import { resolveComponentIds, resolveConstDecl, unwrapExpr } from "./ui-component-ids.ts";
import {
  createForkAlloc,
  isImmutableConst,
  type BranchPath,
  type ForkAlloc,
  type SafeArgCheck,
} from "./ui-immutability.ts";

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
  readonly path: BranchPath;
}

export interface ResolveCtx {
  readonly active: Set<ts.Node>;
  readonly path: BranchPath;
  readonly nextFork: ForkAlloc;
  readonly isSafeArg?: SafeArgCheck | undefined;
}

const ABSENT: PropValue = { kind: "absent" };
const UNRESOLVED: PropValue = { kind: "unresolved" };
const EMPTY: ResolvedObject = {
  slot: ABSENT,
  componentId: ABSENT,
  hasUrl: false,
  literals: [],
  spreadSources: [],
  path: [],
};
const mergeProp = (b: PropValue, n: PropValue): PropValue => (n.kind === "absent" ? b : n);
const mergeObjects = (b: ResolvedObject, n: ResolvedObject): ResolvedObject => ({
  slot: mergeProp(b.slot, n.slot),
  componentId: mergeProp(b.componentId, n.componentId),
  hasUrl: b.hasUrl || n.hasUrl,
  literals: [...b.literals, ...n.literals],
  spreadSources: [...b.spreadSources, ...n.spreadSources],
  path: [...b.path, ...n.path],
});

function applyPropKey(states: readonly ResolvedObject[], key: string, value: PropValue): ResolvedObject[] {
  return key === "slot" || key === "componentId" || key === "url" ? applyNamed(states, key, value) : [...states];
}

function applyNamed(states: readonly ResolvedObject[], key: string, value: PropValue): ResolvedObject[] {
  return states.map((state) => ({
    ...state,
    ...(key === "slot"
      ? { slot: value }
      : key === "componentId"
        ? { componentId: value }
        : { hasUrl: value.kind !== "absent" }),
  }));
}

function staticPropKeys(name: ts.PropertyName, checker: ts.TypeChecker, active: Set<ts.Node>): string[] | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return [name.text];
  return ts.isComputedPropertyName(name) ? resolveComponentIds(name.expression, checker, active) : null;
}

const taintAll = (states: readonly ResolvedObject[]): ResolvedObject[] =>
  states.map((state) => ({ ...state, slot: UNRESOLVED, componentId: UNRESOLVED }));

function applyAssignment(
  states: readonly ResolvedObject[],
  prop: ts.PropertyAssignment,
  checker: ts.TypeChecker,
  ctx: ResolveCtx,
): ResolvedObject[] {
  const keys = staticPropKeys(prop.name, checker, ctx.active);
  if (!keys?.length) return taintAll(states);
  const val: PropValue = { kind: "exprs", exprs: [prop.initializer] };
  return keys.flatMap((k) => applyPropKey(states, k, val));
}

const applyShorthand = (states: readonly ResolvedObject[], prop: ts.ShorthandPropertyAssignment): ResolvedObject[] =>
  applyNamed(states, prop.name.text, { kind: "exprs", exprs: [prop.name] });

function applyAccessorOrMethod(
  states: readonly ResolvedObject[],
  prop: ts.ObjectLiteralElementLike,
  checker: ts.TypeChecker,
  ctx: ResolveCtx,
): ResolvedObject[] {
  if (!prop.name) return taintAll(states);
  const keys = staticPropKeys(prop.name, checker, ctx.active);
  return keys?.length ? keys.flatMap((key) => applyPropKey(states, key, UNRESOLVED)) : taintAll(states);
}

function applySpread(
  states: readonly ResolvedObject[],
  prop: ts.SpreadAssignment,
  checker: ts.TypeChecker,
  ctx: ResolveCtx,
) {
  const nested = resolveObjectsWith(prop.expression, checker, { ...ctx, path: [] });
  if (!nested) return taintAll(states);
  return states.flatMap((base) =>
    nested.map((part) => ({
      ...mergeObjects(base, part),
      spreadSources: [...base.spreadSources, ...part.literals, ...part.spreadSources],
    })),
  );
}

function applyProperty(
  states: readonly ResolvedObject[],
  prop: ts.ObjectLiteralElementLike,
  checker: ts.TypeChecker,
  ctx: ResolveCtx,
): ResolvedObject[] {
  if (ts.isPropertyAssignment(prop)) return applyAssignment(states, prop, checker, ctx);
  if (ts.isShorthandPropertyAssignment(prop)) return applyShorthand(states, prop);
  if (ts.isSpreadAssignment(prop)) return applySpread(states, prop, checker, ctx);
  return applyAccessorOrMethod(states, prop, checker, ctx);
}

function resolveLiteral(node: ts.ObjectLiteralExpression, checker: ts.TypeChecker, ctx: ResolveCtx): ResolvedObject[] {
  let states: ResolvedObject[] = [{ ...EMPTY, literals: [node], path: ctx.path }];
  for (const prop of node.properties) states = applyProperty(states, prop, checker, ctx);
  return states;
}

function resolveCond(
  node: ts.ConditionalExpression,
  checker: ts.TypeChecker,
  ctx: ResolveCtx,
): ResolvedObject[] | null {
  const fork = ctx.nextFork();
  const left = resolveObjectsWith(node.whenTrue, checker, { ...ctx, path: [...ctx.path, { fork, arm: 0 }] });
  const right = resolveObjectsWith(node.whenFalse, checker, { ...ctx, path: [...ctx.path, { fork, arm: 1 }] });
  return left && right ? [...left, ...right] : null;
}

function resolveNode(node: ts.Expression, checker: ts.TypeChecker, ctx: ResolveCtx): ResolvedObject[] | null {
  if (ts.isObjectLiteralExpression(node)) return resolveLiteral(node, checker, ctx);
  if (ts.isConditionalExpression(node)) return resolveCond(node, checker, ctx);
  if (!ts.isIdentifier(node)) return null;
  const decl = resolveConstDecl(node, checker);
  return decl?.initializer && isImmutableConst(decl, checker, ctx.isSafeArg)
    ? resolveObjectsWith(decl.initializer, checker, ctx)
    : null;
}

export function resolveObjectsWith(
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  ctx: ResolveCtx,
): ResolvedObject[] | null {
  if (!raw) return null;
  const node = unwrapExpr(raw);
  if (ctx.active.has(node)) return null;
  ctx.active.add(node);
  try {
    return resolveNode(node, checker, ctx);
  } finally {
    ctx.active.delete(node);
  }
}

export const resolveObjects = (
  raw: ts.Expression | undefined,
  checker: ts.TypeChecker,
  nextFork: ForkAlloc = createForkAlloc(),
  isSafeArg?: SafeArgCheck,
) => resolveObjectsWith(raw, checker, { active: new Set<ts.Node>(), path: [], nextFork, isSafeArg });
