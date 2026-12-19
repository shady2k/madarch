import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const STORAGE = ["pg", "postgres", "sqlite", "better-sqlite3", "drizzle-orm", "typegraph", "bun:sqlite", "node:sqlite"];
const SQL_RE =
  /\b(SELECT\s+[\s\S]+?\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|(?:CREATE|DROP|ALTER)\s+(?:TABLE|INDEX|VIEW)|MERGE\s+INTO|TRUNCATE\s+TABLE|PRAGMA\s+\w+)\b/i;
const DOMAIN_RE = /\b(task|tracker|issue|commit|wiki|milestone|beads|backlog|sprint|pullrequest)\b/i;
const K = ts.SyntaxKind;
const EQ = new Set([
  K.EqualsEqualsEqualsToken,
  K.ExclamationEqualsEqualsToken,
  K.EqualsEqualsToken,
  K.ExclamationEqualsToken,
]);
const isStorage = (spec: string, res: string | null): boolean =>
  STORAGE.some((s) => spec === s || spec.startsWith(`${s}/`) || Boolean(res?.includes(`node_modules/${s}`)));
function flattenPlus(n: ts.BinaryExpression): string | null {
  const [l, r] = [flattenStr(n.left), flattenStr(n.right)];
  if (l === null && r === null) return null;
  return `${l ?? " X "}${r ?? " X "}`;
}
function flattenStr(n: ts.Expression): string | null {
  if (ts.isParenthesizedExpression(n)) return flattenStr(n.expression);
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isTemplateExpression(n)) return [n.head.text, ...n.templateSpans.map((s) => ` X ${s.literal.text}`)].join("");
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === K.PlusToken) return flattenPlus(n);
  return null;
}
function checkStorage(root: string, opts: ts.CompilerOptions, sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (!(ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) || !n.moduleSpecifier) return;
  if (!ts.isStringLiteral(n.moduleSpecifier)) return;
  const spec = n.moduleSpecifier.text;
  if (isStorage(spec, S.resolveSpec(root, sf.fileName, spec, opts))) {
    S.add(out, "G3/no-storage-dep", sf.fileName, S.lineOf(sf, n.getStart(sf)), spec);
  }
}
function checkBunSql(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (
    ts.isPropertyAccessExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "Bun" &&
    /^sql$/i.test(n.name.text)
  ) {
    S.add(out, "G3/no-bun-sql", sf.fileName, S.lineOf(sf, n.getStart(sf)), "Bun.SQL");
  }
}
const isWrappedStr = (p: ts.Node): boolean =>
  ts.isParenthesizedExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === K.PlusToken);
function checkSqlLit(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (!ts.isExpression(n) || isWrappedStr(n.parent)) return;
  const str = flattenStr(n);
  if (str !== null && SQL_RE.test(str))
    S.add(out, "G3/no-sql-literal", sf.fileName, S.lineOf(sf, n.getStart(sf)), "SQL");
}
function isNamedDecl(n: ts.Node): n is ts.NamedDeclaration & { name: ts.Identifier } {
  const ok =
    ts.isInterfaceDeclaration(n) ||
    ts.isTypeAliasDeclaration(n) ||
    ts.isClassDeclaration(n) ||
    ts.isFunctionDeclaration(n) ||
    ts.isVariableDeclaration(n);
  return ok && Boolean(n.name && ts.isIdentifier(n.name));
}
function eqLiteral(n: ts.Node): ts.StringLiteral | null {
  if (!ts.isBinaryExpression(n) || !EQ.has(n.operatorToken.kind)) return null;
  return ts.isStringLiteral(n.right) ? n.right : ts.isStringLiteral(n.left) ? n.left : null;
}
function checkDomain(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  const lit = ts.isCaseClause(n) && ts.isStringLiteral(n.expression) ? n.expression : eqLiteral(n);
  if (lit && DOMAIN_RE.test(lit.text))
    S.add(out, "G4/no-domain-branch", sf.fileName, S.lineOf(sf, n.getStart(sf)), lit.text);
  if (isNamedDecl(n) && DOMAIN_RE.test(n.name.text)) {
    S.add(out, "G4/no-domain-term", sf.fileName, S.lineOf(sf, n.name.getStart(sf)), n.name.text);
  }
}
export function runG3G4(root: string): Violation[] {
  const out: Violation[] = [];
  const opts = S.loadTsOptions(root);
  for (const file of S.walkFiles(root, S.TS_EXTS)) {
    if (file.startsWith("tests/") || file.startsWith("gates/")) continue;
    const sf = S.parseTs(root, file);
    const inCore = file.startsWith("packages/kernel/") || file.startsWith("packages/plugin-api/");
    const visit = (n: ts.Node): void => {
      checkStorage(root, opts, sf, n, out);
      checkBunSql(sf, n, out);
      checkSqlLit(sf, n, out);
      if (inCore) checkDomain(sf, n, out);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
