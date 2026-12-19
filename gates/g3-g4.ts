import ts from "typescript";
import { checkTxBoundary } from "./g3-tx.ts";
import * as P from "./policy.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const PG = "plugins/storage/postgres";
const TG = "plugins/data/graph";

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
const DECL_K = new Set([
  K.InterfaceDeclaration,
  K.TypeAliasDeclaration,
  K.ClassDeclaration,
  K.FunctionDeclaration,
  K.VariableDeclaration,
]);
type Ctx = {
  root: string;
  opts: ts.CompilerOptions;
  canonOpts: ts.CompilerOptions;
  pkgDir: string | null;
  sf: ts.SourceFile;
  out: Violation[];
};

const isId = (n: ts.Node | undefined, name: string): n is ts.Identifier =>
  Boolean(n && ts.isIdentifier(n) && n.text === name);
const unwrap = (n: ts.Expression | undefined): ts.Expression | undefined => {
  let cur = n;
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
};
const isBun = (n: ts.Expression | undefined): boolean => isId(unwrap(n), "Bun");
const isSqlKey = (k: string | null): boolean => Boolean(k && /^sql$/i.test(k));
function hasOnlyNamed(n: ts.ImportDeclaration, name: string): boolean {
  const cl = n.importClause;
  if (!cl || cl.name || !cl.namedBindings || !ts.isNamedImports(cl.namedBindings)) return false;
  const els = cl.namedBindings.elements;
  return els.length > 0 && els.every((e) => (e.propertyName ?? e.name).text === name);
}
const matchesResolved = (c: Ctx, spec: string, res: string | null): boolean =>
  res === S.resolveSpec(c.root, c.sf.fileName, spec, c.canonOpts);
function isAllowedStorageImport(c: Ctx, n: ts.Node, spec: string, res: string | null): boolean {
  if (!ts.isImportDeclaration(n) || !matchesResolved(c, spec, res)) return false;
  if (P.isStorageSpecAllowed(c.pkgDir, spec)) return true;
  if (c.pkgDir !== TG) return false;
  const want = Object.hasOwn(P.TG_DRIZZLE_NAMED, spec) ? P.TG_DRIZZLE_NAMED[spec] : undefined;
  return want !== undefined && hasOnlyNamed(n, want);
}
function flattenPlus(n: ts.BinaryExpression): string | null {
  const [l, r] = [flattenStr(n.left), flattenStr(n.right)];
  return l === null && r === null ? null : `${l ?? " X "}${r ?? " X "}`;
}
function flattenStr(n: ts.Expression): string | null {
  if (ts.isParenthesizedExpression(n)) return flattenStr(n.expression);
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isTemplateExpression(n)) return [n.head.text, ...n.templateSpans.map((s) => ` X ${s.literal.text}`)].join("");
  return ts.isBinaryExpression(n) && n.operatorToken.kind === K.PlusToken ? flattenPlus(n) : null;
}
function propKey(n: ts.PropertyName): string | null {
  if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  return ts.isComputedPropertyName(n) ? flattenStr(n.expression) : null;
}
function checkStorage(c: Ctx, n: ts.Node): void {
  if (!(ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) || !n.moduleSpecifier) return;
  if (!ts.isStringLiteral(n.moduleSpecifier)) return;
  const spec = n.moduleSpecifier.text;
  const res = S.resolveSpec(c.root, c.sf.fileName, spec, c.opts);
  if (P.isStorageRef(spec, res) && !isAllowedStorageImport(c, n, spec, res))
    S.add(c.out, "G3/no-storage-dep", c.sf.fileName, S.lineOf(c.sf, n.getStart(c.sf)), spec);
}
const bindKey = (el: ts.BindingElement): string | null =>
  el.propertyName ? propKey(el.propertyName) : ts.isIdentifier(el.name) ? el.name.text : null;
const objKey = (p: ts.ObjectLiteralElementLike): string | null =>
  ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) ? propKey(p.name) : null;
const addBunSql = (sf: ts.SourceFile, at: ts.Node, out: Violation[]): void => {
  S.add(out, "G3/no-bun-sql", sf.fileName, S.lineOf(sf, at.getStart(sf)), "Bun.SQL");
};
function checkBunVarDestruct(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (!ts.isVariableDeclaration(n) || !ts.isObjectBindingPattern(n.name) || !isBun(n.initializer)) return;
  for (const el of n.name.elements) if (isSqlKey(bindKey(el))) addBunSql(sf, el, out);
}
function checkBunAssignDestruct(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== K.EqualsToken) return;
  if (!ts.isObjectLiteralExpression(n.left) || !isBun(n.right)) return;
  for (const p of n.left.properties) if (isSqlKey(objKey(p))) addBunSql(sf, p, out);
}
function checkBunSql(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (ts.isPropertyAccessExpression(n) && isBun(n.expression) && isSqlKey(n.name.text)) addBunSql(sf, n, out);
  if (ts.isElementAccessExpression(n) && isBun(n.expression) && isSqlKey(flattenStr(n.argumentExpression)))
    addBunSql(sf, n, out);
  checkBunVarDestruct(sf, n, out);
  checkBunAssignDestruct(sf, n, out);
}
const isWrappedStr = (p: ts.Node): boolean =>
  ts.isParenthesizedExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === K.PlusToken);
function checkSqlLit(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  if (!ts.isExpression(n) || isWrappedStr(n.parent)) return;
  const str = flattenStr(n);
  if (str !== null && SQL_RE.test(str))
    S.add(out, "G3/no-sql-literal", sf.fileName, S.lineOf(sf, n.getStart(sf)), "SQL");
}
function eqLit(n: ts.Node): ts.StringLiteral | null {
  if (!ts.isBinaryExpression(n) || !EQ.has(n.operatorToken.kind)) return null;
  return ts.isStringLiteral(n.right) ? n.right : ts.isStringLiteral(n.left) ? n.left : null;
}
function declId(n: ts.Node): ts.Identifier | null {
  const nm = DECL_K.has(n.kind) ? (n as ts.NamedDeclaration).name : undefined;
  return nm && ts.isIdentifier(nm) ? nm : null;
}
function checkDomain(sf: ts.SourceFile, n: ts.Node, out: Violation[]): void {
  const lit = ts.isCaseClause(n) && ts.isStringLiteral(n.expression) ? n.expression : eqLit(n);
  if (lit && DOMAIN_RE.test(lit.text))
    S.add(out, "G4/no-domain-branch", sf.fileName, S.lineOf(sf, n.getStart(sf)), lit.text);
  const id = declId(n);
  if (id && DOMAIN_RE.test(id.text))
    S.add(out, "G4/no-domain-term", sf.fileName, S.lineOf(sf, id.getStart(sf)), id.text);
}
export function runG3G4(root: string): Violation[] {
  const out: Violation[] = [];
  const opts = S.loadTsOptions(root);
  const canonOpts: ts.CompilerOptions = { ...opts };
  delete canonOpts.baseUrl;
  delete canonOpts.paths;
  delete canonOpts.rootDirs;
  for (const file of S.walkFiles(root, S.TS_EXTS)) {
    if (file.startsWith("tests/") || file.startsWith("gates/")) continue;
    const sf = S.parseTs(root, file);
    const pkgDir = P.packageDirOf(file);
    const ctx: Ctx = { root, opts, canonOpts, pkgDir, sf, out };
    const inCore = pkgDir === "packages/kernel" || pkgDir === "packages/plugin-api";
    const visit = (n: ts.Node): void => {
      checkStorage(ctx, n);
      checkBunSql(sf, n, out);
      if (pkgDir !== PG) checkSqlLit(sf, n, out);
      if (inCore) checkDomain(sf, n, out);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    if (pkgDir === TG) checkTxBoundary(sf, out);
  }
  return out;
}
