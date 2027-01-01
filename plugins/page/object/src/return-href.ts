import { hashHref, resolveObjectBinding, type UiComponentContext } from "@madarch/contract-ui";

function hasUnsafeChars(raw: string): boolean {
  if (raw.includes("\\") || raw.includes("://")) return true;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function decodeSegment(segment: string): string | undefined {
  if (!segment) return undefined;
  try {
    const decoded = decodeURIComponent(segment);
    return !decoded || decoded.includes("/") || decoded.includes("\\") ? undefined : decoded;
  } catch {
    return undefined;
  }
}

function decodeParts(pathPart: string): readonly string[] | undefined {
  if (!pathPart.startsWith("#") || pathPart.startsWith("#//")) return undefined;
  const parts: string[] = [];
  for (const segment of pathPart.slice(1).split("/")) {
    const decoded = decodeSegment(segment);
    if (!decoded) return undefined;
    parts.push(decoded);
  }
  return parts;
}

function isObjectRoute(parts: readonly string[], context: UiComponentContext): boolean {
  const [, kind, id] = parts;
  return parts.length === 3 && Boolean(kind && id && resolveObjectBinding(context.operations, kind));
}

function matchesRouter(parts: readonly string[], context: UiComponentContext): boolean {
  const pages = context.pages ?? [];
  const [head, second] = parts;
  if (!head) return false;
  if (head === "page") return parts.length === 2 && pages.some((p) => p.pageId === second);
  if (head === "object") return isObjectRoute(parts, context);
  return pages.some((p) => p.page.route?.prefix === head);
}

function isSafeReturnHref(raw: string, context: UiComponentContext): boolean {
  if (!raw || hasUnsafeChars(raw)) return false;
  const qIdx = raw.indexOf("?");
  const parts = decodeParts(qIdx === -1 ? raw : raw.slice(0, qIdx));
  return parts ? matchesRouter(parts, context) : false;
}

export function returnHref(context: UiComponentContext, listHref?: string): string {
  const hash = typeof location === "undefined" ? "" : location.hash;
  const qIdx = hash.indexOf("?");
  const previous = qIdx === -1 ? null : new URLSearchParams(hash.slice(qIdx + 1)).get("return");
  if (previous && isSafeReturnHref(previous, context)) return previous;
  if (listHref) return listHref;
  const catalog = (context.pages ?? []).find((p) => p.pageId === "catalog");
  return catalog ? catalog.href : hashHref("");
}
