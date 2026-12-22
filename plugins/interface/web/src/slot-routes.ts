import type { UiPageDefaultRule, UiPageRoute } from "@madarch/contract-ui";
import type { ComposeEnv, PageEntry } from "./compose.ts";
import { selectPath } from "./binding.ts";

async function matchesDefaultRule(rule: UiPageDefaultRule, env: ComposeEnv): Promise<boolean> {
  if (!rule.when) return true;
  const { operation, input, select, exists } = rule.when;
  if (!env.operations.some((op) => op.name === operation)) return false;
  const result = await env.invoke(operation, input ?? {}, env.signal).catch(() => undefined);
  return Boolean(selectPath(result, select)) === (exists ?? true);
}

async function pickDefaultPage(pages: ReadonlyMap<string, PageEntry>, env: ComposeEnv): Promise<PageEntry | undefined> {
  const candidates = [...pages.values()]
    .filter((e) => pageAllowed(e, env.operations))
    .filter((entry) => entry.page.defaultRoute !== undefined)
    .sort((a, b) => (b.page.defaultRoute?.priority ?? 0) - (a.page.defaultRoute?.priority ?? 0));
  for (const entry of candidates) {
    if (entry.page.defaultRoute && (await matchesDefaultRule(entry.page.defaultRoute, env))) return entry;
  }
  return [...pages.values()].find((e) => pageAllowed(e, env.operations));
}

export function matchRoutePage(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[]): PageEntry | undefined {
  const prefix = parts[0];
  if (!prefix) return undefined;
  const matches = (route: UiPageRoute | undefined) =>
    route?.prefix === prefix && (route.arity === undefined || route.arity === parts.length);
  return [...pages.values()].find(({ page }) => matches(page.route));
}

async function matchRouteEntry(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[], env: ComposeEnv) {
  const [head, second] = parts;
  if (head === "page" && second) return pages.get(second);
  return head ? matchRoutePage(pages, parts) : pickDefaultPage(pages, env);
}

export const pageAllowed = (entry: PageEntry, ops: ComposeEnv["operations"]): boolean =>
  entry.page.requiresAll?.every((name) => ops.some((op) => op.name === name)) ?? true;

export async function resolveRouteEntry(
  pages: ReadonlyMap<string, PageEntry>,
  parts: readonly string[],
  env: ComposeEnv,
) {
  const entry = await matchRouteEntry(pages, parts, env);
  return entry && pageAllowed(entry, env.operations) ? entry : undefined;
}
