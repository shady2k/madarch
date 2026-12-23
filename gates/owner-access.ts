import ts from "typescript";
import { initializers, resolveSymbol } from "./fill-values.ts";
import { npmNameOf, packageDirOf, resolveTargetDir } from "./policy.ts";
import { add, lineOf, resolveSpec, type Violation } from "./scan.ts";
import { isSqlFile, isStorageOwner, isStorageRef, rawContract, rawContractDir } from "./storage-policy.ts";
import { TokenNames } from "./token-name.ts";

type Options = {
  root: string;
  compiler: ts.CompilerOptions;
  names: TokenNames;
  checker: ts.TypeChecker;
  resolution: ts.ModuleResolutionCache;
  out: Violation[];
};
const api = new Set(["query", "migrate"]);
const moduleLoad = (node: ts.Expression): boolean =>
  node.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node) && node.text === "require");

function importTarget(node: ts.Node): ts.Expression | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isExternalModuleReference(node)) return node.expression;
  return ts.isCallExpression(node) && moduleLoad(node.expression) ? node.arguments[0] : undefined;
}

const ownsRaw = (dir: string | null, file: string): boolean => dir === rawContractDir || isStorageOwner(dir, file);
const rawImport = (file: string, spec: string, resolved: string | null): boolean =>
  npmNameOf(spec) === rawContract ||
  resolveTargetDir(file, spec, resolved) === rawContractDir ||
  (resolved !== null && packageDirOf(resolved) === rawContractDir);

const nonStaticImport = (node: ts.Node): boolean =>
  ts.isCallExpression(node) || ts.isExternalModuleReference(node) || ts.isImportTypeNode(node);

function staticImport(ctx: Options, node: ts.Node, file: string, dir: string | null): string | undefined {
  const target = importTarget(node);
  if (!target) return undefined;
  const spec = ctx.names.string(target);
  if (spec === undefined) return undefined; // G1 rejects dynamic imports and require regardless of the argument.
  const resolved = resolveSpec(ctx.root, file, spec, ctx.compiler, ctx.resolution);
  if (!ownsRaw(dir, file) && rawImport(file, spec, resolved)) return "G3/raw-storage-import";
  return nonStaticImport(node) && isStorageRef(spec, resolved) ? "G3/no-storage-dep" : undefined;
}

const property = (node: ts.Expression, names: TokenNames): string | undefined => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) ? names.string(node.argumentExpression) : undefined;
};

function outboxBinding(node: ts.Expression, ctx: Options): boolean {
  const decl = resolveSymbol(ctx.checker, node)?.valueDeclaration;
  return !!decl && ts.isBindingElement(decl) && bindingKey(decl, ctx) === "outbox";
}

function outboxRef(node: ts.Expression, ctx: Options, seen = new Set<ts.Node>()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  if (property(node, ctx.names) === "outbox" || node.getText() === "outbox") return true;
  if (outboxBinding(node, ctx)) return true;
  return initializers(ctx.checker, node).some((part) => outboxRef(part, ctx, seen));
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
const loose = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
function maybeMethod(type: ts.Type, looseMember: boolean): boolean {
  if (type.isUnionOrIntersection()) return type.types.some((part) => maybeMethod(part, looseMember));
  return (
    (looseMember && (type.flags & loose) !== 0) ||
    type.getCallSignatures().length > 0 ||
    type.getSymbol()?.name === "Function"
  );
}

function explicitMember(ctx: Options, receiver: ts.Expression, name: string): boolean {
  const type = ctx.checker.getNonNullableType(ctx.checker.getTypeAtLocation(receiver));
  return !!type.getProperty(name);
}

function usedAsMethod(node: Access, ctx: Options, name: string): boolean {
  const parent = node.parent;
  const called = ts.isCallExpression(parent) && parent.expression === node;
  const type = ctx.checker.getTypeAtLocation(node);
  return maybeMethod(type, called || explicitMember(ctx, node.expression, name));
}

function reservedMember(node: Access, ctx: Options): boolean {
  const name = property(node, ctx.names) ?? "";
  if (name === "execute") return outboxRef(node.expression, ctx);
  return api.has(name) && usedAsMethod(node, ctx, name);
}

function bindingKey(node: ts.BindingElement, ctx: Options): string | undefined {
  const key = node.propertyName ?? node.name;
  return ts.isPropertyName(key) ? ctx.names.key(key) : undefined;
}

function reservedBinding(node: ts.BindingElement, ctx: Options): boolean {
  const key = bindingKey(node, ctx);
  if (key === "execute") {
    const decl = node.parent.parent;
    return ts.isVariableDeclaration(decl) && !!decl.initializer && outboxRef(decl.initializer, ctx);
  }
  return api.has(key ?? "") && maybeMethod(ctx.checker.getTypeAtLocation(node.name), true);
}

function reservedApi(node: ts.Node, ctx: Options): boolean {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) return reservedBinding(node, ctx);
  return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && reservedMember(node, ctx);
}

function broadTransaction(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.some(broadTransaction);
  if (type.flags & (loose | ts.TypeFlags.NonPrimitive)) return true;
  if (!(type.flags & ts.TypeFlags.Object) || type.getProperties().length > 0) return false;
  const index = type.getStringIndexType();
  return !index || (index.flags & loose) !== 0;
}

function stageParameter(node: ts.ParameterDeclaration, ctx: Options): boolean {
  const signature = node.parent;
  const callback = signature.parent;
  if (!ts.isFunctionTypeNode(signature)) return false;
  return (
    (ts.isParameter(callback) || ts.isPropertySignature(callback)) &&
    ts.isPropertyName(callback.name) &&
    ctx.names.key(callback.name) === "stage"
  );
}

function opaqueTransaction(node: ts.Node, ctx: Options): boolean {
  if (!ts.isParameter(node)) return false;
  const transaction = /^(?:tx|transaction)$/.test(node.name.getText()) || stageParameter(node, ctx);
  return transaction && broadTransaction(ctx.checker.getTypeAtLocation(node));
}

function disallowedApi(node: ts.Node, ctx: Options, file: string, dir: string): boolean {
  if (ts.isIdentifier(node) && node.text === "SQL_FILES") return !isSqlFile(file);
  return !ownsRaw(dir, file) && reservedApi(node, ctx);
}

export function checkOwnerAccess(ctx: Options, node: ts.Node, source: ts.SourceFile, file: string): void {
  const dir = packageDirOf(file);
  if (!dir) return;
  const report = (rule: string, message: string) => {
    add(ctx.out, rule, file, lineOf(source, node.getStart(source)), message);
  };
  const rule = staticImport(ctx, node, file, dir);
  if (rule) report(rule, node.getText(source));
  if (disallowedApi(node, ctx, file, dir)) report("G3/raw-storage-api", node.getText(source));
  if (dir.startsWith("packages/contracts/") && dir !== rawContractDir && opaqueTransaction(node, ctx))
    report("G3/opaque-transaction", node.getText(source));
}
