import { useState } from "react";
import { localization, messages } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import {
  catalogAreaOf,
  ownerPresentation,
  readCatalogConfig,
  type UiAlertProps,
  type UiCatalogConfig,
  type UiComponentContext,
  type UiPluginDirectoryItem,
  type UiPluginDirectoryProps,
} from "@madarch/contract-ui";

type Op = UiComponentContext["operations"][number];
function localized(op: Op, key: string): string | undefined {
  const source = ownerPresentation(op);
  if (!source) return undefined;
  const lang = localization()?.language().split("-")[0] ?? "en";
  const dictionary = source.locales[lang]?.[key] ?? source.locales.en?.[key];
  if (dictionary === undefined) return undefined;
  return messages(source.namespace, source.locales)(key);
}
function translated(config: UiCatalogConfig, key: string): string | undefined {
  const presentation = config.presentation;
  if (!presentation) return undefined;
  const lang = localization()?.language().split("-")[0] ?? "en";
  const dictionary = presentation.locales[lang] ?? presentation.locales.en;
  if (!dictionary || !Object.hasOwn(dictionary, key)) return undefined;
  return messages(presentation.namespace, presentation.locales)(key);
}
type KindEntry = { kind: string; label: string; description: string; areaId: string; areaOrder: number };
function areaOf(op: Op, config: UiCatalogConfig): Pick<KindEntry, "areaId" | "areaOrder"> {
  return catalogAreaOf(op.name, config) ?? { areaId: "other", areaOrder: config.areas.length };
}
function kindEntry(op: Op, config: UiCatalogConfig): KindEntry | undefined {
  const { entityKind, collection } = op;
  if (!entityKind || !collection) return undefined;
  const description = localized(op, "description") ?? "";
  return {
    kind: entityKind,
    label: localized(op, "label") ?? localized(op, "menu") ?? collection.label,
    description,
    ...areaOf(op, config),
  };
}
function kindEntries(operations: readonly Op[], selected: readonly string[], config: UiCatalogConfig): KindEntry[] {
  const found = new Map<string, KindEntry>();
  for (const op of operations) {
    const entry = kindEntry(op, config);
    if (entry && !found.has(entry.kind)) found.set(entry.kind, entry);
  }
  for (const kind of selected) {
    if (!found.has(kind)) {
      found.set(kind, {
        kind,
        label: kind,
        description: "",
        areaId: "other",
        areaOrder: config.areas.length,
      });
    }
  }
  return [...found.values()];
}
function areaTitle(areaId: string, areaOrder: number, config: UiCatalogConfig): string {
  const area = config.areas[areaOrder];
  if (area?.id === areaId && area.label) return area.label;
  const label = translated(config, `catalog-area-${areaId}`);
  if (label) return label;
  return areaId === "other" ? t("types-group") : areaId;
}
type DirectoryGroup = UiPluginDirectoryProps["groups"][number];
type GroupBucket = { order: number; group: { id: string; title: string; items: UiPluginDirectoryItem[] } };
type ShowAbout = (name: string, description: string) => void;
function kindGroups(entries: readonly KindEntry[], config: UiCatalogConfig): readonly DirectoryGroup[] {
  const groups = new Map<string, GroupBucket>();
  for (const entry of entries) {
    let current = groups.get(entry.areaId);
    if (!current) {
      current = {
        order: entry.areaOrder,
        group: { id: entry.areaId, title: areaTitle(entry.areaId, entry.areaOrder, config), items: [] },
      };
      groups.set(entry.areaId, current);
    }
    current.group.items.push({
      id: entry.kind,
      label: entry.label,
      description: entry.description,
      testId: `kind-${entry.kind}`,
    });
  }
  return [...groups.values()].sort((left, right) => left.order - right.order).map(({ group }) => group);
}
function withAbout(entries: readonly KindEntry[], config: UiCatalogConfig, disabled: boolean, show: ShowAbout) {
  const open = (label: string, description: string | undefined) => {
    show(label, description ?? "");
  };
  return kindGroups(entries, config).map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const entry = entries.find((candidate) => candidate.kind === item.id);
      const extra = disabled
        ? {}
        : {
            onAbout: () => {
              open(item.label, entry?.description);
            },
          };
      return { ...item, ...extra };
    }),
  }));
}
type Props = {
  ctx: UiComponentContext;
  label: string;
  value: unknown;
  change: (value: unknown) => void;
  disabled: boolean;
};
function kindSelection(ctx: UiComponentContext, value: unknown, config: UiCatalogConfig) {
  const initial = Array.isArray(value) ? (value as string[]) : [];
  const entries = kindEntries(ctx.operations, initial, config);
  const all = entries.map((entry) => entry.kind);
  const selected = Array.isArray(value) ? all.filter((id) => initial.includes(id)) : all;
  return { entries, all, selected };
}
function kindActions(all: readonly string[], selected: readonly string[], change: (value: unknown) => void) {
  const emit = (candidates: readonly string[]) => {
    const merged = new Set(candidates);
    const next = all.filter((id) => merged.has(id));
    change(next.length === all.length ? undefined : next);
  };
  return {
    toggle: (id: string) => {
      emit(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);
    },
    selectAll: (ids: readonly string[]) => {
      emit([...selected, ...ids]);
    },
    selectGroup: (ids: readonly string[], select: boolean) => {
      const selectedIds = new Set(selected);
      if (select) for (const id of ids) selectedIds.add(id);
      else for (const id of ids) selectedIds.delete(id);
      emit([...selectedIds]);
    },
    clear: () => {
      change([]);
    },
  };
}
export function KindsField({ ctx, label, value, change, disabled }: Props) {
  const Directory = ctx.component<UiPluginDirectoryProps>("ui.plugin-directory");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const [about, setAbout] = useState("");
  const config = readCatalogConfig(ctx.pages);
  const state = kindSelection(ctx, value, config);
  const actions = kindActions(state.all, state.selected, change);
  const groups = withAbout(state.entries, config, disabled, (name, description) => {
    setAbout(description ? `${name}: ${description}` : name);
  });
  return (
    <div className="grid gap-2">
      <p className="m-0 text-small font-medium text-ink">{label}</p>
      {about ? <Alert>{about}</Alert> : null}
      <Directory
        mode="selection"
        disabled={disabled}
        groups={groups}
        selected={state.selected}
        onToggle={actions.toggle}
        onSelectAll={actions.selectAll}
        onSelectGroup={actions.selectGroup}
        onClearSelection={actions.clear}
      />
    </div>
  );
}
