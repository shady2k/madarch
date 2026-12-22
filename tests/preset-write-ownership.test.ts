import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { collectBindings, foldString, keyText, unwrap } from "../gates/entity-runtime-fold.ts";
import { loadTsOptions, walkFiles, TS_EXTS } from "../gates/scan.ts";

const root = process.cwd();
const presetRoot = path.join(root, "plugins/preset");
const graphContract = path.join(root, "packages/contracts/graph/src/index.ts");
const templateState = path.join(presetRoot, "product-management/src/state.ts");

function isGraphApply(property: ts.Symbol | undefined): boolean {
  return Boolean(
    property?.name === "apply" && property.declarations?.some((d) => d.getSourceFile().fileName === graphContract),
  );
}

function bindingName(node: ts.BindingElement): string | undefined {
  if (node.propertyName) return keyText(node.propertyName);
  return ts.isIdentifier(node.name) ? node.name.text : undefined;
}

function applyAccess(node: ts.Node, checker: ts.TypeChecker, bindings: ReturnType<typeof collectBindings>): boolean {
  if (ts.isPropertyAccessExpression(node)) return isGraphApply(checker.getSymbolAtLocation(node.name));
  if (ts.isElementAccessExpression(node)) {
    const key = foldString(node.argumentExpression, bindings);
    return (
      (key === null || key === "apply") && isGraphApply(checker.getTypeAtLocation(node.expression).getProperty("apply"))
    );
  }
  return (
    ts.isBindingElement(node) &&
    bindingName(node) === "apply" &&
    isGraphApply(checker.getTypeAtLocation(node.parent).getProperty("apply"))
  );
}

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const prop = object.properties.find((p) => p.name && keyText(p.name) === name);
  return prop && ts.isPropertyAssignment(prop) ? unwrap(prop.initializer) : undefined;
}

function literal(node: ts.Expression | undefined, text: string): boolean {
  return node !== undefined && ts.isStringLiteral(node) && node.text === text;
}

function templateNode(value: ts.Expression | undefined): boolean {
  if (!value || !ts.isObjectLiteralExpression(value)) return false;
  const last = value.properties.at(-1);
  return (
    last !== undefined &&
    ts.isPropertyAssignment(last) &&
    keyText(last.name) === "entityType" &&
    literal(unwrap(last.initializer), "workspace.template")
  );
}

function ownedStateChange(expr: ts.Expression): boolean {
  const item = unwrap(expr);
  return (
    ts.isObjectLiteralExpression(item) &&
    item.properties.length === 2 &&
    literal(property(item, "kind"), "node") &&
    templateNode(property(item, "value"))
  );
}

function allowedTemplateWrite(node: ts.Node): boolean {
  if (node.getSourceFile().fileName !== templateState || !ts.isCallExpression(node.parent)) return false;
  const call = node.parent;
  const changes = call.arguments[2];
  return (
    call.expression === node &&
    changes !== undefined &&
    ts.isArrayLiteralExpression(changes) &&
    changes.elements.length === 1 &&
    changes.elements.every(ownedStateChange)
  );
}

function violations(files: readonly string[], fixture?: { file: string; code: string }): string[] {
  const options = loadTsOptions(root);
  const host = ts.createCompilerHost(options);
  const get = host.getSourceFile.bind(host);
  host.getSourceFile = (file, version, ...args) =>
    file === fixture?.file ? ts.createSourceFile(file, fixture.code, version, true) : get(file, version, ...args);
  const program = ts.createProgram({ rootNames: [...files], options, host });
  const checker = program.getTypeChecker();
  const hits: string[] = [];
  for (const file of files) {
    const sf = program.getSourceFile(file);
    assert.ok(sf, `Missing source: ${file}`);
    const bindings = collectBindings(sf);
    const visit = (node: ts.Node): void => {
      const viaOperation =
        ts.isCallExpression(node) && node.arguments[0] && foldString(node.arguments[0], bindings) === "graph.apply";
      if (viaOperation || (applyAccess(node, checker, bindings) && !allowedTemplateWrite(node)))
        hits.push(`${path.relative(root, file)}:${String(sf.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
}

void test("presets write foreign facts only through owner operations", () => {
  const files = walkFiles(presetRoot, TS_EXTS).map((file) => path.join(presetRoot, file));
  assert.deepEqual(violations(files), []);
});

void test("preset ownership gate catches direct, bracket and aliased graph writes", () => {
  const file = path.join(presetRoot, "dev-workspace/src/negative.ts");
  const code = [
    'import type { Graph } from "@madarch/contract-graph";',
    "declare const backend: Graph, invoke: (name: string) => void;",
    "backend.apply;",
    'backend["app" + "ly"];',
    "const { apply: write } = backend;",
    'invoke("graph." + "apply");',
    "backend.read;",
  ].join("\n");
  assert.deepEqual(
    violations([file], { file, code }),
    [3, 4, 5, 6].map((line) => `${path.relative(root, file)}:${String(line)}`),
  );
});

void test("product template exception rejects a foreign node and an edge", () => {
  const code = [
    'import type { Graph } from "@madarch/contract-graph";',
    'declare const backend: Graph, scope: Parameters<Graph["apply"]>[0], signal: AbortSignal;',
    'backend.apply(scope, "1", [{ kind: "node", value: { id: "t", entityType: "workspace.template" } }], signal);',
    'backend.apply(scope, "2", [{ kind: "node", value: { id: "t", entityType: "task" } }], signal);',
    'backend.apply(scope, "3", [{ kind: "edge", value: { id: "t", entityType: "workspace.template" } }], signal);',
  ].join("\n");
  assert.deepEqual(
    violations([templateState], { file: templateState, code }),
    [4, 5].map((line) => `${path.relative(root, templateState)}:${String(line)}`),
  );
});
