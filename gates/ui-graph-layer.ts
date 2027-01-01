import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const UI_LAYER_RE = /^(packages\/contracts\/ui\/src|plugins\/(page|ui|nav)\/[^/]+\/src|plugins\/interface\/web\/src)\//;
const FORBIDDEN_SUFFIXES = new Set([".list", ".schema", ".get"]);
const FORBIDDEN_IDENTIFIERS = new Set(["hasSchemaAndDetail"]);
const SCHEMA_OP_ALLOWLIST = new Set(["packages/contracts/ui/src/object.ts", "plugins/page/object/src/model.ts"]);

function isUiLayerFile(rel: string): boolean {
  return UI_LAYER_RE.test(rel) && S.CODE_EXTS.has(path.extname(rel));
}

function scriptKindFor(file: string): ts.ScriptKind {
  return file.endsWith(".tsx") || file.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function literalText(node: ts.Node | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

function endsWithSuffix(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  if (node.expression.name.text !== "endsWith" || node.arguments.length !== 1) return undefined;
  const text = literalText(node.arguments[0]);
  return text && FORBIDDEN_SUFFIXES.has(text) ? text : undefined;
}

function checkNode(node: ts.Node, sf: ts.SourceFile, rel: string, out: Violation[]): void {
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

function scanSource(rel: string, content: string, out: Violation[]): void {
  const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest, true, scriptKindFor(rel));
  const visit = (node: ts.Node): void => {
    checkNode(node, sf, rel, out);
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export function checkUiGraphLayer(root: string): Violation[] {
  const out: Violation[] = [];
  for (const rel of S.walkFiles(root, S.CODE_EXTS)) {
    if (!isUiLayerFile(rel)) continue;
    scanSource(rel, fs.readFileSync(path.join(root, rel), "utf8"), out);
  }
  return out;
}
