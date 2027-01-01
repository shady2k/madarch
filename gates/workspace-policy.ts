import path from "node:path";
import ts from "typescript";
import { resolveTargetDir } from "./policy.ts";
import * as S from "./scan.ts";

const WORKSPACE = "plugins/platform/workspace";
const MARKETPLACE = "plugins/platform/marketplace";
const PLUGIN_PACKAGE = /^plugins\/[^/]+\/[^/]+\/package\.json$/;
const idOf = (raw: S.JsonValue | undefined): string => {
  if (typeof raw !== "object" || raw === null || !("id" in raw) || typeof raw.id !== "string") return "";
  return raw.id.trim();
};

function validMembers(meta: S.JsonValue | undefined): boolean {
  if (typeof meta !== "object" || meta === null || !("plugins" in meta) || !Array.isArray(meta.plugins)) return false;
  const members = meta.plugins as S.JsonArray;
  const ids = members.map((id) => (typeof id === "string" ? id.trim() : ""));
  return !ids.includes("") && new Set(ids).size === ids.length;
}

function checkTemplate(file: string, meta: S.JsonValue | undefined, out: S.Violation[]): void {
  const template =
    /^plugins\/preset\//.test(file) ||
    (typeof meta === "object" && meta !== null && "kind" in meta && meta.kind === "template");
  if (template && !validMembers(meta))
    S.add(out, "catalog/template-members", file, 1, "Template requires an explicit list of distinct plugin IDs");
}

function checkCatalog(root: string, files: readonly string[], out: S.Violation[]): void {
  const ids = new Map<string, string>();
  for (const file of files.filter((file) => PLUGIN_PACKAGE.test(file))) {
    const meta = S.readJson(path.join(root, file)).madarch;
    checkTemplate(file, meta, out);
    const id = idOf(meta);
    if (!id) {
      S.add(out, "catalog/explicit-id", file, 1, "Package requires an explicit madarch.id");
      continue;
    }
    const previous = ids.get(id);
    if (previous) S.add(out, "catalog/unique-id", file, 1, `Duplicate ID ${id} also declared in ${previous}`);
    else ids.set(id, file);
  }
}

function loaderArgument(node: ts.Node, parent: ts.CallExpression): boolean {
  if (parent.arguments[0] !== node) return false;
  return parent.expression.kind === ts.SyntaxKind.ImportKeyword || parent.expression.getText() === "require";
}

function isModuleReference(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return parent.moduleSpecifier === node;
  if (ts.isExternalModuleReference(parent)) return parent.expression === node;
  if (ts.isLiteralTypeNode(parent)) return ts.isImportTypeNode(parent.parent);
  return ts.isCallExpression(parent) && loaderArgument(node, parent);
}

function workspaceModule(root: string, file: string, spec: string, options: ts.CompilerOptions) {
  const resolved = S.resolveSpec(root, file, spec, options);
  const local = spec.startsWith(".") ? path.posix.join(path.posix.dirname(file), spec) : spec;
  if (resolveTargetDir(file, spec, resolved) !== WORKSPACE && !local.startsWith(`${WORKSPACE}/`)) return;
  return {
    public: spec === "@madarch/plugin-workspace" || /\/src\/index(?:\.ts)?$/.test(resolved ?? local),
  };
}

const storeWrites = new Set(["updatePlugins", "createWorkspaceStore"]);
const marketplaceWrites = new Set([
  "workspaces.json",
  "onEnable",
  "workspace.update-plugins",
  "workspace.update-settings",
  "workspace.create",
  "workspace.open",
]);

function checkWrite(node: ts.Node, marketplace: boolean, source: ts.SourceFile, out: S.Violation[]): void {
  if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return;
  const line = S.lineOf(source, node.getStart(source));
  if (storeWrites.has(node.text))
    S.add(out, "workspace/store-boundary", source.fileName, line, "Workspace store writes belong to workspace");
  if (marketplace && marketplaceWrites.has(node.text))
    S.add(
      out,
      "workspace/marketplace-write",
      source.fileName,
      line,
      "Marketplace must expose catalog reads only to workspace",
    );
}

function checkBoundary(root: string, file: string, options: ts.CompilerOptions, out: S.Violation[]): void {
  const source = S.parseTs(root, file);
  const marketplace = file.startsWith(`${MARKETPLACE}/`);
  function visit(node: ts.Node): void {
    const line = () => S.lineOf(source, node.getStart(source));
    if (ts.isStringLiteralLike(node) && isModuleReference(node)) {
      const target = workspaceModule(root, file, node.text, options);
      if (target && (marketplace || !target.public))
        S.add(out, "workspace/store-boundary", file, line(), "Workspace internals belong to workspace");
    }
    checkWrite(node, marketplace, source, out);
    ts.forEachChild(node, visit);
  }
  visit(source);
}

export function checkWorkspacePolicy(root: string): S.Violation[] {
  const out: S.Violation[] = [];
  const files = S.walkFiles(root, new Set([...S.CODE_EXTS, ".json"]));
  checkCatalog(root, files, out);
  const options = S.loadTsOptions(root);
  for (const file of files) {
    if (
      /^(apps|packages|plugins)\//.test(file) &&
      S.CODE_EXTS.has(path.extname(file)) &&
      !file.startsWith(`${WORKSPACE}/`)
    )
      checkBoundary(root, file, options, out);
  }
  return out;
}
