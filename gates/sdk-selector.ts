import postcss, { type AtRule, type ChildNode, type Root as PostcssRoot, type Rule } from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";

interface SelectorIssue {
  readonly line: number;
  readonly message: string;
}

function parseSelectors(raw: string): selectorParser.Root | string {
  try {
    return selectorParser().astSync(raw);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function collectNodeIssues(node: Node, ownHook: string | undefined, foreign: Set<string>, globals: string[]): void {
  if (node.type === "class" && node.value !== ownHook) {
    foreign.add(node.value);
    return;
  }
  if (node.type === "pseudo" && node.value === ":global") {
    globals.push(":global");
    return;
  }
  if ("nodes" in node && Array.isArray(node.nodes)) {
    for (const child of node.nodes) collectNodeIssues(child, ownHook, foreign, globals);
  }
}

function leadingHasOwnHook(selector: Selector, ownHook: string | undefined): boolean {
  if (!ownHook) return false;
  for (const node of selector.nodes) {
    if (node.type === "combinator") return false;
    if (node.type === "class" && node.value === ownHook) return true;
  }
  return false;
}

export function inspectSelectorClasses(
  raw: string,
  ownHook: string | undefined,
): {
  readonly foreign: string[];
  readonly globals: string[];
  readonly parseError?: string;
} {
  const ast = parseSelectors(raw);
  if (typeof ast === "string") return { foreign: [], globals: [], parseError: ast };
  const foreign = new Set<string>();
  const globals: string[] = [];
  for (const branch of ast.nodes) collectNodeIssues(branch, ownHook, foreign, globals);
  return { foreign: [...foreign], globals };
}

function branchIssue(
  branch: Selector,
  line: number,
  ownHook: string | undefined,
  parentScoped: boolean,
): SelectorIssue | undefined {
  const foreign = new Set<string>();
  const globals: string[] = [];
  collectNodeIssues(branch, ownHook, foreign, globals);
  if (foreign.size > 0) return { line, message: `CSS selector targets foreign class .${[...foreign].join(", .")}` };
  if (globals.length > 0) return { line, message: "CSS selector escapes scope with :global" };
  if (parentScoped || leadingHasOwnHook(branch, ownHook)) return undefined;
  const label = ownHook ? `.${ownHook}` : "plugin root";
  return { line, message: `global selector "${branch.toString().trim()}" is not scoped to ${label}` };
}

function analyzeRule(
  rule: Rule,
  ownHook: string | undefined,
  parentScoped: boolean,
): {
  readonly scoped: boolean;
  readonly issues: SelectorIssue[];
} {
  const line = rule.source?.start?.line ?? 1;
  const ast = parseSelectors(rule.selector);
  if (typeof ast === "string") return { scoped: false, issues: [{ line, message: `invalid CSS selector: ${ast}` }] };
  const issues = ast.nodes.flatMap((branch) => branchIssue(branch, line, ownHook, parentScoped) ?? []);
  return { scoped: issues.length === 0, issues };
}

const isSkippedAtRule = (node: AtRule): boolean => /keyframes$/i.test(node.name);

function walkCssNodes(
  nodes: readonly ChildNode[] | undefined,
  ownHook: string | undefined,
  parentScoped: boolean,
  out: SelectorIssue[],
): void {
  for (const node of nodes ?? []) {
    if (node.type === "atrule") {
      if (!isSkippedAtRule(node)) walkCssNodes(node.nodes, ownHook, parentScoped, out);
      continue;
    }
    if (node.type !== "rule") continue;
    const { scoped, issues } = analyzeRule(node, ownHook, parentScoped);
    out.push(...issues);
    walkCssNodes(node.nodes, ownHook, scoped, out);
  }
}

export function checkStylesheet(raw: string, file: string, ownHook: string | undefined): SelectorIssue[] {
  let root: PostcssRoot;
  try {
    root = postcss.parse(raw, { from: file });
  } catch (err) {
    const line =
      typeof err === "object" && err !== null && "line" in err && typeof err.line === "number" ? err.line : 1;
    return [{ line, message: `invalid CSS syntax: ${err instanceof Error ? err.message : String(err)}` }];
  }
  const issues: SelectorIssue[] = [];
  walkCssNodes(root.nodes, ownHook, false, issues);
  return issues;
}

const unquotedStep = (c: string, i: number) => ({
  ch: c === "_" ? " " : c,
  next: i,
  quote: c === '"' || c === "'" ? c : "",
});

function stepDecode(raw: string, i: number, quote: string): { ch: string; next: number; quote: string } {
  const c = raw[i] ?? "";
  if (c === "\\" && i + 1 < raw.length) return { ch: raw[i + 1] ?? "", next: i + 1, quote };
  if (quote) return { ch: c, next: i, quote: c === quote ? "" : quote };
  return unquotedStep(c, i);
}

export function decodeTailwindSelector(raw: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < raw.length; i++) {
    const step = stepDecode(raw, i, quote);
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

export function extractArbitraryVariants(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "[" || text[i + 1] !== "&") continue;
    const end = findVariantEnd(text, i + 2);
    if (end < 0) continue;
    found.push(text.slice(i + 1, end));
    i = end;
  }
  return found;
}
