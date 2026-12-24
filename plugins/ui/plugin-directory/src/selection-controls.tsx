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
  readonly disabled: boolean;
  readonly emptyMessage: string;
};
function SelectionGroup({
  context,
  group,
  selectedSet,
  onToggle,
  disabled,
}: Omit<ResultProps, "groups" | "emptyMessage"> & {
  readonly group: UiPluginDirectoryProps["groups"][number];
}): ReactElement {
  const Card = context.component("ui.card");
  return (
    <Card
      {...(group.title ? { title: group.title } : {})}
      content={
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
          disabled={props.disabled}
        />
      ))}
    </>
  );
}
