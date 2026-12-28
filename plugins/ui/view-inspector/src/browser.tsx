import { useEffect, useState, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
  type UiViewInspectorProps,
  type UiViewOptionsProps,
} from "@madarch/contract-ui";
import { ColumnRow, moveColumn, orderedFields, toggleColumn } from "./columns.tsx";
import { t } from "./messages.ts";

function InspectorHeader(p: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly onReset: () => void;
  readonly onClose: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-h2 leading-[var(--fs-h2-line)] font-semibold text-ink [font-family:var(--font-serif)]">
        {p.title}
      </span>
      <div className="flex items-center gap-1">
        <Button type="button" variant="ghost" size="sm" data-testid="inspector-reset" onClick={p.onReset}>
          {t("reset")}
        </Button>
        <Button type="button" variant="default" size="sm" data-testid="inspector-done" onClick={p.onClose}>
          {t("done")}
        </Button>
      </div>
    </div>
  );
}

function ColumnList(p: {
  readonly context: UiComponentContext;
  readonly raw: UiViewInspectorProps;
  readonly needle: string;
}): ReactElement {
  const list = orderedFields(p.raw.fields, p.raw.visibleColumns).filter(
    (f) => !p.needle || f.label.toLowerCase().includes(p.needle) || f.key.toLowerCase().includes(p.needle),
  );
  return (
    <div className="flex max-h-[342px] flex-col divide-y divide-line overflow-y-auto">
      {list.map((field) => (
        <ColumnRow
          key={field.key}
          context={p.context}
          field={field}
          checked={p.raw.visibleColumns.includes(field.key)}
          visIndex={p.raw.visibleColumns.indexOf(field.key)}
          visTotal={p.raw.visibleColumns.length}
          onToggle={() => {
            p.raw.onChangeColumns(toggleColumn(p.raw.visibleColumns, field.key));
          }}
          onMove={(delta) => {
            p.raw.onChangeColumns(moveColumn(p.raw.visibleColumns, field.key, delta));
          }}
        />
      ))}
    </div>
  );
}

function InspectorColumns({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewInspectorProps;
}) {
  const [query, setQuery] = useState("");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <>
      <Input
        type="search"
        aria-label={t("search-fields")}
        placeholder={t("search-fields")}
        value={query}
        data-testid="inspector-search"
        onChange={(e) => {
          setQuery(e.target.value);
        }}
      />
      <ColumnList context={context} raw={raw} needle={query.trim().toLowerCase()} />
    </>
  );
}

function useEscapeClose(onClose: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);
}

export default function ViewInspectorComponent({
  context,
  props,
}: UiReactComponentProps<UiViewInspectorProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewInspectorProps;
  const ViewOptions = context.component<UiViewOptionsProps>("ui.view-options");
  const showColumns = raw.section !== "view";
  const showView = raw.section !== "columns";
  const titleKey = showColumns ? (raw.display === "board" ? "card-fields" : "columns") : "title";
  useEscapeClose(raw.onClose);
  return (
    <aside
      aria-label={t(titleKey)}
      className="ui-view-inspector flex w-full shrink-0 flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3.5 shadow-lg md:w-[344px]"
      data-testid="view-inspector"
    >
      <InspectorHeader context={context} title={t(titleKey)} onReset={raw.onReset} onClose={raw.onClose} />
      {showColumns ? <InspectorColumns context={context} raw={raw} /> : null}
      {showView ? (
        <div className={showColumns ? "border-t border-line pt-3" : undefined}>
          <ViewOptions
            display={raw.display}
            density={raw.density}
            {...(raw.description ? { description: raw.description } : {})}
            onDisplayChange={raw.onDisplayChange}
            onDensityChange={raw.onDensityChange}
          />
        </div>
      ) : null}
    </aside>
  );
}
