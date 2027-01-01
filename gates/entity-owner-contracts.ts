import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, lineOf, loadTsOptions, readJson, TS_EXTS, walkFiles, type JsonValue, type Violation } from "./scan.ts";

const RULE = "entity/required-owner-contract";
const VERSION = "1.0.0";
type Manifest = { readonly id?: string; readonly requires?: JsonValue; readonly provides?: JsonValue };

function declares(refs: JsonValue | undefined, name: string): boolean {
  return (
    Array.isArray(refs) &&
    refs.some((ref: JsonValue | undefined) => {
      if (!ref || typeof ref !== "object") return false;
      return "name" in ref && ref.name === name && "version" in ref && ref.version === VERSION;
    })
  );
}

function fieldType(checker: ts.TypeChecker, type: ts.Type, name: string, node: ts.Node) {
  const field = type.getProperty(name);
  return field && checker.getTypeOfSymbolAtLocation(field, node);
}

function checkEdge(
  node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
  ctx: {
    checker: ts.TypeChecker;
    source: ts.SourceFile;
    file: string;
    dir: string;
    manifests: ReadonlyMap<string, Manifest>;
    out: Violation[];
  },
) {
  const { checker, source, file, dir, manifests, out } = ctx;
  const edge = checker.getTypeAtLocation(ts.isPropertyAssignment(node) ? node.initializer : node.name);
  const optional = fieldType(checker, edge, "optional", node);
  if (optional && checker.typeToString(optional) === "true") return;
  const target = fieldType(checker, edge, "target", node);
  const report = (message: string) => {
    add(out, RULE, file, lineOf(source, node.getStart(source)), message);
  };
  if (!target?.isStringLiteral()) {
    report("Required keyEdge must have a statically known target");
    return;
  }
  checkDeclarations(target.value, dir, manifests, report);
}

function checkDeclarations(
  target: string,
  dir: string,
  manifests: ReadonlyMap<string, Manifest>,
  report: (message: string) => void,
) {
  const name = `entity.${target}`;
  if (!declares(manifests.get(dir)?.requires, name)) report(`Missing madarch.requires ${name}@${VERSION}`);
  const owner = [...manifests.values()].find(({ id }) => id === target);
  if (!declares(owner?.provides, name)) report(`Owner ${target} is missing madarch.provides ${name}@${VERSION}`);
}

export function checkEntityOwnerContracts(root: string): Violation[] {
  const files = walkFiles(root, TS_EXTS).filter((file) => file.startsWith("plugins/entity/"));
  const manifests = new Map<string, Manifest>();
  const entityDir = path.join(root, "plugins/entity");
  if (!fs.existsSync(entityDir)) return [];
  for (const entry of fs.readdirSync(entityDir)) {
    const dir = `plugins/entity/${entry}`;
    const manifest = path.join(root, dir, "package.json");
    if (fs.existsSync(manifest)) manifests.set(dir, (readJson(manifest)["madarch"] ?? {}) as Manifest);
  }
  const program = ts.createProgram(
    files.map((file) => path.join(root, file)),
    loadTsOptions(root),
  );
  const checker = program.getTypeChecker();
  const out: Violation[] = [];
  for (const file of files) {
    const source = program.getSourceFile(path.join(root, file));
    if (!source) continue;
    const dir = file.split("/").slice(0, 3).join("/");
    function visit(node: ts.Node) {
      if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        node.name.text === "keyEdge"
      ) {
        if (source) checkEdge(node, { checker, source, file, dir, manifests, out });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return out;
}
