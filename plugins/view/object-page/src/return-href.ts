import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";

function hasPage(context: UiComponentContext, id: string): string | undefined {
  return (context.pages ?? []).find((p) => p.href === `#${id}` || p.pageId === id || p.page.route?.prefix === id)?.href;
}

function isSafeReturn(raw: string, context: UiComponentContext): boolean {
  if (!raw.startsWith("#") || raw.startsWith("#//") || /:\/\/|\\/.test(raw)) return false;
  if (raw.startsWith("#collection/")) return true;
  return Boolean(hasPage(context, raw.slice(1).split("?", 1)[0] ?? ""));
}

function collectionPageHref(context: UiComponentContext, operation: string): string | undefined {
  const pageId = record(record(record(context.props?.collections)?.[operation])?.navigation)?.pageId;
  return typeof pageId === "string" ? hasPage(context, pageId) : undefined;
}

export function returnHref(context: UiComponentContext, operation: string): string {
  const previous = new URLSearchParams(location.hash.split("?")[1]).get("return");
  if (previous && isSafeReturn(previous, context)) return previous;
  return collectionPageHref(context, operation) ?? hashHref("collection", operation);
}
