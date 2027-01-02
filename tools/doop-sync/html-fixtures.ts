import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page, Route } from "playwright-core";
import { screenIdSchema } from "./screen-model.ts";

export const DEFAULT_HTML_FIXTURES_DIR = "design/doop-fixtures";

const URL_ATTRS = ["href", "src", "action", "formaction", "xlink:href"] as const;
const SCRIPT_BLOCK_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;
const SCRIPT_SELF_CLOSING_RE = /<script\b[^>]*\/\s*>/gi;
const UNCLOSED_SCRIPT_RE = /<script\b[^>]*>[\s\S]*$/gi;
const UNSAFE_SCHEME_RE = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i;
const EXTERNAL_URL_RE = /^(?:https?:|wss?:|\/\/)/i;
const ALLOWED_PROTOCOLS = new Set(["data:", "blob:", "about:"]);

export interface SanitizeStats {
  html: string;
  strippedScripts: number;
  strippedHandlers: number;
  strippedExternalLinks: number;
}

function stripScriptTags(raw: string): { html: string; count: number } {
  let count = 0;
  let html = raw.replace(SCRIPT_BLOCK_RE, () => {
    count += 1;
    return "";
  });
  html = html.replace(SCRIPT_SELF_CLOSING_RE, () => {
    count += 1;
    return "";
  });
  html = html.replace(UNCLOSED_SCRIPT_RE, () => {
    count += 1;
    return "";
  });
  return { html, count };
}

function stripElementHandlers(el: HTMLRewriterTypes.Element, counters: { handlers: number; links: number }): void {
  const toRemove: string[] = [];
  for (const [name, value] of el.attributes) {
    const lower = name.toLowerCase();
    if (lower.startsWith("on")) {
      toRemove.push(name);
      counters.handlers += 1;
      continue;
    }
    if ((URL_ATTRS as readonly string[]).includes(lower) && UNSAFE_SCHEME_RE.test(value)) {
      toRemove.push(name);
      counters.handlers += 1;
    }
  }
  for (const name of toRemove) el.removeAttribute(name);
}

function isExternalResourceLink(el: HTMLRewriterTypes.Element): boolean {
  const rel = (el.getAttribute("rel") ?? "").toLowerCase();
  const href = (el.getAttribute("href") ?? "").trim();
  return EXTERNAL_URL_RE.test(href) && /(stylesheet|preload|prefetch|modulepreload|icon|preconnect)/.test(rel);
}

function shouldStripExternalResource(el: HTMLRewriterTypes.Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "meta") return (el.getAttribute("http-equiv") ?? "").trim().toLowerCase() === "refresh";
  if (tag === "link") return isExternalResourceLink(el);
  return false;
}

/**
 * Strip `<script>` tags, inline `on*` event handlers, dangerous URL schemes,
 * `<meta http-equiv="refresh">`, and external `<link>` resource fetches from a Doop HTML snapshot.
 */
export function sanitizeDoopHtml(rawHtml: string): SanitizeStats {
  const scripts = stripScriptTags(rawHtml);
  const counters = { handlers: 0, links: 0 };
  const html = new HTMLRewriter()
    .on("meta[http-equiv], link[href]", {
      element(el) {
        if (shouldStripExternalResource(el)) {
          counters.links += 1;
          el.remove();
        }
      },
    })
    .on("*", {
      element(el) {
        stripElementHandlers(el, counters);
      },
    })
    .transform(scripts.html);
  return {
    html,
    strippedScripts: scripts.count,
    strippedHandlers: counters.handlers,
    strippedExternalLinks: counters.links,
  };
}

/** Return true if HTML still contains `<script>` tags, inline `on*` attributes, or `javascript:` URLs. */
export function findUnsafeHtmlReason(html: string): string | null {
  if (/<script\b/i.test(html)) return "contains <script> tag";
  let unsafe: string | null = null;
  new HTMLRewriter()
    .on("*", {
      element(el) {
        if (unsafe) return;
        for (const [name, value] of el.attributes) {
          const lower = name.toLowerCase();
          if (lower.startsWith("on")) {
            unsafe = `contains inline handler attribute "${name}"`;
            return;
          }
          if ((URL_ATTRS as readonly string[]).includes(lower) && UNSAFE_SCHEME_RE.test(value)) {
            unsafe = `contains unsafe URL scheme in "${name}"`;
            return;
          }
        }
      },
    })
    .transform(html);
  return unsafe;
}

export function fixtureHtmlPath(frameId: string, dir = DEFAULT_HTML_FIXTURES_DIR): string {
  const validId = screenIdSchema.parse(frameId);
  return join(dir, `${validId}.html`);
}

export function hasDoopHtmlFixture(frameId: string, dir = DEFAULT_HTML_FIXTURES_DIR): boolean {
  return existsSync(fixtureHtmlPath(frameId, dir));
}

export function loadDoopHtmlFixture(frameId: string, dir = DEFAULT_HTML_FIXTURES_DIR): string {
  const path = fixtureHtmlPath(frameId, dir);
  const html = readFileSync(path, "utf8");
  const unsafe = findUnsafeHtmlReason(html);
  if (unsafe) throw new Error(`Refusing unsafe Doop HTML fixture ${path}: ${unsafe}`);
  return html;
}

export function writeDoopHtmlFixture(
  frameId: string,
  rawHtml: string,
  dir = DEFAULT_HTML_FIXTURES_DIR,
): { path: string; bytes: number; strippedScripts: number; strippedHandlers: number; strippedExternalLinks: number } {
  const path = fixtureHtmlPath(frameId, dir);
  const sanitized = sanitizeDoopHtml(rawHtml);
  const unsafe = findUnsafeHtmlReason(sanitized.html);
  if (unsafe) throw new Error(`Sanitizer failed for ${frameId}: ${unsafe}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, sanitized.html, "utf8");
  return {
    path,
    bytes: Buffer.byteLength(sanitized.html, "utf8"),
    strippedScripts: sanitized.strippedScripts,
    strippedHandlers: sanitized.strippedHandlers,
    strippedExternalLinks: sanitized.strippedExternalLinks,
  };
}

/** Determine whether a Playwright request URL should be blocked when rendering offline Doop HTML fixtures. */
export function isBlockedExternalRequest(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return !ALLOWED_PROTOCOLS.has(parsed.protocol);
  } catch {
    return true;
  }
}

/** Abort every external network request while rendering a Doop HTML fixture in Chromium. */
export async function installOfflineRoutes(target: BrowserContext | Page): Promise<void> {
  await target.route("**/*", async (route: Route) => {
    if (isBlockedExternalRequest(route.request().url())) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
}
