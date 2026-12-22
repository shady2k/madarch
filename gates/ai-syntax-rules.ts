import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const FORBIDDEN_TURN = new Set(["AiTurnInput", "AiTurnOutput", "AiTurnResult", "runSessionTurns"]);
const SECRET_KEY =
  /^(?:api.?key|secret|password|passwd|credential|authorization|bearer|cookie|capability|access.?token|auth.?token|refresh.?token|session.?token|mcp.?token|token)$/i;
const EMIT_CALLS = new Set(["onEvent", "emit", "emitSafe"]);
const SCHEMA_KEYS = new Set([
  "parameters",
  "properties",
  "required",
  "additionalProperties",
  "$schema",
  "anyOf",
  "inputSchema",
  "tools",
]);
export const keyText = (n: ts.Node | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : undefined;
const isTurnMember = (n: ts.Node): boolean =>
  (ts.isMethodSignature(n) || ts.isMethodDeclaration(n) || ts.isPropertyAssignment(n) || ts.isPropertySignature(n)) &&
  keyText(n.name) === "turn";
export function checkTurnBan(file: string, sf: ts.SourceFile, node: ts.Node, aiSurface: boolean, out: Violation[]) {
  const line = S.lineOf(sf, node.getStart(sf));
  if (ts.isIdentifier(node) && FORBIDDEN_TURN.has(node.text)) S.add(out, "G2/no-ai-turn", file, line, node.text);
  if (!aiSurface) return;
  if (isTurnMember(node) || (ts.isPropertyAccessExpression(node) && node.name.text === "turn"))
    S.add(out, "G2/no-ai-turn", file, line, "turn");
}
const calleeName = (e: ts.Expression) =>
  ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : "";
function checkObjSecrets(file: string, sf: ts.SourceFile, arg: ts.Expression, out: Violation[]) {
  if (!ts.isObjectLiteralExpression(arg)) return;
  for (const p of arg.properties) {
    const k = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? keyText(p.name) : undefined;
    if (k && SECRET_KEY.test(k)) S.add(out, "G2/no-secret-in-event", file, S.lineOf(sf, p.getStart(sf)), k);
  }
}
export function checkEventSecret(file: string, sf: ts.SourceFile, node: ts.Node, aiSurface: boolean, out: Violation[]) {
  if (!aiSurface || !ts.isCallExpression(node) || !EMIT_CALLS.has(calleeName(node.expression))) return;
  for (const arg of node.arguments) checkObjSecrets(file, sf, arg, out);
}
export function checkExtractor(file: string, sf: ts.SourceFile, node: ts.Node, out: Violation[]) {
  if (!file.startsWith("plugins/fill/agent/")) return;
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return;
  const key = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
  if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && SCHEMA_KEYS.has(key.text))
    S.add(out, "G2/agent-tool-schema", file, S.lineOf(sf, node.getStart(sf)), key.text);
}
