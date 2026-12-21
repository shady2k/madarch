import { assertNoControlChars, assertSafeRelativePath, assertSafeRevision } from "./security.ts";
import type { SnapshotComponent } from "./types.ts";

const ATTR_RE = /\b(data-doop-(?:id|name|revision|source-path|description))\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const META_TAG_RE = /<meta\b([^>]*)>/gi;
const META_ATTR_RE = /\b(name|content)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function stripScriptBlocks(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let pos = 0;
  while (pos < html.length) {
    const start = lower.indexOf("<script", pos);
    if (start === -1) return out + html.slice(pos);
    out += html.slice(pos, start);
    const close = lower.indexOf("</script", start);
    if (close === -1) return out;
    const end = lower.indexOf(">", close);
    if (end === -1) return out;
    pos = end + 1;
  }
  return out;
}

function readTagAttrs(rawAttrs: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of rawAttrs.matchAll(META_ATTR_RE)) {
    const key = (m[1] ?? "").toLowerCase();
    attrs.set(key, m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function readMetaTag(rawAttrs: string, out: Map<string, string>): void {
  const attrs = readTagAttrs(rawAttrs);
  const name = (attrs.get("name") ?? "").toLowerCase();
  const content = attrs.get("content");
  if (name.startsWith("doop:") && content !== undefined) out.set(name.slice(5), content);
}

function collectHtmlMeta(safeHtml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const tag of safeHtml.matchAll(META_TAG_RE)) readMetaTag(tag[1] ?? "", out);
  for (const m of safeHtml.matchAll(ATTR_RE)) {
    const key = (m[1] ?? "").toLowerCase().slice("data-doop-".length);
    if (!out.has(key)) out.set(key, m[2] ?? m[3] ?? "");
  }
  return out;
}

function optionalMetaPath(meta: ReadonlyMap<string, string>, label: string): string | null {
  const rawPath = meta.get("source-path");
  return rawPath === undefined ? null : assertSafeRelativePath(rawPath, `${label}.sourcePath`);
}

function optionalMetaRevision(meta: ReadonlyMap<string, string>, label: string): string | number | null | undefined {
  const rawRev = meta.get("revision");
  return rawRev === undefined ? undefined : assertSafeRevision(rawRev, `${label}.revision`);
}

export function parsePullHtmlMetadata(html: string, label: string): SnapshotComponent | null {
  const meta = collectHtmlMeta(stripScriptBlocks(html));
  const id = meta.get("id")?.trim();
  const name = meta.get("name")?.trim();
  if (!id || !name) return null;
  const description = meta.get("description") ?? null;
  if (description !== null) assertNoControlChars(description, `${label}.description`, true);
  return {
    id: assertNoControlChars(id, `${label}.id`),
    name: assertNoControlChars(name, `${label}.name`),
    description,
    sourcePath: optionalMetaPath(meta, label),
    revision: optionalMetaRevision(meta, label),
  };
}
