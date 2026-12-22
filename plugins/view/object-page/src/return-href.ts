import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";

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

const isRegisteredCollection = (context: UiComponentContext, opName?: string): boolean =>
  Boolean(opName && context.operations.some((op) => Boolean(op.collection) && op.name === opName));

const routeMatches = (route: { prefix: string; arity?: number } | undefined, head: string, len: number): boolean =>
  route?.prefix === head && (route.arity === undefined || route.arity === len);

function isValidCollectionRoute(parts: readonly string[], context: UiComponentContext): boolean {
  return (parts.length === 2 || parts.length === 3) && isRegisteredCollection(context, parts[1]);
}

function matchesRouter(parts: readonly string[], context: UiComponentContext): boolean {
  const pages = context.pages ?? [];
  const [head, second] = parts;
  if (!head) return false;
  if (head === "page") return parts.length === 2 && pages.some((p) => p.pageId === second);
  if (!pages.some((p) => routeMatches(p.page.route, head, parts.length))) return false;
  return head !== "collection" || isValidCollectionRoute(parts, context);
}

function isSafeReturn(raw: string, context: UiComponentContext): boolean {
  if (!raw || hasUnsafeChars(raw)) return false;
  const qIdx = raw.indexOf("?");
  const parts = decodeParts(qIdx === -1 ? raw : raw.slice(0, qIdx));
  return parts ? matchesRouter(parts, context) : false;
}

function collectionPageHref(context: UiComponentContext, operation: string): string | undefined {
  const pageId = record(record(record(context.props?.collections)?.[operation])?.navigation)?.pageId;
  return typeof pageId === "string" ? (context.pages ?? []).find((p) => p.pageId === pageId)?.href : undefined;
}

export function returnHref(context: UiComponentContext, operation: string): string {
  const qIdx = location.hash.indexOf("?");
  const previous = qIdx === -1 ? null : new URLSearchParams(location.hash.slice(qIdx + 1)).get("return");
  if (previous && isSafeReturn(previous, context)) return previous;
  return collectionPageHref(context, operation) ?? hashHref("collection", operation);
}
