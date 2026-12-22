import { assertNoControlChars, assertSafeRelativePath, assertSafeRevision } from "./security.ts";
import type { SnapshotComponent } from "./types.ts";

const DATA_KEYS = ["id", "name", "revision", "source-path", "description"] as const;
const DATA_SELECTOR = DATA_KEYS.map((key) => `[data-doop-${key}]`).join(", ");

function collectMetaTag(el: HTMLRewriterTypes.Element, metaTags: Map<string, string>, label: string): void {
  const name = (el.getAttribute("name") ?? "").trim().toLowerCase();
  const content = el.getAttribute("content");
  if (!name.startsWith("doop:") || content === null) return;
  const key = name.slice(5);
  const existing = metaTags.get(key);
  if (existing !== undefined && existing !== content) {
    throw new Error(`Conflicting meta "doop:${key}" in ${label}`);
  }
  metaTags.set(key, content);
}

function collectDataAttrs(el: HTMLRewriterTypes.Element, dataAttrs: Map<string, string>): void {
  for (const key of DATA_KEYS) {
    if (dataAttrs.has(key)) continue;
    const value = el.getAttribute(`data-doop-${key}`);
    if (value !== null) dataAttrs.set(key, value);
  }
}

function mergeMeta(metaTags: ReadonlyMap<string, string>, dataAttrs: ReadonlyMap<string, string>): Map<string, string> {
  const merged = new Map<string, string>(dataAttrs);
  for (const [key, value] of metaTags) merged.set(key, value);
  return merged;
}

function collectHtmlMeta(html: string, label: string): Map<string, string> {
  const metaTags = new Map<string, string>();
  const dataAttrs = new Map<string, string>();
  let inertDepth = 0;
  new HTMLRewriter()
    .on("template, noscript", {
      element(el) {
        inertDepth += 1;
        el.onEndTag(() => {
          inertDepth = Math.max(0, inertDepth - 1);
        });
      },
    })
    .on("meta[name]", {
      element(el) {
        if (inertDepth === 0) collectMetaTag(el, metaTags, label);
      },
    })
    .on(DATA_SELECTOR, {
      element(el) {
        if (inertDepth === 0) collectDataAttrs(el, dataAttrs);
      },
    })
    .transform(html);
  return mergeMeta(metaTags, dataAttrs);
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
  const meta = collectHtmlMeta(html, label);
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
