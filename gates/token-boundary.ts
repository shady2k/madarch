import path from "node:path";
import ts from "typescript";
import { add, lineOf, loadTsOptions, resolveSpec, TS_EXTS, walkFiles, type Violation } from "./scan.ts";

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

function staticString(node: ts.Expression, checker: ts.TypeChecker): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticString(node.left, checker);
    const right = staticString(node.right, checker);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  const type = checker.getTypeAtLocation(node);
  return type.isStringLiteral() ? type.value : undefined;
}

function tokenName(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return undefined;
  if (propertyKey(node.name, checker) !== "name") return undefined;
  if (ts.isPropertyAssignment(node)) return staticString(node.initializer, checker);
  const symbol = checker.getShorthandAssignmentValueSymbol(node);
  const type = symbol && checker.getTypeOfSymbolAtLocation(symbol, node);
  return type?.isStringLiteral() ? type.value : undefined;
}

function propertyKey(name: ts.PropertyName, checker: ts.TypeChecker): string | undefined {
  if (ts.isComputedPropertyName(name)) return staticString(name.expression, checker);
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return undefined;
}

type Definition = { file: string; line: number };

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

function checkDuplicates(definitions: ReadonlyMap<string, Definition[]>, out: Violation[]): void {
  for (const [name, locations] of definitions) {
    if (locations.length < 2) continue;
    const contract = locations.filter(({ file }) => file.startsWith("packages/contracts/"));
    const canonical = contract.length === 1 ? contract[0] : undefined;
    for (const place of locations) {
      if (place === canonical) continue;
      const other = canonical ?? locations.find((location) => location !== place);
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
  const definitions = new Map<string, Definition[]>();
  const out: Violation[] = [];
  for (const file of files) {
    const source = program.getSourceFile(path.resolve(root, file));
    if (!source) continue;
    const visit = (node: ts.Node): void => {
      checkRendererImport(root, file, source, node, options, out);
      const name = tokenName(node, checker);
      if (name && /\.v\d+$/.test(name)) {
        const locations = definitions.get(name) ?? [];
        locations.push({ file, line: lineOf(source, node.getStart(source)) });
        definitions.set(name, locations);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  checkDuplicates(definitions, out);
  return out;
}
