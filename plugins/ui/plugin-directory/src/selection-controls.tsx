import type { ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiComponentContext,
  UiInputProps,
  UiPluginDirectoryProps,
} from "@madarch/contract-ui";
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
};
function SelectionSearch({
  context,
  query,
  onQuery,
}: Pick<Props, "context" | "query" | "onQuery">): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="search"
      aria-label={t("search")}
      placeholder={t("search")}
      value={query}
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
      <Button size="sm" variant="outline" onClick={props.onSelectAll} disabled={props.totalCount === 0}>
        {t("select-all")}
      </Button>
      <Button size="sm" variant="ghost" onClick={props.onClear} disabled={props.selectedCount === 0}>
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
      <SelectionSearch context={props.context} query={props.query} onQuery={props.onQuery} />
      <SelectionActions {...props} />
    </div>
  );
}
export function SelectionResults({
  context,
  groups,
  selectedSet,
  onToggle,
  emptyMessage,
}: {
  readonly context: UiComponentContext;
  readonly groups: UiPluginDirectoryProps["groups"];
  readonly selectedSet: ReadonlySet<string>;
  readonly onToggle?: ((id: string) => void) | undefined;
  readonly emptyMessage: string;
}): ReactElement | null {
  const Card = context.component("ui.card");
  if (groups.length === 0) {
    return (
      <p role="status" className="m-0 text-small text-muted">
        {emptyMessage}
      </p>
    );
  }
  return (
    <>
      {groups.map((group) => (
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
                  onToggle={onToggle}
                />
              ))}
            </ul>
          }
        />
      ))}
    </>
  );
}
