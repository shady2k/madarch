import { useEffect, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";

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

const records = (value: unknown, key: string) => {
  const list = record(value)?.[key];
  return Array.isArray(list)
    ? list.map(record).filter((item): item is Record<string, unknown> => item !== undefined)
    : [];
};
const text = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

type WorkspaceRaw = Partial<Record<"id" | "name" | "template", unknown>>;
type TemplateRaw = Partial<Record<"id" | "title" | "description" | "locales" | "plugins", unknown>>;
type TemplateLocaleRaw = Partial<Record<"title" | "description", unknown>>;
type PluginRaw = Partial<Record<"id" | "category", unknown>>;

function toWorkspace(raw: WorkspaceRaw): WorkspaceSummary | undefined {
  const id = text(raw.id);
  if (!id) return undefined;
  const template = text(raw.template);
  const name = text(raw.name) || id;
  return { id, name, ...(template ? { template } : {}) };
}

function toWorkspaces(value: unknown): readonly WorkspaceSummary[] {
  return records(value, "workspaces").flatMap((item) => toWorkspace(item) ?? []);
}

function toCurrent(value: unknown): WorkspaceSummary | null {
  const workspace = record(record(value)?.workspace);
  return workspace ? (toWorkspace(workspace) ?? null) : null;
}

function parseLocaleEntry(lang: string, raw: unknown): readonly [string, TemplateLocale] | undefined {
  const item = record(raw) as TemplateLocaleRaw | undefined;
  if (!item) return undefined;
  const title = text(item.title).trim();
  const description = text(item.description).trim();
  if (!title && !description) return undefined;
  return [lang, { ...(title ? { title } : {}), ...(description ? { description } : {}) }];
}

function parseLocales(value: unknown): Readonly<Record<string, TemplateLocale>> | undefined {
  const root = record(value);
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

function toTemplates(value: unknown): readonly TemplateSummary[] {
  return records(value, "templates").flatMap((item) => toTemplate(item) ?? []);
}

function toPlugin(raw: PluginRaw): CatalogPlugin | undefined {
  const id = text(raw.id);
  return id ? { id, category: text(raw.category) } : undefined;
}

function toPlugins(value: unknown): readonly CatalogPlugin[] {
  return records(value, "plugins").flatMap((item) => toPlugin(item) ?? []);
}

function parseData(current: unknown, list: unknown, catalog: unknown): OnboardingData {
  return {
    workspaces: toWorkspaces(list),
    templates: toTemplates(catalog),
    plugins: toPlugins(catalog),
    current: toCurrent(current),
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
