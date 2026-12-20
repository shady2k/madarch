import path from "node:path";
import ts from "typescript";
import { add, lineOf, loadTsOptions, resolveSpec, sdkType, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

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
    if (!owners.length) continue;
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
      if (ts.isObjectLiteralExpression(node) || ts.isClassLike(node)) {
        const name = names.members(ts.isObjectLiteralExpression(node) ? node.properties : node.members);
        if (name !== undefined) {
          const locations = definitions.get(name) ?? [];
          locations.push({
            file,
            line: lineOf(source, node.getStart(source)),
            typed: isToken(node, checker, sdkMember),
          });
          definitions.set(name, locations);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  checkDuplicates(definitions, out);
  return out;
}
