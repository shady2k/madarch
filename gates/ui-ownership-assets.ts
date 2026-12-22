import { parsers } from "prettier/plugins/postcss";
import type { ParserOptions } from "prettier";
import { domainLocale, domainOperation, domainRoute, domainType, type Ownership } from "./ui-ownership-data.ts";
export type Report = (rule: string, line: number, value: string) => void;
export const entityKey = /^(?:entityType|entityKind|prefix|data-(?:entity-type|entity-kind|prefix))$/;
export const routeKey = /^(?:route|href|data-route)$/;
export const operationKey = /^(?:operation|operationName|operationId|anyOperation|data-operation)$/;
export function checkJson(text: string, names: Ownership, report: Report): void {
  const visit = (value: unknown, key = ""): void => {
    if (domainLocale(key, names)) report("locale", 1, key);
    if (typeof value === "string" && machineValue(key, value, names)) report("metadata", 1, value);
    if (Array.isArray(value))
      value.forEach((entry: unknown) => {
        visit(entry, key);
      });
    else if (value && typeof value === "object")
      Object.entries(value).forEach(([child, entry]) => {
        visit(entry, child);
      });
  };
  visit(JSON.parse(text) as unknown);
}
function machineValue(key: string, value: string, names: Ownership): boolean {
  if (entityKey.test(key)) return domainType(value, names);
  if (routeKey.test(key)) return domainRoute(value, names);
  return operationKey.test(key) && domainOperation(value, names);
}
function cssEscape(_: string, hex: string | undefined, char: string | undefined): string {
  if (!hex) return (char ?? "").replace(/[\r\n\f]/g, "");
  const point = Number.parseInt(hex, 16);
  if (!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return "\ufffd";
  return String.fromCodePoint(point);
}
function selectorToken(text: string): string {
  return text.replace(/^(["'])(.*)\1$/, "$2").replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|(\r\n|[\s\S]))/gi, cssEscape);
}
type CssNode = {
  type?: string;
  attribute?: string;
  value?: string;
  nodes?: CssNode[];
  selector?: CssNode;
  source?: { start?: { line?: number } };
};
export async function checkCss(text: string, names: Ownership, report: Report): Promise<void> {
  const ast: CssNode = (await parsers.css.parse(text, { parser: "css" } as ParserOptions)) as CssNode;
  if (ast.type !== "css-root") throw new Error("Cannot parse CSS document");
  visitCss(ast, 1, names, report);
}
function visitCss(node: CssNode, line: number, names: Ownership, report: Report): void {
  const current = node.type === "css-rule" ? cssRuleLine(node, line) : line;
  if (node.type === "selector-attribute") checkAttribute(node, current, names, report);
  if (node.type === "css-rule") {
    if (!isSelector(node.selector)) throw new Error("Cannot parse CSS selector");
    visitCss(node.selector, current, names, report);
  }
  node.nodes?.forEach((child) => {
    visitCss(child, current, names, report);
  });
}
function checkAttribute(node: CssNode, line: number, names: Ownership, report: Report): void {
  if (!node.attribute || !node.value) return;
  const value = selectorToken(node.value);
  if (machineValue(selectorToken(node.attribute).toLowerCase(), value, names)) report("selector", line, value);
}
const isSelector = (node: CssNode | undefined): node is CssNode => node?.type === "selector-root";
const cssRuleLine = (node: CssNode, fallback: number): number => node.source?.start?.line ?? fallback;
