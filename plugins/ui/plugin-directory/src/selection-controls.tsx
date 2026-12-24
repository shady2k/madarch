import type { ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type { UiButtonProps, UiComponentContext, UiInputProps, UiPluginDirectoryProps } from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { SelectionRow } from "./selection-row.tsx";

const t = messages("ui.plugin-directory", { en, ru });
type Props = {
  readonly context: UiComponentContext;
  readonly query: string;
  readonly onQuery: (value: string) => void;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly disabled: boolean;
};
function SelectionSearch({
  context,
  query,
  onQuery,
  disabled,
}: Pick<Props, "context" | "query" | "onQuery" | "disabled">): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="search"
      aria-label={t("search")}
      placeholder={t("search")}
      value={query}
      disabled={disabled}
      onChange={(event) => {
        onQuery(event.target.value);
      }}
    />
  );
}
function SelectionActions(props: Props): ReactElement {
  const Button = props.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        onClick={props.onSelectAll}
        disabled={props.disabled || props.totalCount === 0}
      >
        {t("select-all")}
      </Button>
      <Button size="sm" variant="ghost" onClick={props.onClear} disabled={props.disabled || props.selectedCount === 0}>
        {t("clear-selection")}
      </Button>
      <p role="status" className="m-0 ml-auto text-small text-secondary">
        {t("selected-count", { selected: props.selectedCount, total: props.totalCount })}
      </p>
    </div>
  );
}
export function SelectionControls(props: Props): ReactElement {
  return (
    <div className="grid gap-2">
      <SelectionSearch context={props.context} query={props.query} onQuery={props.onQuery} disabled={props.disabled} />
      <SelectionActions {...props} />
    </div>
  );
}
type ResultProps = {
  readonly context: UiComponentContext;
  readonly groups: UiPluginDirectoryProps["groups"];
  readonly selectedSet: ReadonlySet<string>;
  readonly onToggle?: ((id: string) => void) | undefined;
  readonly onSelectGroup?: ((ids: readonly string[], selected: boolean) => void) | undefined;
  readonly disabled: boolean;
  readonly emptyMessage: string;
};
const GROUP_TITLE_CLASS =
  "m-0 min-w-0 break-words [overflow-wrap:anywhere] text-body font-semibold leading-[var(--fs-body-line)] text-ink [font-family:var(--font-sans)]";
type GroupBase = {
  readonly context: UiComponentContext;
  readonly group: UiPluginDirectoryProps["groups"][number];
  readonly selectedSet: ReadonlySet<string>;
  readonly onToggle?: ((id: string) => void) | undefined;
  readonly onSelectGroup?: ((ids: readonly string[], selected: boolean) => void) | undefined;
  readonly disabled: boolean;
};
type HeaderProps = GroupBase & {
  readonly ids: readonly string[];
  readonly allSelected: boolean;
  readonly partial: boolean;
};
function GroupHeader({
  context,
  group,
  ids,
  allSelected,
  partial,
  onSelectGroup,
  disabled,
}: HeaderProps): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const title = group.title ?? group.id;
  return (
    <div className="flex min-w-0 items-center gap-2.5 border-b border-line pb-2.5">
      <Input
        type="checkbox"
        className="shrink-0"
        checked={allSelected}
        ref={(element) => {
          if (element) element.indeterminate = partial;
        }}
        disabled={disabled || ids.length === 0}
        aria-label={allSelected ? t("clear-group", { group: title }) : t("select-group", { group: title })}
        data-testid={`plugin-directory-group-${group.id}`}
        onChange={() => {
          onSelectGroup?.(ids, !allSelected);
        }}
      />
      {group.title ? <h3 className={GROUP_TITLE_CLASS}>{group.title}</h3> : null}
    </div>
  );
}
function GroupItems({ context, group, selectedSet, onToggle, disabled }: GroupBase): ReactElement {
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {group.items.map((item) => (
        <SelectionRow
          key={item.id}
          context={context}
          item={item}
          checked={selectedSet.has(item.id)}
          onToggle={onToggle}
          disabled={disabled}
        />
      ))}
    </ul>
  );
}
function SelectionGroup(props: GroupBase): ReactElement {
  const { context, group, selectedSet } = props;
  const Card = context.component("ui.card");
  const ids = group.items.map((item) => item.id);
  const selectedCount = ids.filter((id) => selectedSet.has(id)).length;
  const allSelected = ids.length > 0 && selectedCount === ids.length;
  const partial = selectedCount > 0 && !allSelected;
  return (
    <Card
      content={
        <div className="grid min-w-0 gap-2">
          <GroupHeader {...props} ids={ids} allSelected={allSelected} partial={partial} />
          <GroupItems {...props} />
        </div>
      }
    />
  );
}
export function SelectionResults(props: ResultProps): ReactElement {
  if (props.groups.length === 0) {
    return (
      <p role="status" className="m-0 text-small text-muted">
        {props.emptyMessage}
      </p>
    );
  }
  return (
    <>
      {props.groups.map((group) => (
        <SelectionGroup
          key={group.id}
          context={props.context}
          group={group}
          selectedSet={props.selectedSet}
          onToggle={props.onToggle}
          onSelectGroup={props.onSelectGroup}
          disabled={props.disabled}
        />
      ))}
    </>
  );
}
