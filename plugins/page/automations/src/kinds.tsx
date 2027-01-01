import { useEffect, useState } from "react";
import { localization, lookupLabel, messages } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import {
  catalogTypeLocation,
  ownerPresentation,
  loadCollectionCounts,
  type UiAlertProps,
  type UiComponentContext,
  type UiPluginDirectoryItem,
  type UiPluginDirectoryProps,
  type JsonValue,
} from "@madarch/contract-ui";

type Json = JsonValue | undefined;

type Op = UiComponentContext["operations"][number];
function localized(op: Op, key: string): string | undefined {
  const source = ownerPresentation(op);
  if (!source) return undefined;
  const lang = localization()?.language().split("-")[0] ?? "en";
  const dictionary = source.locales[lang]?.[key] ?? source.locales.en?.[key];
  if (dictionary === undefined) return undefined;
  return messages(source.namespace, source.locales)(key);
}
type KindEntry = { kind: string; label: string; description: string; space: string; collection?: string };
function kindEntry(op: Op): KindEntry | undefined {
  const { entityKind, collection } = op;
  if (!entityKind || !collection) return undefined;
  const description = localized(op, "description") ?? "";
  return {
    kind: entityKind,
    collection: op.name,
    label: localized(op, "label") ?? localized(op, "menu") ?? collection.label,
    description,
    space: localized(op, "space") ?? t("types-group"),
  };
}
function kindEntries(operations: readonly Op[], selected: readonly string[]): KindEntry[] {
  const found = new Map<string, KindEntry>();
  for (const op of operations) {
    const entry = kindEntry(op);
    if (entry && (!found.has(entry.kind) || op.entityType !== undefined)) found.set(entry.kind, entry);
  }
  for (const kind of selected) {
    if (!found.has(kind)) found.set(kind, { kind, label: kind, description: "", space: t("types-group") });
  }
  return [...found.values()];
}
function kindArea(entry: KindEntry, pages: UiComponentContext["pages"]) {
  const location = entry.collection && catalogTypeLocation(pages, entry.collection);
  if (!location || !location.areaId || !location.presentation) return { id: entry.space, title: entry.space };
  const { namespace, locales } = location.presentation;
  const title = lookupLabel(namespace, locales, `catalog-area-${location.areaId}`) ?? entry.space;
  return { id: location.areaId, title };
}

function kindGroups(
  entries: readonly KindEntry[],
  counts: ReadonlyMap<string, number>,
  pages: UiComponentContext["pages"],
): readonly UiPluginDirectoryProps["groups"][number][] {
  const groups = new Map<string, UiPluginDirectoryProps["groups"][number]>();
  for (const entry of entries) {
    const area = kindArea(entry, pages);
    const group = groups.get(area.id) ?? { ...area, items: [] };
    (group.items as UiPluginDirectoryItem[]).push({
      id: entry.kind,
      label: entry.label,
      description: entry.description,
      meta: entry.collection ? counts.get(entry.collection) : undefined,
      testId: `kind-${entry.kind}`,
    });
    groups.set(area.id, group);
  }
  return [...groups.values()];
}
function withAbout(
  entries: readonly KindEntry[],
  counts: ReadonlyMap<string, number>,
  pages: UiComponentContext["pages"],
  disabled: boolean,
  show: (name: string, description: string) => void,
) {
  return kindGroups(entries, counts, pages).map((group) => ({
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
  value: Json;
  change: (value: Json) => void;
  disabled: boolean;
};
type KindDependencies = {
  owners: Map<string, string>;
  dependents: Map<string, string[]>;
};
function registerOwner(
  op: Op,
  kindByOwner: ReadonlyMap<string, string>,
  owners: Map<string, string>,
  dependents: Map<string, string[]>,
) {
  const target = op.collection?.requiredOwner;
  const ownerKind = target ? kindByOwner.get(target) : undefined;
  if (!op.entityKind || !ownerKind || owners.has(op.entityKind)) return;
  owners.set(op.entityKind, ownerKind);
  const list = dependents.get(ownerKind) ?? [];
  list.push(op.entityKind);
  dependents.set(ownerKind, list);
}
export function buildKindDependencies(operations: readonly Op[]): KindDependencies {
  const kindByOwner = new Map<string, string>();
  for (const op of operations) if (op.entityKind && op.collection) kindByOwner.set(op.owner, op.entityKind);
  const owners = new Map<string, string>();
  const dependents = new Map<string, string[]>();
  for (const op of operations) registerOwner(op, kindByOwner, owners, dependents);
  return { owners, dependents };
}
export function transitiveOwners(kind: string, deps: KindDependencies): string[] {
  const found = new Set<string>();
  let current = deps.owners.get(kind);
  while (current && current !== kind && !found.has(current)) {
    found.add(current);
    current = deps.owners.get(current);
  }
  return [...found];
}
export function transitiveDependents(kind: string, deps: KindDependencies): string[] {
  const found = new Set<string>();
  const queue = [...(deps.dependents.get(kind) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next || next === kind || found.has(next)) continue;
    found.add(next);
    queue.push(...(deps.dependents.get(next) ?? []));
  }
  return [...found];
}
export function toggleKindWithDependencies(
  all: readonly string[],
  selected: readonly string[],
  id: string,
  deps: KindDependencies,
): { next: string[]; added: string[]; removed: string[] } {
  if (selected.includes(id)) {
    const drop = new Set([id, ...transitiveDependents(id, deps)]);
    const removed = selected.filter((item) => item !== id && drop.has(item));
    return { next: selected.filter((item) => !drop.has(item)), added: [], removed };
  }
  const required = transitiveOwners(id, deps).filter((owner) => all.includes(owner) && !selected.includes(owner));
  const merged = new Set([...selected, id, ...required]);
  return { next: all.filter((item) => merged.has(item)), added: required, removed: [] };
}
export function normalizeSelectedKinds(
  all: readonly string[],
  initial: readonly string[],
  deps: KindDependencies,
): string[] {
  const expanded = new Set(initial);
  for (const id of initial) {
    for (const owner of transitiveOwners(id, deps)) {
      if (all.includes(owner)) expanded.add(owner);
    }
  }
  return all.filter((id) => expanded.has(id));
}
export function normalizeEntityKinds(operations: readonly Op[], value: Json): Json {
  if (!Array.isArray(value)) return value;
  const initial = (value as readonly JsonValue[]).filter((id): id is string => typeof id === "string");
  const all = kindEntries(operations, initial).map((entry) => entry.kind);
  const normalized = normalizeSelectedKinds(all, initial, buildKindDependencies(operations));
  return sameSelection(value, normalized) ? (value as readonly JsonValue[]) : normalized;
}
function sameSelection(left: readonly JsonValue[], right: readonly string[]): boolean {
  return left.length === right.length && right.every((id, index) => left[index] === id);
}
function kindSelection(ctx: UiComponentContext, value: Json) {
  const initial = Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  const entries = kindEntries(ctx.operations, initial);
  const all = entries.map((entry) => entry.kind);
  const deps = buildKindDependencies(ctx.operations);
  const selected = Array.isArray(value) ? normalizeSelectedKinds(all, initial, deps) : all;
  return { entries, all, selected, deps };
}
function formatLabels(entries: readonly KindEntry[], ids: readonly string[]): string {
  const labels = new Map(entries.map((entry) => [entry.kind, entry.label]));
  return ids.map((id) => labels.get(id) ?? id).join(", ");
}
function kindActions(
  state: ReturnType<typeof kindSelection>,
  change: (value: Json) => void,
  notify: (message: string) => void,
) {
  return {
    toggle: (id: string) => {
      const result = toggleKindWithDependencies(state.all, state.selected, id, state.deps);
      if (result.added.length > 0) notify(t("required-added", { names: formatLabels(state.entries, result.added) }));
      else if (result.removed.length > 0)
        notify(t("dependents-removed", { names: formatLabels(state.entries, result.removed) }));
      else notify("");
      change(result.next);
    },
    selectAll: (ids: readonly string[]) => {
      const expanded = ids.flatMap((id) => [id, ...transitiveOwners(id, state.deps)]);
      const merged = new Set([...state.selected, ...expanded]);
      const next = state.all.filter((id) => merged.has(id));
      notify("");
      change(next.length === state.all.length ? undefined : next);
    },
    clear: (ids: readonly string[]) => {
      const drop = new Set(ids.flatMap((id) => [id, ...transitiveDependents(id, state.deps)]));
      const removed = state.selected.filter((id) => drop.has(id) && !ids.includes(id));
      notify(removed.length ? t("dependents-removed", { names: formatLabels(state.entries, removed) }) : "");
      change(state.selected.filter((id) => !drop.has(id)));
    },
  };
}
function useKindCounts(ctx: UiComponentContext) {
  const { operations, invoke, signal } = ctx;
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    const controller = new AbortController();
    const request = AbortSignal.any([signal, controller.signal]);
    const collections = operations.filter((op) => op.entityKind && op.collection !== undefined);
    setCounts(new Map());
    void loadCollectionCounts(
      { operations, invoke, signal: request },
      collections.map((op) => op.name),
    ).then((next) => {
      if (!request.aborted) setCounts(next);
    });
    return () => {
      controller.abort();
    };
  }, [operations, invoke, signal]);
  return counts;
}
export function KindsField({ ctx, label, value, change, disabled }: Props) {
  const Directory = ctx.component<UiPluginDirectoryProps>("ui.plugin-directory");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const [about, setAbout] = useState("");
  const [notice, setNotice] = useState("");
  const state = kindSelection(ctx, value);
  const counts = useKindCounts(ctx);
  useEffect(() => {
    if (Array.isArray(value) && !sameSelection(value, state.selected)) change(state.selected);
  }, [value, state.selected, change]);
  const actions = kindActions(state, change, setNotice);
  const groups = withAbout(state.entries, counts, ctx.pages, disabled, (name, description) => {
    setAbout(description ? `${name}: ${description}` : name);
  });
  return (
    <div className="grid gap-2">
      <p className="m-0! text-body font-semibold text-ink">{label}</p>
      {notice ? <Alert>{notice}</Alert> : null}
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
