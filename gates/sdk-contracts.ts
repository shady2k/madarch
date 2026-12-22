import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { parseTs, readJson, walkFiles } from "./scan.ts";

export interface ContractCatalog {
  readonly interfaces: ReadonlyMap<string, ReadonlySet<string>>;
  readonly resolveComponentProps: (componentId: string) => string | undefined;
}
interface RawShape {
  readonly members: Set<string>;
  readonly refs: ts.TypeNode[];
  open: boolean;
}
type Resolved = { readonly members: Set<string>; readonly open: boolean };
const WRAPPERS = new Set(["Readonly", "Partial", "Required", "NonNullable", "Pick", "Omit", "Opt"]);

const keyOf = (name: ts.PropertyName | undefined): string | undefined =>
  name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : undefined;
const isExp = (n: ts.Node): boolean =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const ensure = (map: Map<string, RawShape>, key: string): RawShape => {
  let hit = map.get(key);
  if (!hit) map.set(key, (hit = { members: new Set(), refs: [], open: false }));
  return hit;
};

function pushMembers(list: readonly ts.TypeElement[], shape: RawShape): void {
  for (const m of list) {
    if (ts.isIndexSignatureDeclaration(m)) shape.open = true;
    const k = keyOf(m.name);
    if (k) shape.members.add(k);
  }
}

function addMapped(node: ts.MappedTypeNode, shape: RawShape): void {
  const c = node.typeParameter.constraint;
  if (c && ts.isTypeOperatorNode(c) && c.operator === ts.SyntaxKind.KeyOfKeyword) shape.refs.push(c.type);
  else shape.open = true;
}

function addMembers(node: ts.TypeNode, shape: RawShape): void {
  if (ts.isParenthesizedTypeNode(node)) addMembers(node.type, shape);
  else if (ts.isTypeLiteralNode(node)) pushMembers(node.members, shape);
  else if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) {
    for (const part of node.types) addMembers(part, shape);
  } else if (ts.isMappedTypeNode(node)) addMapped(node, shape);
  else if (ts.isTypeReferenceNode(node)) shape.refs.push(node);
}

function collectExtends(clauses: readonly ts.HeritageClause[] | undefined, shape: RawShape): void {
  for (const c of clauses ?? []) {
    if (c.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    for (const expr of c.types) {
      if (ts.isIdentifier(expr.expression)) shape.refs.push(ts.factory.createTypeReferenceNode(expr.expression));
    }
  }
}

function collectNamedExports(stmt: ts.ExportDeclaration, exports: Set<string>): void {
  if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
    for (const el of stmt.exportClause.elements) exports.add(el.name.text);
  }
}

function collectStmt(stmt: ts.Statement, pkg: string, shapes: Map<string, RawShape>, exports: Set<string>): void {
  if (ts.isExportDeclaration(stmt)) collectNamedExports(stmt, exports);
  else if (ts.isInterfaceDeclaration(stmt)) {
    if (isExp(stmt)) exports.add(stmt.name.text);
    const shape = ensure(shapes, `${pkg}::${stmt.name.text}`);
    pushMembers(stmt.members, shape);
    collectExtends(stmt.heritageClauses, shape);
  } else if (ts.isTypeAliasDeclaration(stmt)) {
    if (isExp(stmt)) exports.add(stmt.name.text);
    addMembers(stmt.type, ensure(shapes, `${pkg}::${stmt.name.text}`));
  }
}

type LookupCtx = { pkg: string; shapes: ReadonlyMap<string, RawShape>; byName: ReadonlyMap<string, string> };

function resolveNamedRef(name: string, ctx: LookupCtx, seen: Set<string>): Resolved {
  const ownKey = `${ctx.pkg}::${name}`;
  const key = ctx.shapes.has(ownKey) ? ownKey : ctx.byName.get(name);
  const target = key ? ctx.shapes.get(key) : undefined;
  if (!key || !target || seen.has(key)) return { members: new Set(), open: false };
  seen.add(key);
  return expandShape(target, { ...ctx, pkg: key.split("::")[0] ?? ctx.pkg }, seen);
}

function resolveRef(ref: ts.TypeNode, ctx: LookupCtx, seen: Set<string>): Resolved {
  if (!ts.isTypeReferenceNode(ref) || !ts.isIdentifier(ref.typeName)) return { members: new Set(), open: false };
  const name = ref.typeName.text;
  if (name === "Record") return { members: new Set(), open: true };
  if (WRAPPERS.has(name) && ref.typeArguments?.[0]) {
    const tmp: RawShape = { members: new Set(), refs: [], open: false };
    addMembers(ref.typeArguments[0], tmp);
    return expandShape(tmp, ctx, seen);
  }
  return resolveNamedRef(name, ctx, seen);
}

function expandShape(shape: RawShape, ctx: LookupCtx, seen: Set<string>): Resolved {
  const members = new Set(shape.members);
  let open = shape.open;
  for (const ref of shape.refs) {
    const sub = resolveRef(ref, ctx, seen);
    if (sub.open) open = true;
    for (const m of sub.members) members.add(m);
  }
  return { members, open };
}

function packageDirs(root: string): string[] {
  const dirs = fs.existsSync(path.join(root, "packages/plugin-api/package.json")) ? ["packages/plugin-api"] : [];
  const contracts = path.join(root, "packages/contracts");
  if (!fs.existsSync(contracts)) return dirs;
  for (const name of fs.readdirSync(contracts).sort()) {
    if (fs.existsSync(path.join(contracts, name, "package.json"))) dirs.push(`packages/contracts/${name}`);
  }
  return dirs;
}

function scanPackage(
  root: string,
  dir: string,
  shapes: Map<string, RawShape>,
  exportsByPkg: Map<string, Set<string>>,
  byName: Map<string, string>,
): void {
  const pkgJson = readJson(path.join(root, dir, "package.json"));
  const pkg = typeof pkgJson.name === "string" ? pkgJson.name : undefined;
  const src = path.join(root, dir, "src");
  if (!pkg || !fs.existsSync(src)) return;
  const names = exportsByPkg.get(pkg) ?? new Set<string>();
  for (const rel of walkFiles(src, new Set([".ts", ".tsx", ".mts", ".cts"]))) {
    for (const stmt of parseTs(root, `${dir}/src/${rel}`).statements) collectStmt(stmt, pkg, shapes, names);
  }
  exportsByPkg.set(pkg, names);
  for (const name of names) byName.set(name, `${pkg}::${name}`);
}

const pascal = (slug: string): string =>
  slug
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");

export function loadContractCatalog(root: string): ContractCatalog {
  const shapes = new Map<string, RawShape>();
  const exportsByPkg = new Map<string, Set<string>>();
  const byName = new Map<string, string>();
  for (const dir of packageDirs(root)) scanPackage(root, dir, shapes, exportsByPkg, byName);
  const interfaces = new Map<string, ReadonlySet<string>>();
  for (const [pkg, names] of exportsByPkg) {
    for (const name of names) {
      const shape = shapes.get(`${pkg}::${name}`);
      if (!shape) continue;
      const res = expandShape(shape, { pkg, shapes, byName }, new Set([`${pkg}::${name}`]));
      if (!res.open && res.members.size > 0) interfaces.set(name, res.members);
    }
  }
  return {
    interfaces,
    resolveComponentProps: (id: string) => {
      const candidate = id.includes(".") ? `Ui${pascal(id.slice(id.indexOf(".") + 1))}Props` : "";
      return interfaces.has(candidate) ? candidate : undefined;
    },
  };
}
