import * as StoragePolicy from "./storage-policy.ts";
import ts from "typescript";
import * as P from "./policy.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const PG = "plugins/storage/postgres";
const SQL_FILES = new Set([
  "plugins/storage/graph/src/statements.ts",
  "plugins/storage/ai/src/statements.ts",
  "plugins/storage/automation/src/statements.ts",
]);
const EXTRACTOR_INPUT_RE = /^plugins\/fill\/(?:db-schema|markdown)\/src\/(?:builder|index)\.ts$/;
const SQL_RE =
  /\b(SELECT\s+[\s\S]+?\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|(?:CREATE|DROP|ALTER)\s+(?:TABLE|INDEX|VIEW)|MERGE\s+INTO|TRUNCATE\s+TABLE|PRAGMA\s+\w+)\b/i;
const DOMAIN_RE = /\b(task|tracker|issue|commit|wiki|milestone|beads|backlog|sprint|pullrequest)\b/i;
const PRODUCT_RE = /\b(product|product_id)\b|productId/i;
const REPO_SCOPE_RE =
  /(?:^|_)repo_(?:ids?|scope|key)\b|(?:^|_)REPO_(?:IDS?|SCOPE|KEY)\b|(?:^|[^A-Za-z])[Rr]epo(?:Ids?|Scope|Key)\b|[a-z]Repo(?:Ids?|Scope|Key)\b/;
const REPO_RE = /\brepo\b/i;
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
  K.PropertySignature,
  K.PropertyDeclaration,
  K.Parameter,
  K.PropertyAssignment,
  K.ShorthandPropertyAssignment,
  K.MethodSignature,
  K.MethodDeclaration,
  K.GetAccessor,
  K.SetAccessor,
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
const isWrap = (
  n: ts.Expression,
): n is ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.SatisfiesExpression =>
  ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n);
const unwrap = (n: ts.Expression | undefined): ts.Expression | undefined => (n && isWrap(n) ? unwrap(n.expression) : n);
const isBun = (n: ts.Expression | undefined): boolean => isId(unwrap(n), "Bun");
const isSqlKey = (k: string | null): boolean => Boolean(k && /^sql$/i.test(k));
const matchesResolved = (c: Ctx, spec: string, res: string | null): boolean =>
  res === S.resolveSpec(c.root, c.sf.fileName, spec, c.canonOpts);
function isAllowedStorageImport(c: Ctx, n: ts.Node, spec: string, res: string | null): boolean {
  return (
    ts.isImportDeclaration(n) && matchesResolved(c, spec, res) && StoragePolicy.isStorageSpecAllowed(c.pkgDir, spec)
  );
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
  if (StoragePolicy.isStorageRef(spec, res) && !isAllowedStorageImport(c, n, spec, res))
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
const staticStr = (n: ts.Expression): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | null => {
  const u = unwrap(n);
  return u && (ts.isStringLiteral(u) || ts.isNoSubstitutionTemplateLiteral(u)) ? u : null;
};
function eqLit(n: ts.Node): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | null {
  if (!ts.isBinaryExpression(n) || !EQ.has(n.operatorToken.kind)) return null;
  return staticStr(n.right) ?? staticStr(n.left);
}
const namedText = (nm: ts.DeclarationName | undefined): string | null =>
  nm && ts.isPropertyName(nm) ? propKey(nm) : null;
function declText(n: ts.Node): string | null {
  if (ts.isBindingElement(n)) return bindKey(n);
  return DECL_K.has(n.kind) ? namedText((n as ts.NamedDeclaration).name) : null;
}
function domainPatterns(pkgDir: string | null): RegExp[] {
  if (pkgDir === null) return [];
  const core = pkgDir === "packages/kernel" || pkgDir === "packages/plugin-api";
  return core ? [DOMAIN_RE, PRODUCT_RE, REPO_SCOPE_RE, REPO_RE] : [PRODUCT_RE, REPO_SCOPE_RE, REPO_RE];
}
const allowBranch = (file: string, text: string): boolean =>
  (file === "packages/contracts/source/src/index.ts" && text === "git-repo") ||
  (file === "apps/madarch/src/fill-worker-handler.ts" && text === "repo");
const allowDecl = (file: string, text: string): boolean =>
  (EXTRACTOR_INPUT_RE.test(file) && text === "repo") ||
  (file === "plugins/preset/product-management/src/preset.ts" && text === "product-management");
function checkDomain(c: Ctx, file: string, n: ts.Node, pats: readonly RegExp[]): void {
  const lit = ts.isCaseClause(n) ? staticStr(n.expression) : eqLit(n);
  if (lit && pats.some((re) => re.test(lit.text)) && !allowBranch(file, lit.text))
    S.add(c.out, "G4/no-domain-branch", c.sf.fileName, S.lineOf(c.sf, n.getStart(c.sf)), lit.text);
  const text = declText(n);
  if (text && pats.some((re) => re.test(text)) && !allowDecl(file, text))
    S.add(c.out, "G4/no-domain-term", c.sf.fileName, S.lineOf(c.sf, n.getStart(c.sf)), text);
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
    const pats = domainPatterns(pkgDir);
    const visit = (n: ts.Node): void => {
      checkStorage(ctx, n);
      checkBunSql(sf, n, out);
      if (pkgDir !== PG && !SQL_FILES.has(file)) checkSqlLit(sf, n, out);
      if (pats.length > 0) checkDomain(ctx, file, n, pats);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
