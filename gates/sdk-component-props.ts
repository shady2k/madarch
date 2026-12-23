import path from "node:path";
import ts from "typescript";

export interface TypeInfo {
  readonly members: ReadonlySet<string>;
  readonly open: boolean;
}

export interface ContractSymbol {
  readonly pkg: string;
  readonly name: string;
  readonly key: string;
  readonly type: ts.Type;
  readonly members: ReadonlySet<string>;
  readonly open: boolean;
}

export interface ComponentContract {
  readonly contracts: readonly ContractSymbol[];
  readonly unresolved?: boolean;
}

interface PropsCtx {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly root: string;
  readonly resolve: (sym: ts.Symbol | undefined) => ContractSymbol | undefined;
  readonly typeInfo: (type: ts.Type) => TypeInfo;
}

const WRAPPER_TYPES = new Set(["Omit", "Pick", "Partial", "Required", "Readonly"]);
const REACT_FC_WRAPPERS = new Set(["FC", "FunctionComponent", "ComponentType"]);

const unwrapAlias = (sym: ts.Symbol, checker: ts.TypeChecker): ts.Symbol =>
  sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;

function unwrapTypeNode(node: ts.TypeNode): ts.TypeNode {
  return ts.isParenthesizedTypeNode(node) ? unwrapTypeNode(node.type) : node;
}

function unwrapValueNode(node: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return unwrapValueNode(node.expression);
  }
  return node;
}

function isContractUiWrapper(node: ts.TypeNode, ctx: PropsCtx): boolean {
  if (!ts.isTypeReferenceNode(node)) return false;
  const first = node.typeArguments?.[0];
  if (ts.isIdentifier(node.typeName) && WRAPPER_TYPES.has(node.typeName.text) && first) {
    return isContractUiWrapper(unwrapTypeNode(first), ctx);
  }
  return ctx.resolve(ctx.checker.getSymbolAtLocation(node.typeName))?.pkg === "@madarch/contract-ui";
}

function resolveBranchNode(raw: ts.TypeNode, ctx: PropsCtx): ContractSymbol | undefined {
  const node = unwrapTypeNode(raw);
  if (ts.isTypeReferenceNode(node)) {
    const direct = ctx.resolve(ctx.checker.getSymbolAtLocation(node.typeName));
    if (direct?.pkg === "@madarch/contract-ui") return direct;
  }
  const type = ctx.checker.getTypeFromTypeNode(node);
  const pkg = isContractUiWrapper(node, ctx) ? "@madarch/contract-ui" : "local";
  const name = node.getText();
  return { pkg, name, key: `${pkg}::${name}`, type, ...ctx.typeInfo(type) };
}

function extractPropsFromTypeArg(arg: ts.TypeNode | undefined, ctx: PropsCtx): ComponentContract {
  if (!arg) {
    const anyType = ctx.checker.getAnyType();
    return {
      contracts: [
        { pkg: "@madarch/contract-ui", name: "Record", key: "open", type: anyType, members: new Set(), open: true },
      ],
    };
  }
  const node = unwrapTypeNode(arg);
  const nodes = ts.isUnionTypeNode(node) ? node.types : [node];
  const contracts = nodes.flatMap((n) => resolveBranchNode(n, ctx) ?? []);
  return contracts.length > 0 ? { contracts } : { contracts: [], unresolved: true };
}

const UI_PROP_WRAPPERS = new Set([
  "@madarch/contract-ui::UiReactComponentProps",
  "@madarch/contract-ui::UiReactComponent",
]);

function fcWrapperArg(node: ts.TypeReferenceNode): ts.TypeNode | undefined {
  return ts.isIdentifier(node.typeName) && REACT_FC_WRAPPERS.has(node.typeName.text)
    ? node.typeArguments?.[0]
    : undefined;
}

function extractFromParamType(paramType: ts.TypeNode | undefined, ctx: PropsCtx): ComponentContract | undefined {
  const node = paramType ? unwrapTypeNode(paramType) : undefined;
  if (!node || !ts.isTypeReferenceNode(node)) return undefined;
  const wrapper = ctx.resolve(ctx.checker.getSymbolAtLocation(node.typeName));
  if (wrapper && UI_PROP_WRAPPERS.has(wrapper.key)) return extractPropsFromTypeArg(node.typeArguments?.[0], ctx);
  const inner = fcWrapperArg(node);
  return inner ? extractFromParamType(inner, ctx) : undefined;
}

function extractFromSignatureType(node: ts.Node, ctx: PropsCtx): ComponentContract | undefined {
  const sig = ctx.checker.getSignaturesOfType(ctx.checker.getTypeAtLocation(node), ts.SignatureKind.Call)[0];
  const param = sig?.parameters[0];
  if (!param) return undefined;
  const paramType = ctx.checker.getTypeOfSymbolAtLocation(param, node);
  const propsProp = ctx.checker.getPropertyOfType(paramType, "props");
  if (!propsProp) return undefined;
  const propType = ctx.checker.getNonNullableType(ctx.checker.getTypeOfSymbolAtLocation(propsProp, node));
  const label = ctx.checker.typeToString(propType);
  return {
    contracts: [{ pkg: "local", name: label, key: `local::${label}`, type: propType, ...ctx.typeInfo(propType) }],
  };
}

function extractFromDecl(node: ts.Node, ctx: PropsCtx, seen: Set<ts.Node>): ComponentContract | undefined {
  if (ts.isFunctionLike(node)) {
    return extractFromParamType(node.parameters[0]?.type, ctx) ?? extractFromSignatureType(node, ctx);
  }
  if (ts.isVariableDeclaration(node)) {
    return extractFromParamType(node.type, ctx) ?? extractFromExpr(node.initializer, ctx, seen);
  }
  return undefined;
}

function extractFromNode(
  node: ts.Node | undefined,
  ctx: PropsCtx,
  seen = new Set<ts.Node>(),
): ComponentContract | undefined {
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  return ts.isExportAssignment(node) ? extractFromExpr(node.expression, ctx, seen) : extractFromDecl(node, ctx, seen);
}

function extractFromExpr(
  raw: ts.Expression | undefined,
  ctx: PropsCtx,
  seen: Set<ts.Node>,
): ComponentContract | undefined {
  if (!raw) return undefined;
  const expr = unwrapValueNode(raw);
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return extractFromNode(expr, ctx, seen);
  if (ts.isIdentifier(expr)) {
    const sym = ctx.checker.getSymbolAtLocation(expr);
    const decl = sym ? unwrapAlias(sym, ctx.checker).valueDeclaration : undefined;
    return extractFromNode(decl, ctx, seen);
  }
  return undefined;
}

function defaultDecl(def: ts.Symbol, checker: ts.TypeChecker): ts.Declaration | undefined {
  const target = unwrapAlias(def, checker);
  return target.valueDeclaration ?? target.declarations?.[0] ?? def.declarations?.[0];
}

export function defaultExportProps(entryRel: string, ctx: PropsCtx): ComponentContract {
  const sf = ctx.program.getSourceFile(path.resolve(ctx.root, entryRel));
  const modSym = sf ? ctx.checker.getSymbolAtLocation(sf) : undefined;
  const def = modSym ? ctx.checker.getExportsOfModule(modSym).find((s) => s.name === "default") : undefined;
  if (!def) return { contracts: [], unresolved: true };
  return extractFromNode(defaultDecl(def, ctx.checker), ctx) ?? { contracts: [], unresolved: true };
}
