import {
  hashHref,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import type { ReactElement } from "react";
import { commonFieldLabel, t } from "./messages.ts";
import type { ResolvedCollection } from "./use-collection.ts";

function typeOptions(context: UiComponentContext) {
  return context.operations
    .filter((op) => Boolean(op.collection))
    .map((op) => ({ value: op.name, label: op.collection?.label ?? op.name }));
}

function EntityTypeSwitcher({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}): ReactElement | null {
  const options = typeOptions(context);
  if (options.length < 2) return null;
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <ChoiceMenu
      label={t("entity-type")}
      value={target.operation}
      options={options}
      className="h-auto !w-auto max-w-[150px] !border-transparent !bg-transparent !p-0 !text-title !font-semibold [font-family:var(--font-serif)] md:max-w-[260px]"
      testId="entity-type-switcher"
      onChange={(next) => {
        if (next && next !== target.operation) location.hash = hashHref("collection", next);
      }}
    />
  );
}

interface HeaderProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly total?: number | null;
  readonly creating: boolean;
  readonly onToggle: () => void;
  readonly activeTab: string;
  readonly onSelect: (tab: string) => void;
}

function headerActions(p: HeaderProps): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const showRecords = p.activeTab === "about";
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="collection-about-type"
        onClick={() => {
          p.onSelect(showRecords ? "records" : "about");
        }}
      >
        {showRecords ? t("back-to-records") : t("about-tab")}
      </Button>
      {p.target.canCreate ? (
        <Button type="button" size="sm" onClick={p.onToggle}>
          {p.creating ? t("hide-form") : `+ ${t("create")}`}
        </Button>
      ) : null}
    </>
  );
}

export function CollectionHeader(p: HeaderProps): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const hasSwitcher = typeOptions(p.context).length >= 2;
  const badge =
    p.total != null ? (
      <span className="tabular-nums text-[var(--fs-small)] text-secondary" data-testid="collection-count">
        {String(p.total)}
      </span>
    ) : null;
  return (
    <PageHeader
      variant="entity"
      title={p.target.metadata.label}
      titleControl={<EntityTypeSwitcher context={p.context} target={p.target} />}
      badge={badge}
      actions={headerActions(p)}
      className={`!min-h-0 !mb-0 [&_.page-headline]:gap-1 [&_.page-heading]:gap-1 ${hasSwitcher ? "[&_h1]:sr-only" : ""}`}
    />
  );
}

export function CollectionAboutType({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly onBack?: () => void;
}): ReactElement {
  const Card = context.component("ui.card");
  const DefinitionList = context.component("ui.definition-list");
  const description =
    context.operations.find(({ name }) => name === target.operation)?.description || t("no-description");
  const items = [
    { id: "description", label: t("description-label"), value: description },
    { id: "space", label: t("space-label"), value: target.metadata.space },
    {
      id: "columns",
      label: t("columns-label"),
      value: target.metadata.columns.map((col) => commonFieldLabel(col) ?? col).join(", "),
    },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Card title={t("about-tab")} content={<DefinitionList items={items} />} />
    </div>
  );
}
