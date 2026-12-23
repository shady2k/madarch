import { useState } from "react";
import { localization, messages } from "@madarch/contract-i18n";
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
function kindEntries(operations: readonly Op[], selected: readonly string[]): KindEntry[] {
  const found = new Map<string, KindEntry>();
  for (const op of operations) {
    const { entityKind, collection } = op;
    if (!entityKind || !collection || found.has(entityKind)) continue;
    const description = localized(op, "description") ?? "";
    found.set(entityKind, {
      kind: entityKind,
      label: localized(op, "label") ?? localized(op, "menu") ?? collection.label,
      description,
      space: collection.space || "types",
    });
  }
  for (const kind of selected) {
    if (!found.has(kind)) found.set(kind, { kind, label: kind, description: "", space: "types" });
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
type Props = {
  ctx: UiComponentContext;
  label: string;
  value: unknown;
  change: (value: unknown) => void;
  disabled: boolean;
};
export function KindsField({ ctx, label, value, change, disabled }: Props) {
  const Directory = ctx.component<UiPluginDirectoryProps>("ui.plugin-directory");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const [about, setAbout] = useState("");
  const entries = kindEntries(ctx.operations, Array.isArray(value) ? (value as string[]) : []);
  const all = entries.map((entry) => entry.kind);
  const selected = Array.isArray(value) ? all.filter((id) => (value as string[]).includes(id)) : all;
  const show = (name: string, description: string) => {
    setAbout(description ? `${name}: ${description}` : name);
  };
  const groups = kindGroups(entries).map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const entry = entries.find((candidate) => candidate.kind === item.id);
      return {
        ...item,
        ...(disabled ? {} : {
          onAbout: () => {
            show(item.label, entry?.description ?? "");
          },
        }),
      };
    }),
  }));
  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
    change(next);
  };
  const selectAll = (ids: readonly string[]) => {
    const merged = new Set([...selected, ...ids]);
    const next = all.filter((id) => merged.has(id));
    change(next.length === all.length ? undefined : next);
  };
  return (
    <div className="grid gap-2">
      <p className="m-0 text-small font-medium text-ink">{label}</p>
      {about ? <Alert>{about}</Alert> : null}
      <Directory
        mode="selection"
        groups={groups}
        selected={selected}
        onToggle={toggle}
        onSelectAll={selectAll}
        onClearSelection={() => {
          change([]);
        }}
      />
    </div>
  );
}

