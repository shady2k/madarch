import { type ReactElement, type ReactNode } from "react";
import type { UiComponentContext, UiComponentType, UiInspection } from "@madarch/contract-ui";
import { compactPath, formatProps } from "./format.ts";
import { t } from "./messages.ts";

interface DefinitionListItem {
  readonly id: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly mono?: boolean;
}

interface BodyProps {
  readonly DefinitionList: UiComponentType;
  readonly item: UiInspection;
}

function PropertyBody({ DefinitionList, item }: BodyProps): ReactElement {
  const rows: readonly DefinitionListItem[] = [
    { id: "padding", label: t("padding"), value: item.padding },
    { id: "gap", label: t("gap"), value: item.gap },
    { id: "props", label: t("props"), value: formatProps(item.props), mono: true },
  ];
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <h3 className="m-0 min-w-0 break-words text-h2 font-semibold leading-[var(--fs-h2-line)] text-[var(--facet-arch)]">
          {item.id}
        </h3>
        <span className="shrink-0 font-mono text-small text-secondary">{item.size}</span>
      </div>
      <p className="m-0 break-words font-mono text-meta text-muted">{compactPath(item.path)}</p>
      <DefinitionList items={rows} variant="rows" className="mt-1" />
    </div>
  );
}

export function Properties({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: UiInspection | undefined;
}): ReactElement {
  const DefinitionList = context.component("ui.definition-list");
  return (
    <>
      <h2 className="m-0 text-small font-semibold text-ink">{t("properties")}</h2>
      {item ? (
        <PropertyBody DefinitionList={DefinitionList} item={item} />
      ) : (
        <p className="m-0 mt-2 text-small text-muted">{t("select")}</p>
      )}
    </>
  );
}
