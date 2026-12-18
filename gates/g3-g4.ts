import ts from "typescript";
import { add, lineOf, parseTs, walkFiles, type Violation } from "./scan.ts";

const TS_EXTS = new Set([".ts", ".mts", ".cts"]);
const STORAGE = new Set(["pg", "postgres", "sqlite", "better-sqlite3", "drizzle-orm", "typegraph"]);
const SQL_RE =
  /\b(SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|DROP\s+TABLE|ALTER\s+TABLE)\b/i;
const DOMAIN_RE = /\b(task|tracker|issue|commit|wiki|milestone|beads|backlog|sprint|pullrequest)\b/i;

function flattenStr(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return [node.head.text, ...node.templateSpans.map((s) => ` X ${s.literal.text}`)].join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = flattenStr(node.left);
    const r = flattenStr(node.right);
    return l !== null && r !== null ? l + r : null;
  }
  return null;
}

function checkStorageImport(sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) return;
  if (ts.isStringLiteral(node.moduleSpecifier) && STORAGE.has(node.moduleSpecifier.text)) {
    add(
      out,
      "G3/no-storage-dep",
      sf.fileName,
      lineOf(sf, node.getStart(sf)),
      `Storage dep: ${node.moduleSpecifier.text}`,
    );
  }
}

function checkBunSql(sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return;
  if (node.expression.text === "Bun" && /^sql$/i.test(node.name.text)) {
    add(out, "G3/no-bun-sql", sf.fileName, lineOf(sf, node.getStart(sf)), "Bun.SQL forbidden");
  }
}

function checkSqlLit(sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (!ts.isExpression(node) || ts.isBinaryExpression(node.parent)) return;
  const str = flattenStr(node);
  if (str !== null && SQL_RE.test(str))
    add(out, "G3/no-sql-literal", sf.fileName, lineOf(sf, node.getStart(sf)), "SQL literal forbidden");
}

function isNamedDecl(node: ts.Node): node is ts.NamedDeclaration & { name: ts.Identifier } {
  const ok =
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isVariableDeclaration(node);
  return ok && Boolean(node.name && ts.isIdentifier(node.name));
}

function checkDomain(sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (ts.isBinaryExpression(node) && ts.isStringLiteral(node.right)) {
    const op = node.operatorToken.kind;
    if (
      (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) &&
      DOMAIN_RE.test(node.right.text)
    ) {
      add(out, "G4/no-domain-branch", sf.fileName, lineOf(sf, node.getStart(sf)), `Domain branch: ${node.right.text}`);
    }
  }
  if (isNamedDecl(node) && DOMAIN_RE.test(node.name.text)) {
    add(out, "G4/no-domain-term", sf.fileName, lineOf(sf, node.name.getStart(sf)), `Domain term: ${node.name.text}`);
  }
}

export function runG3G4(root: string): Violation[] {
  const out: Violation[] = [];
  for (const file of walkFiles(root, TS_EXTS)) {
    if (file.startsWith("tests/") || file.startsWith("gates/")) continue;
    const sf = parseTs(root, file);
    const inCore = file.startsWith("packages/kernel/") || file.startsWith("packages/plugin-api/");
    const visit = (node: ts.Node): void => {
      checkStorageImport(sf, node, out);
      checkBunSql(sf, node, out);
      checkSqlLit(sf, node, out);
      if (inCore) checkDomain(sf, node, out);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}
