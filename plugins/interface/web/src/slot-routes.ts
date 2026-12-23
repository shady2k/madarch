import { hashHref, type UiComponentContext, type UiPageDefaultRule, type UiPageRoute } from "@madarch/contract-ui";
import type { ComposeEnv, PageEntry } from "./compose.ts";
import { selectPath } from "./binding.ts";

export function collectNavPages(pages: ReadonlyMap<string, PageEntry>): NonNullable<UiComponentContext["pages"]> {
  const seen = new Set<string>();
  const out: { readonly pageId: string; readonly href: string; readonly page: PageEntry["page"] }[] = [];
  for (const e of pages.values()) {
    const p = e.page.route?.prefix;
    if (p && !seen.has(p) && matchRoutePage(pages, [p]) === e) {
      seen.add(p);
      out.push({ pageId: e.pageId, href: hashHref(p), page: e.page });
    }
  }
  return out;
}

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

function matchRoutePage(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[]): PageEntry | undefined {
  const prefix = parts[0];
  if (!prefix) return undefined;
  const matches = (route: UiPageRoute | undefined) =>
    route?.prefix === prefix && (route.arity === undefined || route.arity === parts.length);
  return [...pages.values()].find(({ page }) => matches(page.route));
}

function matchLegacyObject(pages: ReadonlyMap<string, PageEntry>, opName: string, env: ComposeEnv) {
  const matches = env.operations.filter((op) => op.name === opName && Boolean(op.entityKind));
  return matches.length === 1 ? pages.get("object") : undefined;
}

function matchObjectEntry(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[], env: ComposeEnv) {
  const [head, second, third] = parts;
  if (parts.length !== 3 || !second || !third) return undefined;
  if (head === "object") return pages.get("object");
  return head === "collection" ? matchLegacyObject(pages, second, env) : undefined;
}

async function matchRouteEntry(pages: ReadonlyMap<string, PageEntry>, parts: readonly string[], env: ComposeEnv) {
  const [head, second] = parts;
  if (head === "page" && second && parts.length === 2) return pages.get(second);
  const obj = matchObjectEntry(pages, parts, env);
  if (obj || head === "object") return obj;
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
