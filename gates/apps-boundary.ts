import path from "node:path";
import ts from "typescript";
import { add, lineOf } from "./scan.ts";
import type { Violation } from "./scan.ts";

const RULE = "G2/apps-no-plugin-impl";
const SDK = "packages/plugin-api/src/index.ts";
type Boundary = {
  checker: ts.TypeChecker;
  services: ReadonlyMap<ts.Type, string>;
  provide: ts.Symbol | undefined;
};
function sdkType(program: ts.Program, root: string, name: string): ts.Symbol | undefined {
  const file = program.getSourceFile(path.resolve(root, SDK));
  const checker = program.getTypeChecker();
  const module = file && checker.getSymbolAtLocation(file);
  return module && checker.getExportsOfModule(module).find((symbol) => symbol.name === name);
}
function callable(checker: ts.TypeChecker, symbol: ts.Symbol, node: ts.Node): boolean {
  return checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(symbol, node)).getCallSignatures().length > 0;
}
function serviceTypes(program: ts.Program, root: string): ReadonlyMap<ts.Type, string> {
  const checker = program.getTypeChecker();
  const token = sdkType(program, root, "ServiceToken");
  const services = new Map<ts.Type, string>();
  for (const file of program.getSourceFiles()) {
    if (program.isSourceFileFromExternalLibrary(file)) continue;
    const contract = path.relative(root, file.fileName).startsWith(`packages${path.sep}contracts${path.sep}`);
    const visit = (node: ts.Node): void => {
      if (contract) addContract(checker, services, node);
      if (token) addTokenTarget(checker, services, token, node);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return services;
}
function addContract(checker: ts.TypeChecker, services: Map<ts.Type, string>, node: ts.Node): void {
  if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) return;
  const type = checker.getTypeAtLocation(node);
  if (type.getProperties().some((p) => callable(checker, p, node))) services.set(type, node.name.text);
}
function addTokenTarget(
  checker: ts.TypeChecker,
  services: Map<ts.Type, string>,
  token: ts.Symbol,
  node: ts.Node,
): void {
  if (!ts.isTypeReferenceNode(node)) return;
  const reference = checker.getTypeFromTypeNode(node);
  const payload = reference.getProperty("type");
  if (!payload || !memberFrom(payload, checker.getDeclaredTypeOfSymbol(token).getProperty("type"))) return;
  const target = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(payload, node));
  if (!target.getProperties().length && !target.getCallSignatures().length) return;
  services.set(target, checker.typeToString(target));
}
function isPluginShape(type: ts.Type, checker: ts.TypeChecker, node: ts.Node): boolean {
  const setup = type.getProperty("setup");
  return !!type.getProperty("manifest") && !!setup && callable(checker, setup, node);
}
function memberFrom(symbol: ts.Symbol | undefined, original: ts.Symbol | undefined): boolean {
  if (!symbol || !original) return false;
  return symbol === original || !!symbol.declarations?.some((decl) => original.declarations?.includes(decl));
}
function matchesService(
  checker: ts.TypeChecker,
  actual: ts.Type,
  expected: ts.Type,
  context: ts.Type | undefined,
): boolean {
  const members = actual.getProperties();
  if (!members.length && !actual.getCallSignatures().length) return false;
  if (checker.isTypeAssignableTo(actual, expected)) return true;
  // Mapped types retain the declarations of the contract members they project.
  return members.some((member) => memberFrom(context?.getProperty(member.name), expected.getProperty(member.name)));
}
function implementationTypes(checker: ts.TypeChecker, node: ts.Expression | ts.ClassLikeDeclaration): ts.Type[] {
  const type = checker.getTypeAtLocation(node);
  if (ts.isClassLike(node)) {
    const instance = type.getConstructSignatures()[0]?.getReturnType() ?? type;
    const implemented = node.heritageClauses?.flatMap((clause) => clause.types) ?? [];
    return [instance, ...implemented.map((entry) => checker.getTypeAtLocation(entry))];
  }
  const context = checker.getContextualType(node);
  return context ? [type, context] : [type];
}
function implementation(boundary: Boundary, node: ts.Expression | ts.ClassLikeDeclaration): string | undefined {
  const { checker, services } = boundary;
  const [actual, ...contexts] = implementationTypes(checker, node);
  if (!actual) return undefined;
  if ([actual, ...contexts].some((type) => isPluginShape(type, checker, node))) return "plugin object";
  for (const [expected, name] of services) {
    if (
      matchesService(checker, actual, expected, undefined) ||
      contexts.some((context) => matchesService(checker, actual, expected, context))
    )
      return `local service/storage implementation (${name})`;
  }
  return undefined;
}
function setupOwner(member: ts.Node, checker: ts.TypeChecker): ts.Node | undefined {
  if (!ts.isMethodDeclaration(member) && !ts.isPropertyAssignment(member) && !ts.isPropertyDeclaration(member))
    return undefined;
  return checker.getSymbolAtLocation(member.name)?.name === "setup" ? member.parent : undefined;
}
function isObjectImplementation(node: ts.Node): node is ts.ObjectLiteralExpression | ts.ClassLikeDeclaration {
  return ts.isClassLike(node) || ts.isObjectLiteralExpression(node);
}

function isSetupParameter(checker: ts.TypeChecker, receiver: ts.Expression): boolean {
  const parameter = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
  if (!parameter || !ts.isParameter(parameter) || parameter.parent.parameters[0] !== parameter) return false;
  const fn = parameter.parent;
  const owner = setupOwner(ts.isMethodDeclaration(fn) ? fn : fn.parent, checker);
  if (!owner) return false;
  if (!isObjectImplementation(owner)) return false;
  return implementationTypes(checker, owner).some((type) => isPluginShape(type, checker, owner));
}
function accessName(checker: ts.TypeChecker, node: ts.PropertyAccessExpression | ts.ElementAccessExpression) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = checker.getTypeAtLocation(node.argumentExpression);
  return key.isStringLiteral() ? key.value : undefined;
}
function resolvesTo(checker: ts.TypeChecker, node: ts.CallExpression, method: ts.Symbol): boolean {
  if (memberFrom(checker.getSymbolAtLocation(node.expression), method)) return true;
  const declaration = checker.getResolvedSignature(node)?.declaration;
  return declaration !== undefined && Boolean(method.declarations?.includes(declaration));
}

function isProvide(boundary: Boundary, node: ts.CallExpression): boolean {
  const { checker, provide } = boundary;
  if (!provide) return false;
  const callee = node.expression;
  if (resolvesTo(checker, node, provide)) return true;
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
  return accessName(checker, callee) === provide.name && isSetupParameter(checker, callee.expression);
}
function reason(boundary: Boundary, node: ts.Node): string | undefined {
  if (ts.isCallExpression(node)) return isProvide(boundary, node) ? "PluginContext.provide" : undefined;
  if (isObjectImplementation(node)) return implementation(boundary, node);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
    return boundary.checker.getContextualType(node) ? implementation(boundary, node) : undefined;
  return undefined;
}

export function checkAppsBoundary(root: string, files: readonly string[], options: ts.CompilerOptions): Violation[] {
  const apps = files.filter((file) => file.startsWith("apps/"));
  if (!apps.length) return [];
  const sourceFiles = files.filter((file) => !file.startsWith("tests/") && !file.startsWith("gates/"));
  const program = ts.createProgram(
    sourceFiles.map((file) => path.resolve(root, file)),
    { ...options, allowJs: true },
  );
  const checker = program.getTypeChecker();
  const context = sdkType(program, root, "PluginContext");
  const provide = context && checker.getDeclaredTypeOfSymbol(context).getProperty("provide");
  const boundary = { checker, provide, services: serviceTypes(program, root) };
  return apps.flatMap((file) => {
    const source = program.getSourceFile(path.resolve(root, file));
    if (!source || source.isDeclarationFile) return [];
    const out: Violation[] = [];
    const visit = (node: ts.Node): void => {
      const message = reason(boundary, node);
      if (message) add(out, RULE, file, lineOf(source, node.getStart(source)), message);
      ts.forEachChild(node, visit);
    };
    visit(source);
    return out;
  });
}
