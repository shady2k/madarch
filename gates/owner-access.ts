import ts from "typescript";
import { initializers } from "./fill-values.ts";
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

const ownsRaw = (dir: string | null): boolean => dir === rawContractDir || isStorageOwner(dir);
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
  if (!ownsRaw(dir) && rawImport(file, spec, resolved)) return "G3/raw-storage-import";
  return nonStaticImport(node) && isStorageRef(spec, resolved) ? "G3/no-storage-dep" : undefined;
}

const property = (node: ts.Expression, names: TokenNames): string | undefined => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) ? names.string(node.argumentExpression) : undefined;
};

function outboxRef(node: ts.Expression, ctx: Options, seen = new Set<ts.Node>()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  if (property(node, ctx.names) === "outbox" || node.getText() === "outbox") return true;
  return initializers(ctx.checker, node).some((part) => outboxRef(part, ctx, seen));
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
function usedAsMethod(node: Access, ctx: Options): boolean {
  const parent = node.parent;
  if (ts.isCallExpression(parent) && parent.expression === node) return true;
  return ctx.checker.getTypeAtLocation(node).getCallSignatures().length > 0;
}

function reservedMember(node: Access, ctx: Options): boolean {
  const name = property(node, ctx.names);
  if (name === "execute") return outboxRef(node.expression, ctx);
  return api.has(name ?? "") && usedAsMethod(node, ctx);
}

function reservedBinding(name: ts.Node, ctx: Options): boolean {
  if (!ts.isPropertyName(name)) return false;
  const key = ctx.names.key(name) ?? "";
  if (key !== "query") return api.has(key);
  return (
    ctx.checker.getTypeAtLocation(name).getCallSignatures().length > 0 ||
    (ts.isBindingElement(name.parent) && ts.isIdentifier(name.parent.name) && name.parent.name.text !== key)
  );
}

function reservedApi(node: ts.Node, ctx: Options): boolean {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = node.propertyName ?? node.name;
    return reservedBinding(name, ctx);
  }
  return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && reservedMember(node, ctx);
}

function opaqueTransaction(node: ts.Node): boolean {
  if (!ts.isParameter(node) || node.type?.kind !== ts.SyntaxKind.ObjectKeyword) return false;
  return ts.isFunctionTypeNode(node.parent) || /^(?:tx|transaction)$/.test(node.name.getText());
}

function disallowedApi(node: ts.Node, ctx: Options, file: string, dir: string): boolean {
  if (ts.isIdentifier(node) && node.text === "SQL_FILES") return !isSqlFile(file);
  return !ownsRaw(dir) && reservedApi(node, ctx);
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
  if (dir.startsWith("packages/contracts/") && dir !== rawContractDir && opaqueTransaction(node))
    report("G3/opaque-transaction", node.getText(source));
}
