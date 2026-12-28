import type { ReactElement } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiComponentContext,
  UiInputProps,
  UiPluginDirectoryProps,
  UiTableLayout,
  UiTableLayoutProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { SelectionTitle, SelectionToggle } from "./selection-row.tsx";

const t = messages("ui.plugin-directory", { en, ru });
type Props = {
  readonly context: UiComponentContext;
  readonly query: string;
  readonly onQuery: (value: string) => void;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly visibleCount: number;
  readonly visibleSelectedCount: number;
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
        disabled={props.disabled || props.visibleCount === 0}
      >
        {t("select-all")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={props.onClear}
        disabled={props.disabled || props.visibleSelectedCount === 0}
      >
        {t("clear-selection")}
      </Button>
    </div>
  );
}
export function SelectionControls(props: Props): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-[1_1_10rem]">
        <SelectionSearch
          context={props.context}
          query={props.query}
          onQuery={props.onQuery}
          disabled={props.disabled}
        />
      </div>
      <p role="status" className="m-0! text-small text-secondary">
        {t("selected-count", { selected: props.selectedCount, total: props.totalCount })}
      </p>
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
function selectionColumns(): UiTableLayout["columns"] {
  return [
    { id: "type", label: t("type"), widthClass: "lg:w-[32%]" },
    {
      id: "description",
      label: t("description"),
      hideOnMobile: true,
      cellClass: "text-small text-secondary [overflow-wrap:anywhere]",
    },
    {
      id: "records",
      label: t("records"),
      widthClass: "w-20",
      hideOnMobile: true,
      cellClass: "text-right text-small tabular-nums text-secondary",
    },
    { id: "selection", label: t("selection"), widthClass: "w-16", cellClass: "text-center" },
  ];
}

export function SelectionResults(props: ResultProps): ReactElement {
  const Table = props.context.component<UiTableLayoutProps>("ui.table");
  if (props.groups.length === 0) {
    return (
      <p role="status" className="m-0 text-small text-muted">
        {props.emptyMessage}
      </p>
    );
  }
  const rows = props.groups.flatMap((group) =>
    group.items.map((item) => ({
      id: item.id,
      testId: item.testId ?? `plugin-directory-item-${item.id}`,
      cells: {
        type: <SelectionTitle context={props.context} item={item} />,
        description: item.description,
        records: item.meta ?? "—",
        selection: (
          <SelectionToggle
            context={props.context}
            item={item}
            checked={props.selectedSet.has(item.id)}
            onToggle={props.onToggle}
            disabled={props.disabled}
          />
        ),
      },
    })),
  );
  return <Table layout={{ columns: selectionColumns(), rows }} />;
}
