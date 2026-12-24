import { useState } from "react";
import { localization, messages } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import {
  ownerPresentation,
  type UiAlertProps,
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
type KindEntry = { kind: string; label: string; description: string; space: string };
function kindEntry(op: Op): KindEntry | undefined {
  const { entityKind, collection } = op;
  if (!entityKind || !collection) return undefined;
  const description = localized(op, "description") ?? "";
  return {
    kind: entityKind,
    label: localized(op, "label") ?? localized(op, "menu") ?? collection.label,
    description,
    space: localized(op, "space") ?? t("types-group"),
  };
}
function kindEntries(operations: readonly Op[], selected: readonly string[]): KindEntry[] {
  const found = new Map<string, KindEntry>();
  for (const op of operations) {
    const entry = kindEntry(op);
    if (entry && !found.has(entry.kind)) found.set(entry.kind, entry);
  }
  for (const kind of selected) {
    if (!found.has(kind)) found.set(kind, { kind, label: kind, description: "", space: t("types-group") });
  }
  return [...found.values()];
}
function kindGroups(entries: readonly KindEntry[]): readonly UiPluginDirectoryProps["groups"][number][] {
  const groups = new Map<string, UiPluginDirectoryProps["groups"][number]>();
  for (const entry of entries) {
    const group = groups.get(entry.space) ?? { id: entry.space, title: entry.space, items: [] };
    (group.items as UiPluginDirectoryItem[]).push({
      id: entry.kind,
      label: entry.label,
      description: entry.description,
      testId: `kind-${entry.kind}`,
    });
    groups.set(entry.space, group);
  }
  return [...groups.values()];
}
function withAbout(
  entries: readonly KindEntry[],
  disabled: boolean,
  show: (name: string, description: string) => void,
) {
  return kindGroups(entries).map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const entry = entries.find((candidate) => candidate.kind === item.id);
      return {
        ...item,
        ...(disabled
          ? {}
          : {
              onAbout: () => {
                show(item.label, entry?.description ?? "");
              },
            }),
      };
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
function kindSelection(ctx: UiComponentContext, value: unknown) {
  const initial = Array.isArray(value) ? (value as string[]) : [];
  const entries = kindEntries(ctx.operations, initial);
  const all = entries.map((entry) => entry.kind);
  const selected = Array.isArray(value) ? all.filter((id) => initial.includes(id)) : all;
  return { entries, all, selected };
}
function kindActions(all: readonly string[], selected: readonly string[], change: (value: unknown) => void) {
  return {
    toggle: (id: string) => {
      const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
      change(next);
    },
    selectAll: (ids: readonly string[]) => {
      const merged = new Set([...selected, ...ids]);
      const next = all.filter((id) => merged.has(id));
      change(next.length === all.length ? undefined : next);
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
  const state = kindSelection(ctx, value);
  const actions = kindActions(state.all, state.selected, change);
  const groups = withAbout(state.entries, disabled, (name, description) => {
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
        onClearSelection={actions.clear}
      />
    </div>
  );
}
