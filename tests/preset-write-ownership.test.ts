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

type Bindings = ReturnType<typeof collectBindings>;
const fromGraph = (d: ts.Declaration | undefined) => d?.getSourceFile().fileName === graphContract;
function isGraphApply(property: ts.Symbol | undefined, at: ts.Node, checker: ts.TypeChecker): boolean {
  if (!property || property.name !== "apply") return false;
  return (
    property.declarations?.some(fromGraph) ||
    checker
      .getTypeOfSymbolAtLocation(property, at)
      .getCallSignatures()
      .some((s) => fromGraph(s.declaration))
  );
}
function bindingName(node: ts.BindingElement, bindings: Bindings): string | null | undefined {
  const name = node.propertyName;
  if (name && ts.isComputedPropertyName(name)) return foldString(name.expression, bindings);
  return name ? keyText(name) : ts.isIdentifier(node.name) ? node.name.text : undefined;
}
const maybeApply = (key: string | null | undefined) => key === null || key === "apply";
function applyAccess(node: ts.Node, checker: ts.TypeChecker, bindings: Bindings): boolean {
  const hasApply = (at: ts.Node) => isGraphApply(checker.getTypeAtLocation(at).getProperty("apply"), at, checker);
  if (ts.isPropertyAccessExpression(node)) return isGraphApply(checker.getSymbolAtLocation(node.name), node, checker);
  if (ts.isElementAccessExpression(node))
    return maybeApply(foldString(node.argumentExpression, bindings)) && hasApply(node.expression);
  return ts.isBindingElement(node) && maybeApply(bindingName(node, bindings)) && hasApply(node.parent);
}

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const prop = object.properties.find((p) => p.name && keyText(p.name) === name);
  return prop && ts.isPropertyAssignment(prop) ? unwrap(prop.initializer) : undefined;
}

function literal(node: ts.Expression | undefined, text: string): boolean {
  return node !== undefined && ts.isStringLiteral(node) && node.text === text;
}

function constantValue(node: ts.Identifier, checker: ts.TypeChecker): ts.Expression | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  const decl = (symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)
    ?.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl)) return undefined;
  return decl.parent.flags & ts.NodeFlags.Const ? decl.initializer && unwrap(decl.initializer) : undefined;
}
function fixedId(node: ts.Expression | undefined, checker: ts.TypeChecker): boolean {
  return literal(node && ts.isIdentifier(node) ? constantValue(node, checker) : node, "sys:workspace-template");
}
function templateNode(value: ts.Expression | undefined, checker: ts.TypeChecker): boolean {
  if (!value || !ts.isObjectLiteralExpression(value)) return false;
  const tail = ts.factory.createObjectLiteralExpression(value.properties.slice(-2));
  return fixedId(property(tail, "id"), checker) && literal(property(tail, "entityType"), "workspace.template");
}

function ownedStateChange(expr: ts.Expression, checker: ts.TypeChecker): boolean {
  const item = unwrap(expr);
  return (
    ts.isObjectLiteralExpression(item) &&
    item.properties.length === 2 &&
    literal(property(item, "kind"), "node") &&
    templateNode(property(item, "value"), checker)
  );
}

function allowedTemplateWrite(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (node.getSourceFile().fileName !== templateState || !ts.isCallExpression(node.parent)) return false;
  const call = node.parent;
  const changes = call.arguments[2];
  return (
    call.expression === node &&
    changes !== undefined &&
    ts.isArrayLiteralExpression(changes) &&
    changes.elements.length === 1 &&
    changes.elements.every((e) => ownedStateChange(e, checker))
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
  const hits = new Set<string>();
  for (const file of files) {
    const sf = program.getSourceFile(file);
    assert.ok(sf, `Missing source: ${file}`);
    const bindings = collectBindings(sf);
    const visit = (node: ts.Node): void => {
      const viaOperation = foldString(node, bindings) === "graph.apply";
      if (viaOperation || (applyAccess(node, checker, bindings) && !allowedTemplateWrite(node, checker)))
        hits.add(`${path.relative(root, file)}:${String(sf.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return [...hits];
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
    "function dispatch(_seed: unknown, _op: string) {}",
    'dispatch({}, "graph.apply");',
    'const payload = { op: "graph.apply" };',
    'const { ["app" + "ly"]: a } = backend;',
    'const k = "apply"; const { [k]: b } = backend;',
    "declare const unknownKey: keyof Graph; const { [unknownKey]: c } = backend;",
    'interface Writer { apply: Graph["apply"] }; const w: Writer = backend;',
    "w.apply;",
    'w["apply"];',
    "const { apply: d } = w;",
  ].join("\n");
  assert.deepEqual(
    violations([file], { file, code }),
    [3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 16, 17].map((line) => `${path.relative(root, file)}:${String(line)}`),
  );
});

void test("product template exception rejects a foreign node and an edge", () => {
  const code = [
    'import type { Graph } from "@madarch/contract-graph";',
    'declare const backend: Graph, scope: Parameters<Graph["apply"]>[0], signal: AbortSignal;',
    'backend.apply(scope, "1", [{ kind: "node", value: { id: "sys:workspace-template", entityType: "workspace.template" } }], signal);',
    'backend.apply(scope, "2", [{ kind: "node", value: { id: "t", entityType: "task" } }], signal);',
    'backend.apply(scope, "4", [{ kind: "node", value: { id: "tsk-1", entityType: "workspace.template" } }], signal);',
    'backend.apply(scope, "3", [{ kind: "edge", value: { id: "t", entityType: "workspace.template" } }], signal);',
    'const wrong = "tsk-1" as "sys:workspace-template";',
    'backend.apply(scope, "5", [{ kind: "node", value: { id: wrong, entityType: "workspace.template" } }], signal);',
  ].join("\n");
  assert.deepEqual(
    violations([templateState], { file: templateState, code }),
    [4, 5, 6, 8].map((line) => `${path.relative(root, templateState)}:${String(line)}`),
  );
});
