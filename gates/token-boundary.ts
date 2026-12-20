import path from "node:path";
import ts from "typescript";
import { add, lineOf, loadTsOptions, resolveSpec, sdkType, TS_EXTS, walkFiles, type Violation } from "./scan.ts";
import { initializers } from "./fill-values.ts";
import { TokenNames } from "./token-name.ts";
const product = /^(apps|packages|plugins)\//;
const renderers = "plugins/renderer/";
const graphAccess =
  /^(packages\/(contracts\/(graph|operations|storage)|graph-query)|plugins\/(data\/graph(?:-operations)?|platform\/operations|storage))\//;
function moduleSpecifier(node: ts.Node): ts.StringLiteralLike | undefined {
  if (ts.isImportTypeNode(node)) {
    return ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)
      ? node.argument.literal
      : undefined;
  }
  const spec = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
  return spec && ts.isStringLiteralLike(spec) ? spec : undefined;
}
type Definition = { file: string; line: number; typed: boolean };
function tokenType(type: ts.Type | undefined, sdkMember: ts.Symbol | undefined): boolean {
  if (!type || !sdkMember) return false;
  const member = type.getProperty("type");
  return !!member?.declarations?.some((decl) => sdkMember.declarations?.includes(decl));
}
function isToken(
  node: ts.ObjectLiteralExpression | ts.ClassLikeDeclaration,
  checker: ts.TypeChecker,
  sdkMember: ts.Symbol | undefined,
): boolean {
  if (ts.isObjectLiteralExpression(node)) {
    return tokenType(checker.getContextualType(node), sdkMember);
  }
  return !!node.heritageClauses?.some((clause) =>
    clause.types.some((entry) => tokenType(checker.getTypeAtLocation(entry), sdkMember)),
  );
}
function checkRendererImport(
  root: string,
  file: string,
  source: ts.SourceFile,
  node: ts.Node,
  options: ts.CompilerOptions,
  out: Violation[],
): void {
  if (!file.startsWith(renderers)) return;
  const spec = moduleSpecifier(node);
  if (!spec) return;
  const target = resolveSpec(root, file, spec.text, options);
  if (target && graphAccess.test(target)) {
    add(out, "G2/renderer-no-graph", file, lineOf(source, spec.getStart(source)), spec.text);
  }
}
function tokenOwners(locations: readonly Definition[]): Definition[] {
  const typed = locations.filter((location) => location.typed);
  const contracts = typed.filter(({ file }) => file.startsWith("packages/contracts/"));
  return contracts.length ? contracts : typed;
}
function checkDuplicates(definitions: ReadonlyMap<string, Definition[]>, out: Violation[]): void {
  for (const [name, locations] of definitions) {
    if (locations.length < 2) continue;
    const owners = tokenOwners(locations);
    const canonical = owners.length === 1 ? owners[0] : undefined;
    for (const place of locations) {
      if (place === canonical) continue;
      const other = canonical ?? owners.find((location) => location !== place);
      if (!other) continue;
      add(
        out,
        "G2/no-token-copy",
        place.file,
        place.line,
        `${name} already defined at ${other.file}:${String(other.line)}`,
      );
    }
  }
}
const versionSuffix = /\.v\d+$/;
const manifestFields = new Set(["provides", "requires", "optional"]);
function unwrapReference(node: ts.Expression): ts.Expression {
  if (
    ts.isSpreadElement(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return unwrapReference(node.expression);
  return node;
}
function manifestNames(ref: ts.Expression, names: TokenNames, checker: ts.TypeChecker, seen: Set<ts.Node>): string[] {
  const node = unwrapReference(ref);
  if (seen.has(node)) return [];
  seen.add(node);
  const direct = names.string(node) ?? names.object(node);
  if (direct !== undefined) return [direct];
  const parts = ts.isArrayLiteralExpression(node) ? node.elements : initializers(checker, node);
  return parts.flatMap((part) => manifestNames(part, names, checker, seen));
}
function slotTypeNames(type?: ts.TypeNode): string[] {
  if (!type) return [];
  if (ts.isUnionTypeNode(type)) return type.types.flatMap(slotTypeNames);
  return ts.isLiteralTypeNode(type) && ts.isStringLiteralLike(type.literal) ? [type.literal.text] : [];
}
function typedSlotNames(node: ts.Node, names: TokenNames): string[] {
  return ts.isPropertySignature(node) && names.key(node.name) === "slot" ? slotTypeNames(node.type) : [];
}
function declaredNames(property: string, value: ts.Expression, names: TokenNames, checker: ts.TypeChecker): string[] {
  if (property === "slot") return [names.string(value) ?? ""];
  return manifestFields.has(property) ? manifestNames(value, names, checker, new Set()) : [];
}
function versionedNames(node: ts.Node, names: TokenNames, checker: ts.TypeChecker): string[] {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node) && !ts.isGetAccessorDeclaration(node))
    return [];
  const value = ts.isShorthandPropertyAssignment(node) ? node.name : names.memberValue(node);
  return value ? declaredNames(names.key(node.name) ?? "", value, names, checker) : [];
}
function typedReferenceName(node: ts.Node, names: TokenNames, checker: ts.TypeChecker, sdkMember?: ts.Symbol) {
  if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  return tokenType(checker.getContextualType(node), sdkMember) ? names.object(node) : undefined;
}
function recordToken(
  node: ts.ObjectLiteralExpression | ts.ClassLikeDeclaration,
  names: TokenNames,
  checker: ts.TypeChecker,
  sdkMember: ts.Symbol | undefined,
  definitions: Map<string, Definition[]>,
  location: Pick<Definition, "file" | "line">,
  report: (name: string) => void,
): void {
  const members = ts.isObjectLiteralExpression(node) ? node.properties : node.members;
  const name = names.members(members);
  if (name === undefined) return;
  const typed = isToken(node, checker, sdkMember);
  if (typed && versionSuffix.test(name)) report(name);
  const version = names.members(members, "version") ?? "1.0.0";
  const key = `${name}@${version.split(".")[0] ?? ""}`;
  const locations = definitions.get(key) ?? [];
  locations.push({ ...location, typed });
  definitions.set(key, locations);
}
export function checkTokenBoundary(root: string): Violation[] {
  const files = walkFiles(root, TS_EXTS).filter((file) => product.test(file));
  const options = loadTsOptions(root);
  const program = ts.createProgram(
    files.map((file) => path.resolve(root, file)),
    { ...options, allowJs: true },
  );
  const checker = program.getTypeChecker();
  const token = sdkType(program, root, "ServiceToken");
  const sdkMember = token && checker.getDeclaredTypeOfSymbol(token).getProperty("type");
  const names = new TokenNames(checker);
  const definitions = new Map<string, Definition[]>();
  const out: Violation[] = [];
  for (const file of files) {
    const source = program.getSourceFile(path.resolve(root, file));
    if (!source) continue;
    const visit = (node: ts.Node): void => {
      checkRendererImport(root, file, source, node, options, out);
      const line = lineOf(source, node.getStart(source));
      const report = (name: string): void => {
        add(out, "G2/versioned-capability-name", file, line, name);
      };
      const reference = typedReferenceName(node, names, checker, sdkMember);
      for (const name of [...versionedNames(node, names, checker), ...typedSlotNames(node, names), reference ?? ""])
        if (versionSuffix.test(name)) report(name);
      if (ts.isObjectLiteralExpression(node) || ts.isClassLike(node))
        recordToken(node, names, checker, sdkMember, definitions, { file, line }, report);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  checkDuplicates(definitions, out);
  return out;
}
