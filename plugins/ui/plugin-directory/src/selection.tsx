import { useMemo, useState, type ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiIconProps,
  UiInputProps,
  UiPluginDirectoryItem,
  UiPluginDirectoryProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const t = messages("ui.plugin-directory", { en, ru });

type Ctx = UiReactComponentProps["context"];
type Group = UiPluginDirectoryProps["groups"][number];

function matches(item: UiPluginDirectoryItem, needle: string): boolean {
  if (!needle) return true;
  return `${item.label} ${item.description ?? ""}`.toLowerCase().includes(needle);
}

function SelectionTitle({ context, item }: { readonly context: Ctx; readonly item: UiPluginDirectoryItem }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const { label, aboutHref, onAbout } = item;
  const about = t("about", { name: label });
  return (
    <span className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]">
      <span className="min-w-0 text-body font-medium text-ink">{label}</span>
      {aboutHref ? (
        <Button href={aboutHref} size="icon-sm" variant="ghost" aria-label={about} title={about} className="shrink-0">
          <Icon name="info" size={16} />
        </Button>
      ) : onAbout ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={about}
          title={about}
          className="shrink-0"
          onClick={(event) => {
            onAbout(event.currentTarget);
          }}
        >
          <Icon name="info" size={16} />
        </Button>
      ) : null}
    </span>
  );
}

function SelectionRow({
  context,
  item,
  checked,
  onToggle,
}: {
  readonly context: Ctx;
  readonly item: UiPluginDirectoryItem;
  readonly checked: boolean;
  readonly onToggle?: ((id: string) => void) | undefined;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <li data-testid={item.testId ?? `plugin-directory-item-${item.id}`} className="min-w-0 py-2.5">
      <div className="flex min-w-0 items-start gap-3">
        <Input
          type="checkbox"
          className="mt-0.5 shrink-0"
          checked={checked}
          aria-label={item.label}
          onChange={() => {
            onToggle?.(item.id);
          }}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3">
            <SelectionTitle context={context} item={item} />
          </div>
          {item.description ? (
            <p className="m-0 text-small text-secondary [overflow-wrap:anywhere]">{item.description}</p>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function allIds(groups: readonly Group[]): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}

function visibleGroups(groups: readonly Group[], needle: string): readonly Group[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => matches(item, needle)) }))
    .filter((group) => group.items.length > 0);
}

function SelectionControls({
  context,
  query,
  onQuery,
  selectedCount,
  totalCount,
  onSelectAll,
  onClear,
}: {
  readonly context: Ctx;
  readonly query: string;
  readonly onQuery: (value: string) => void;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="grid gap-2">
      <Input
        type="search"
        aria-label={t("search")}
        placeholder={t("search")}
        value={query}
        onChange={(event) => {
          onQuery(event.target.value);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={onSelectAll} disabled={totalCount === 0}>
          {t("select-all")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear} disabled={selectedCount === 0}>
          {t("clear-selection")}
        </Button>
        <p role="status" className="m-0 ml-auto text-small text-secondary">
          {t("selected-count", { selected: selectedCount, total: totalCount })}
        </p>
      </div>
    </div>
  );
}

export function SelectionDirectory({
  context,
  props,
}: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  const input = props;
  const [query, setQuery] = useState("");
  const groups = useMemo(() => input?.groups ?? [], [input?.groups]);
  const selected = input?.selected ?? [];
  if (!input?.groups) return null;
  const needle = query.trim().toLowerCase();
  const selectedSet = new Set(selected);
  const all = allIds(groups);
  const count = all.filter((id) => selectedSet.has(id)).length;
  const shown = visibleGroups(groups, needle);
  const visibleIds = allIds(shown);
  const Card = context.component("ui.card");
  const selectVisible = () => {
    if (input.onSelectAll) {
      input.onSelectAll(visibleIds);
      return;
    }
    for (const id of visibleIds) if (!selectedSet.has(id)) input.onToggle?.(id);
  };
  const clear = () => {
    if (input.onClearSelection) {
      input.onClearSelection();
      return;
    }
    for (const id of selected) input.onToggle?.(id);
  };
  return (
    <div className="grid min-w-0 gap-3">
      {input.controls as ReactElement}
      <SelectionControls
        context={context}
        query={query}
        onQuery={setQuery}
        selectedCount={count}
        totalCount={all.length}
        onSelectAll={selectVisible}
        onClear={clear}
      />
      {shown.length === 0 ? (
        <p role="status" className="m-0 text-small text-muted">
          {input.emptyMessage ?? t("no-match")}
        </p>
      ) : null}
      {shown.map((group) => (
        <Card
          key={group.id}
          {...(group.title ? { title: group.title } : {})}
          content={
            <ul className="m-0 list-none divide-y divide-line p-0">
              {group.items.map((item) => (
                <SelectionRow
                  key={item.id}
                  context={context}
                  item={item}
                  checked={selectedSet.has(item.id)}
                  onToggle={input.onToggle}
                />
              ))}
            </ul>
          }
        />
      ))}
    </div>
  );
}
