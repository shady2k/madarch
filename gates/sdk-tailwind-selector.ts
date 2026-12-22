import type { Node } from "postcss-selector-parser";
import { collectNodeIssues, nextBranchScope, parseSelectors, type ScopeState } from "./sdk-selector.ts";
import { ROOT_HOOKS } from "./ui-kit-css.ts";

export function ownRootHook(file: string): string | undefined {
  const parts = file.split("/");
  return parts.length < 3 || parts[0] !== "plugins"
    ? undefined
    : (ROOT_HOOKS[parts.slice(0, 3).join("/")] ?? (parts[1] === "ui" && parts[2] ? `ui-${parts[2]}` : undefined));
}

type VariantKind = "nesting" | "ancestor" | "self";
interface ArbitraryVariant {
  readonly raw: string;
  readonly kind: VariantKind;
}

const ANCESTOR_PREFIX_RE = /(?:^|[\s"'`:])(?:in|group|peer)-$/;
const SELF_PREFIX_RE = /(?:^|[\s"'`:])(?:has|not)-$/;

function hasNestingNode(node: Node): boolean {
  if (node.type === "nesting") return true;
  if ("nodes" in node && Array.isArray(node.nodes)) return node.nodes.some(hasNestingNode);
  return false;
}

const unquotedStep = (c: string, i: number) => ({
  ch: c === "_" ? " " : c,
  next: i,
  quote: c === '"' || c === "'" ? c : "",
});

function decodeTailwindSelector(raw: string): string {
  let [out, quote] = ["", ""];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] ?? "";
    const step =
      c === "\\" && i + 1 < raw.length
        ? { ch: raw[i + 1] ?? "", next: i + 1, quote }
        : quote
          ? { ch: c, next: i, quote: c === quote ? "" : quote }
          : unquotedStep(c, i);
    out += step.ch;
    quote = step.quote;
    i = step.next;
  }
  return out;
}

function findVariantEnd(text: string, start: number): number {
  let depth = 1;
  for (let j = start; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") j++;
    else if (c === "[") depth++;
    else if (c === "]") depth--;
    if (depth === 0) return j;
  }
  return -1;
}

function classifyBracket(text: string, i: number, end: number): ArbitraryVariant | undefined {
  const inner = text.slice(i + 1, end);
  if (inner.startsWith("&")) return { raw: inner, kind: "nesting" };
  if (text[end + 1] !== ":") return undefined;
  const before = text.slice(Math.max(0, i - 12), i);
  if (ANCESTOR_PREFIX_RE.test(before)) return { raw: inner, kind: "ancestor" };
  if (SELF_PREFIX_RE.test(before)) return { raw: inner, kind: "self" };
  const ast = parseSelectors(decodeTailwindSelector(inner));
  if (typeof ast !== "string" && ast.nodes.some(hasNestingNode)) return { raw: inner, kind: "nesting" };
  return undefined;
}

export function extractArbitraryVariants(text: string): ArbitraryVariant[] {
  const found: ArbitraryVariant[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "[") continue;
    const end = findVariantEnd(text, i + 1);
    if (end < 0) continue;
    const variant = classifyBracket(text, i, end);
    if (variant) found.push(variant);
    i = end;
  }
  return found;
}

export function checkArbitraryVariant(variant: ArbitraryVariant, ownHook: string | undefined) {
  const ast = parseSelectors(decodeTailwindSelector(variant.raw));
  if (typeof ast === "string") {
    return { foreign: [] as string[], globals: [] as string[], escaped: [] as string[], parseError: ast };
  }
  const [foreign, globals, escaped] = [new Set<string>(), [] as string[], [] as string[]];
  const parent: ScopeState = variant.kind === "nesting" ? "root" : variant.kind === "ancestor" ? "none" : "descendant";
  for (const branch of ast.nodes) {
    collectNodeIssues(branch, ownHook, foreign, globals);
    if (variant.kind !== "self" && !nextBranchScope(branch, ownHook, parent)) escaped.push(branch.toString().trim());
  }
  return { foreign: [...foreign], globals, escaped };
}

export function variantIssue(
  res: ReturnType<typeof checkArbitraryVariant>,
  raw: string,
  escapesScope: boolean,
): string | undefined {
  if (res.parseError) return `invalid selector [${raw}]`;
  if (res.foreign.length > 0) return `foreign class .${res.foreign.join(", .")}`;
  if (res.globals.length > 0 || res.escaped.length > 0 || escapesScope) {
    return `selector [${raw}] targets DOM outside plugin root`;
  }
  return undefined;
}
