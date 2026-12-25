import { colorTheme } from "@madarch/contract-ui";
import type { UiInspection } from "@madarch/contract-ui";
import { t } from "./messages.ts";

function formatProp(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  return JSON.stringify(value);
}

function parseProps(raw: string): [string, string][] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [key, formatProp(value)]);
  } catch {
    return [];
  }
}

export function formatProps(raw: string): string {
  const entries = parseProps(raw);
  return entries.length ? entries.map(([key, value]) => `${key}: ${value}`).join("\n") : "—";
}

function propsForCopy(raw: string): string {
  const entries = parseProps(raw);
  return entries.length ? entries.map(([key, value]) => `${key}=${value}`).join(", ") : "—";
}

export function compactPath(path: string): string {
  return path.replaceAll(" / ", " › ");
}

export function buildInfo(sha?: string): string {
  const build = sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : t("unknown-build");
  return `madarch · ${build} · ${String(window.innerWidth)} × ${String(window.innerHeight)} · ${t(colorTheme.read())}`;
}

export function copyText(info: string, item: UiInspection | undefined): string {
  if (!item) return info;
  return [
    info,
    `${t("path")}: ${item.path}`,
    `${t("size")}: ${item.size}`,
    `${t("padding")}: ${item.padding}`,
    `${t("gap")}: ${item.gap}`,
    `${t("props")}: ${propsForCopy(item.props)}`,
  ].join("\n");
}
