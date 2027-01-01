import { useEffect, useState } from "react";
import { type UiComponentContext, jsonObject, type JsonObject, type JsonValue } from "@madarch/contract-ui";

type Json = JsonValue | undefined;

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
}

export interface TemplateLocale {
  readonly title?: string;
  readonly description?: string;
}

export interface TemplateSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly locales?: Readonly<Record<string, TemplateLocale>>;
  readonly pluginIds: readonly string[];
}

export interface CatalogPlugin {
  readonly id: string;
  readonly category: string;
}

export interface OnboardingData {
  readonly workspaces: readonly WorkspaceSummary[];
  readonly templates: readonly TemplateSummary[];
  readonly plugins: readonly CatalogPlugin[];
  readonly current: WorkspaceSummary | null;
}

const records = (value: Json, key: string) => {
  const list = jsonObject(value)?.[key];
  return Array.isArray(list) ? list.map(jsonObject).filter((item): item is JsonObject => item !== undefined) : [];
};
const text = (value: Json) => (typeof value === "string" ? value : "");
const strings = (value: Json) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

type WorkspaceRaw = Partial<Record<"id" | "name" | "template", Json>>;
type TemplateRaw = Partial<Record<"id" | "title" | "description" | "locales" | "plugins", Json>>;
type TemplateLocaleRaw = Partial<Record<"title" | "description", Json>>;
type PluginRaw = Partial<Record<"id" | "category", Json>>;

function toWorkspace(raw: WorkspaceRaw): WorkspaceSummary | undefined {
  const id = text(raw.id);
  if (!id) return undefined;
  const template = text(raw.template);
  const name = text(raw.name) || id;
  return { id, name, ...(template ? { template } : {}) };
}

function toWorkspaces(value: Json): readonly WorkspaceSummary[] {
  return records(value, "workspaces").flatMap((item) => toWorkspace(item) ?? []);
}

function toCurrent(value: Json): WorkspaceSummary | null {
  const workspace = jsonObject(jsonObject(value)?.workspace);
  return workspace ? (toWorkspace(workspace) ?? null) : null;
}

function parseLocaleEntry(lang: string, raw: Json): readonly [string, TemplateLocale] | undefined {
  const item = jsonObject(raw) as TemplateLocaleRaw | undefined;
  if (!item) return undefined;
  const title = text(item.title).trim();
  const description = text(item.description).trim();
  if (!title && !description) return undefined;
  return [lang, { ...(title ? { title } : {}), ...(description ? { description } : {}) }];
}

function parseLocales(value: Json): Readonly<Record<string, TemplateLocale>> | undefined {
  const root = jsonObject(value);
  if (!root) return undefined;
  const entries = Object.entries(root).flatMap(([lang, raw]) => {
    const entry = parseLocaleEntry(lang, raw);
    return entry ? [entry] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function toTemplate(raw: TemplateRaw): TemplateSummary | undefined {
  const id = text(raw.id);
  if (!id) return undefined;
  const rawDescription = text(raw.description).trim();
  const description = rawDescription === `Preset ${id}` ? "" : rawDescription;
  const locales = parseLocales(raw.locales);
  return {
    id,
    title: text(raw.title) || id,
    description,
    ...(locales ? { locales } : {}),
    pluginIds: strings(raw.plugins),
  };
}

export function templateTitle(template: TemplateSummary, language: string): string {
  return template.locales?.[language]?.title || template.locales?.en?.title || template.title;
}

export function templateDescription(template: TemplateSummary, language: string): string {
  const localized = template.locales?.[language]?.description || template.locales?.en?.description;
  return localized || template.description;
}

function toTemplates(value: Json): readonly TemplateSummary[] {
  return records(value, "templates").flatMap((item) => toTemplate(item) ?? []);
}

function toPlugin(raw: PluginRaw): CatalogPlugin | undefined {
  const id = text(raw.id);
  return id ? { id, category: text(raw.category) } : undefined;
}

function toPlugins(value: Json): readonly CatalogPlugin[] {
  return records(value, "plugins").flatMap((item) => toPlugin(item) ?? []);
}

function parseData(current: unknown, list: unknown, catalog: unknown): OnboardingData {
  return {
    workspaces: toWorkspaces(list as Json),
    templates: toTemplates(catalog as Json),
    plugins: toPlugins(catalog as Json),
    current: toCurrent(current as Json),
  };
}

function loadData(context: UiComponentContext, signal: AbortSignal): Promise<OnboardingData> {
  return Promise.all([
    context.invoke("workspace.current", {}, signal).catch(() => ({})),
    context.invoke(["workspace", "list"].join("."), {}, signal).catch(() => ({ workspaces: [] })),
    context.invoke("marketplace.list", { kind: "all" }, signal).catch(() => ({ templates: [], plugins: [] })),
  ]).then(([current, list, catalog]) => parseData(current, list, catalog));
}

export function useOnboardingData(context: UiComponentContext): OnboardingData | null {
  const [data, setData] = useState<OnboardingData | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void loadData(context, signal).then((next) => {
      if (!signal.aborted) setData(next);
    });
    return () => {
      controller.abort();
    };
  }, [context]);
  return data;
}

export function hasTemplateSources(data: OnboardingData, templateId: string | undefined): boolean {
  if (!templateId) return false;
  const template = data.templates.find((item) => item.id === templateId);
  if (!template?.pluginIds.length) return false;
  const sourceIds = data.plugins.filter((plugin) => plugin.category === "source").map((plugin) => plugin.id);
  return template.pluginIds.some((id) => sourceIds.includes(id));
}
