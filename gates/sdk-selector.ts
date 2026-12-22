import postcss, { type AtRule, type ChildNode, type Root as PostcssRoot, type Rule } from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";

export type ScopeState = "none" | "root" | "descendant";
interface SelectorIssue {
  readonly line: number;
  readonly message: string;
}

const SIBLING_COMBINATORS = new Set(["+", "~"]);

export function parseSelectors(raw: string): selectorParser.Root | string {
  try {
    return selectorParser().astSync(raw);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function collectChildNodes(node: Node, ownHook: string | undefined, foreign: Set<string>, globals: string[]): void {
  if (!("nodes" in node) || !Array.isArray(node.nodes)) return;
  for (const child of node.nodes) collectNodeIssues(child, ownHook, foreign, globals);
}

export function collectNodeIssues(
  node: Node,
  ownHook: string | undefined,
  foreign: Set<string>,
  globals: string[],
): void {
  if (node.type === "class" && node.value !== ownHook) {
    foreign.add(node.value);
    return;
  }
  if (node.type === "pseudo" && (node.value === ":global" || node.value === ":root")) {
    globals.push(node.value);
    return;
  }
  collectChildNodes(node, ownHook, foreign, globals);
}

function scopeAfterCombinator(combinator: string, parent: ScopeState): ScopeState | undefined {
  if (!SIBLING_COMBINATORS.has(combinator.trim())) return "descendant";
  return parent === "descendant" ? "descendant" : undefined;
}

function leadingScope(selector: Selector, ownHook: string | undefined): ScopeState | undefined {
  if (!ownHook) return undefined;
  let matched = false;
  for (const node of selector.nodes) {
    if (node.type === "class" && node.value === ownHook) matched = true;
    else if (node.type === "combinator") return matched ? scopeAfterCombinator(node.value, "none") : undefined;
  }
  return matched ? "root" : undefined;
}

function nestedScope(selector: Selector, parent: ScopeState): ScopeState | undefined {
  const nodes = selector.nodes.filter((n) => n.type !== "comment");
  const first = nodes[0];
  if (!first) return undefined;
  const nestIdx = nodes.findIndex((n) => n.type === "nesting");
  if (nestIdx < 0) {
    return first.type === "combinator" ? scopeAfterCombinator(first.value, parent) : "descendant";
  }
  if (nestIdx > 0) return undefined;
  const comb = nodes.slice(nestIdx + 1).find((n) => n.type === "combinator");
  return comb ? scopeAfterCombinator(comb.value, parent) : parent;
}

export function nextBranchScope(
  branch: Selector,
  ownHook: string | undefined,
  parent: ScopeState,
): ScopeState | undefined {
  return parent === "none" ? leadingScope(branch, ownHook) : nestedScope(branch, parent);
}

export function inspectSelectorClasses(raw: string, ownHook: string | undefined) {
  const ast = parseSelectors(raw);
  if (typeof ast === "string") return { foreign: [] as string[], globals: [] as string[], parseError: ast };
  const [foreign, globals] = [new Set<string>(), [] as string[]];
  for (const branch of ast.nodes) collectNodeIssues(branch, ownHook, foreign, globals);
  return { foreign: [...foreign], globals };
}

function branchIssue(
  branch: Selector,
  line: number,
  ownHook: string | undefined,
  parent: ScopeState,
): { readonly scope?: ScopeState; readonly issue?: SelectorIssue } {
  const [foreign, globals] = [new Set<string>(), [] as string[]];
  collectNodeIssues(branch, ownHook, foreign, globals);
  if (foreign.size > 0) {
    return { issue: { line, message: `CSS selector targets foreign class .${[...foreign].join(", .")}` } };
  }
  if (globals.length > 0) {
    return { issue: { line, message: `CSS selector escapes scope with ${globals.join(", ")}` } };
  }
  const scope = nextBranchScope(branch, ownHook, parent);
  if (scope) return { scope };
  const label = ownHook ? `.${ownHook}` : "plugin root";
  return { issue: { line, message: `selector "${branch.toString().trim()}" escapes ${label} boundary` } };
}

function analyzeRule(rule: Rule, ownHook: string | undefined, parent: ScopeState) {
  const line = rule.source?.start?.line ?? 1;
  const ast = parseSelectors(rule.selector);
  if (typeof ast === "string") {
    return { scope: "none" as ScopeState, issues: [{ line, message: `invalid CSS selector: ${ast}` }] };
  }
  const results = ast.nodes.map((branch) => branchIssue(branch, line, ownHook, parent));
  const issues = results.flatMap((r) => r.issue ?? []);
  const scope: ScopeState =
    issues.length > 0 ? "none" : results.some((r) => r.scope === "root") ? "root" : "descendant";
  return { scope, issues };
}

const isSkippedAtRule = (node: AtRule): boolean => /keyframes$/i.test(node.name);

function walkCssNodes(
  nodes: readonly ChildNode[] | undefined,
  ownHook: string | undefined,
  parent: ScopeState,
  out: SelectorIssue[],
): void {
  for (const node of nodes ?? []) {
    if (node.type === "atrule") {
      if (!isSkippedAtRule(node)) walkCssNodes(node.nodes, ownHook, parent, out);
      continue;
    }
    if (node.type !== "rule") continue;
    const { scope, issues } = analyzeRule(node, ownHook, parent);
    out.push(...issues);
    walkCssNodes(node.nodes, ownHook, scope, out);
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
  walkCssNodes(root.nodes, ownHook, "none", issues);
  return issues;
}
