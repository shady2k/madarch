import path from "node:path";
import ts from "typescript";
import { collectBindings, foldString, isFreezeCall, keyText, unwrap } from "./entity-runtime-fold.ts";
import { parseTs } from "./scan.ts";

interface ResolvedExpr {
  readonly file: string;
  readonly expr: ts.Expression;
}
interface ImportRef {
  readonly file: string;
  readonly name: string;
}
interface ModInfo {
  readonly sf: ts.SourceFile;
  readonly bindings: ReadonlyMap<string, ts.Expression>;
  readonly imports: ReadonlyMap<string, ImportRef>;
  readonly localExports: ReadonlyMap<string, string>;
  readonly reexports: ReadonlyMap<string, ImportRef>;
}

function recordExportedVars(stmt: ts.VariableStatement, out: Map<string, string>): void {
  const isExport = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
  if (!isExport) return;
  for (const decl of stmt.declarationList.declarations) {
    if (ts.isIdentifier(decl.name)) out.set(decl.name.text, decl.name.text);
  }
}

function resolveRel(files: ReadonlySet<string>, fromFile: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  return [base, `${base}.ts`, `${base}/index.ts`].find((cand) => files.has(cand));
}

function addImportBindings(bindings: ts.NamedImports, target: string, out: Map<string, ImportRef>): void {
  for (const el of bindings.elements) {
    if (!el.isTypeOnly) out.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
  }
}

function getNamedImports(stmt: ts.ImportDeclaration): ts.NamedImports | undefined {
  const clause = stmt.importClause;
  if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return undefined;
  return clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings : undefined;
}

function readImport(stmt: ts.ImportDeclaration, file: string, files: ReadonlySet<string>, out: Map<string, ImportRef>) {
  const named = getNamedImports(stmt);
  if (!named || !ts.isStringLiteral(stmt.moduleSpecifier)) return;
  const target = resolveRel(files, file, stmt.moduleSpecifier.text);
  if (target) addImportBindings(named, target, out);
}

function addExportElems(
  clause: ts.NamedExports,
  target: string | undefined,
  local: Map<string, string>,
  reexp: Map<string, ImportRef>,
): void {
  for (const el of clause.elements) {
    if (el.isTypeOnly) continue;
    const orig = (el.propertyName ?? el.name).text;
    if (target) reexp.set(el.name.text, { file: target, name: orig });
    else local.set(el.name.text, orig);
  }
}

function readExport(
  stmt: ts.ExportDeclaration,
  file: string,
  files: ReadonlySet<string>,
  local: Map<string, string>,
  reexp: Map<string, ImportRef>,
): void {
  if (stmt.isTypeOnly || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) return;
  const spec = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : undefined;
  if (spec) {
    const target = resolveRel(files, file, spec);
    if (target) addExportElems(stmt.exportClause, target, local, reexp);
    return;
  }
  addExportElems(stmt.exportClause, undefined, local, reexp);
}

export class ModLoader {
  private readonly cache = new Map<string, ModInfo>();
  constructor(
    private readonly root: string,
    private readonly files: ReadonlySet<string>,
  ) {}

  load(file: string): ModInfo {
    const hit = this.cache.get(file);
    if (hit) return hit;
    const sf = parseTs(this.root, file);
    const bindings = collectBindings(sf);
    const imports = new Map<string, ImportRef>();
    const localExports = new Map<string, string>();
    const reexports = new Map<string, ImportRef>();
    for (const stmt of sf.statements) {
      if (ts.isVariableStatement(stmt)) recordExportedVars(stmt, localExports);
      else if (ts.isImportDeclaration(stmt)) readImport(stmt, file, this.files, imports);
      else if (ts.isExportDeclaration(stmt)) readExport(stmt, file, this.files, localExports, reexports);
    }
    const info: ModInfo = { sf, bindings, imports, localExports, reexports };
    this.cache.set(file, info);
    return info;
  }

  fold(file: string, node: ts.Expression): string | null {
    const resolved = this.resolveExpr(file, node);
    return resolved ? foldString(resolved.expr, this.load(resolved.file).bindings) : null;
  }

  resolveExport(file: string, name: string, seen = new Set<string>()): ResolvedExpr | undefined {
    const key = `${file}#${name}`;
    if (seen.has(key) || !this.files.has(file)) return undefined;
    seen.add(key);
    const mod = this.load(file);
    const local = mod.localExports.get(name);
    if (local) return this.resolveIdent(file, local, seen);
    const re = mod.reexports.get(name);
    return re ? this.resolveExport(re.file, re.name, seen) : undefined;
  }

  resolveExpr(file: string, node: ts.Expression, seen = new Set<string>()): ResolvedExpr | undefined {
    const raw = unwrap(node);
    const key = `${file}:${String(raw.pos)}:${String(raw.end)}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    if (isFreezeCall(raw)) {
      const arg = raw.arguments[0];
      if (arg) return this.resolveExpr(file, arg, seen);
    }
    if (ts.isIdentifier(raw)) return this.resolveIdent(file, raw.text, seen);
    if (ts.isPropertyAccessExpression(raw)) return this.resolveProp(file, raw, seen);
    return { file, expr: raw };
  }

  private resolveIdent(file: string, name: string, seen: Set<string>): ResolvedExpr | undefined {
    const mod = this.load(file);
    const bound = mod.bindings.get(name);
    if (bound) return this.resolveExpr(file, bound, seen);
    const imp = mod.imports.get(name);
    return imp ? this.resolveExport(imp.file, imp.name, seen) : undefined;
  }

  private resolveProp(file: string, node: ts.PropertyAccessExpression, seen: Set<string>): ResolvedExpr | undefined {
    const base = this.resolveExpr(file, node.expression, seen);
    if (!base || !ts.isObjectLiteralExpression(base.expr)) return undefined;
    const prop = base.expr.properties.find(
      (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && keyText(p.name) === node.name.text,
    );
    return prop ? this.resolveExpr(base.file, prop.initializer, seen) : undefined;
  }
}
