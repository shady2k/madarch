import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const UI_LAYER_RE = /^(packages\/contracts\/ui\/src|plugins\/(page|ui|nav)\/[^/]+\/src|plugins\/interface\/web\/src)\//;
const ENTITY_SRC_RE = /^plugins\/entity\/[^/]+\/src\//;
const FORBIDDEN_SUFFIXES = new Set([".list", ".schema", ".get"]);
const LEGACY_OP_RE = /\.(list|schema|get)$/;
const FORBIDDEN_IDENTIFIERS = new Set(["hasSchemaAndDetail"]);
const SCHEMA_OP_ALLOWLIST = new Set(["packages/contracts/ui/src/object.ts", "plugins/page/object/src/model.ts"]);
const NON_GRAPH_OPS_ALLOWLIST = new Set([
  "events.list",
  "connections.list",
  "workspace.list",
  "marketplace.list",
  "automation.rule.list",
  "automation.run.list",
  "auth.tokens.list",
  "ai.settings.presets.list",
  "ai.settings.policy.get",
]);

function isUiLayerFile(rel: string): boolean {
  return UI_LAYER_RE.test(rel) && S.CODE_EXTS.has(path.extname(rel));
}

function isEntitySrcFile(rel: string): boolean {
  return ENTITY_SRC_RE.test(rel) && S.CODE_EXTS.has(path.extname(rel));
}

function scriptKindFor(file: string): ts.ScriptKind {
  return file.endsWith(".tsx") || file.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function literalText(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

function isForbiddenOp(text: string): boolean {
  return LEGACY_OP_RE.test(text) && !NON_GRAPH_OPS_ALLOWLIST.has(text);
}

function legacyOpTarget(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  const text = literalText(node);
  if (text) return isForbiddenOp(text) ? text : undefined;
  if (!ts.isTemplateExpression(node)) return undefined;
  const tail = node.templateSpans.at(-1)?.literal.text ?? "";
  return LEGACY_OP_RE.test(tail) ? `...${tail}` : undefined;
}

function isInvokeCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || node.arguments.length < 1) return false;
  if (ts.isIdentifier(node.expression)) return node.expression.text === "invoke";
  return ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "invoke";
}

function endsWithSuffix(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (node.expression.name.text !== "endsWith" || node.arguments.length !== 1) return undefined;
  const text = literalText(node.arguments[0]);
  return text && FORBIDDEN_SUFFIXES.has(text) ? text : undefined;
}

function checkInvokeLegacyOp(node: ts.Node, sf: ts.SourceFile, rel: string, out: Violation[]): boolean {
  if (!isInvokeCall(node)) return false;
  const target = legacyOpTarget(node.arguments[0]);
  if (!target) return false;
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  S.add(
    out,
    "ui-graph-layer/no-legacy-invoke",
    rel,
    line,
    `legacy operation invocation "${target}"; use graph.types / graph.search / graph.show / graph.write`,
  );
  return true;
}

function checkUiNode(node: ts.Node, sf: ts.SourceFile, rel: string, out: Violation[]): void {
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const suffix = endsWithSuffix(node);
  if (suffix) {
    S.add(
      out,
      "ui-graph-layer/no-legacy-op-suffix",
      rel,
      line,
      `avoid .endsWith("${suffix}") in UI/web layer; use entityType / graph.types / graph.search / graph.show`,
    );
    return;
  }
  if (ts.isIdentifier(node) && FORBIDDEN_IDENTIFIERS.has(node.text)) {
    S.add(
      out,
      "ui-graph-layer/no-legacy-schema-detail",
      rel,
      line,
      `forbidden identifier "${node.text}" in UI/web layer; registered entities use graph.types and graph.show`,
    );
    return;
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === "schemaOperation" && !SCHEMA_OP_ALLOWLIST.has(rel)) {
    S.add(
      out,
      "ui-graph-layer/no-schema-operation",
      rel,
      line,
      "avoid accessing .schemaOperation in UI/web layer; use graph.types with entityType",
    );
  }
}

function checkRequiresAll(node: ts.Node, sf: ts.SourceFile, rel: string, out: Violation[]): void {
  if (!ts.isPropertyAssignment(node) || node.name.getText(sf) !== "requiresAll") return;
  if (!ts.isArrayLiteralExpression(node.initializer)) return;
  for (const elem of node.initializer.elements) {
    const text = literalText(elem);
    if (!text || !LEGACY_OP_RE.test(text) || NON_GRAPH_OPS_ALLOWLIST.has(text)) continue;
    const line = sf.getLineAndCharacterOfPosition(elem.getStart(sf)).line + 1;
    S.add(
      out,
      "ui-graph-layer/no-legacy-requires-all",
      rel,
      line,
      `legacy operation "${text}" in requiresAll; use graph.types / graph.search / graph.show`,
    );
  }
}

function scanSource(rel: string, content: string, uiMode: boolean, out: Violation[]): void {
  const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest, true, scriptKindFor(rel));
  const visit = (node: ts.Node): void => {
    if (uiMode) checkUiNode(node, sf, rel, out);
    checkInvokeLegacyOp(node, sf, rel, out);
    checkRequiresAll(node, sf, rel, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function checkUiGraphLayer(root: string): Violation[] {
  const out: Violation[] = [];
  for (const rel of S.walkFiles(root, S.CODE_EXTS)) {
    const uiMode = isUiLayerFile(rel);
    if (!uiMode && !isEntitySrcFile(rel)) continue;
    scanSource(rel, fs.readFileSync(path.join(root, rel), "utf8"), uiMode, out);
  }
  return out;
}
