import ts from "typescript";
import { jsxAttribute, staticStrings } from "./ui-static-values.ts";

export const CARD_TAGS = new Set(["section", "div", "article"]);
const CARD_MARKER = /^record-section$|--radius-card\b|--surface-card\b|shadow-\[var\(--shadow-low\)\]/;
const CARD_RESET = /^(?:rounded-none|border-(?:0|none|transparent)|bg-(?:transparent|none))$/;

export function cardClasses(classes: readonly string[]): boolean {
  if (classes.some((name) => CARD_MARKER.test(name))) return true;
  const active = classes.filter((name) => !CARD_RESET.test(name));
  return ["rounded", "border", "bg-"].every((prefix) => active.some((name) => name.startsWith(prefix)));
}

export function jsxClasses(node: ts.JsxOpeningLikeElement, checker: ts.TypeChecker): string[] {
  const className = jsxAttribute(node, "className");
  return staticStrings(className?.initializer, checker)
    .flatMap((value) => value.split(/\s+/))
    .filter(Boolean);
}
