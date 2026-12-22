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
      className="h-8 !w-auto min-w-0 max-w-[160px] text-[var(--fs-h2)] font-semibold leading-none md:h-9 md:min-w-[10rem] md:max-w-[260px]"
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

function headerSlots(p: HeaderProps) {
  const Breadcrumb = p.context.component("ui.breadcrumb");
  const Tabs = p.context.component("ui.tabs");
  const crumbs = [
    { label: t("home"), href: "#" },
    { label: p.target.metadata.space },
    { label: p.target.metadata.label },
  ];
  const items = [
    { id: "records", label: t("records-tab") },
    { id: "about", label: t("about-tab") },
  ];
  return {
    breadcrumbs: (
      <div className="hidden md:block">
        <Breadcrumb items={crumbs} />
      </div>
    ),
    tabs: (
      <div className="hidden md:block">
        <Tabs items={items} activeId={p.activeTab} label={p.target.metadata.label} onSelect={p.onSelect} />
      </div>
    ),
  };
}

function headerActions(p: HeaderProps): ReactElement | null {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const aboutBtn =
    p.activeTab === "records" ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="md:hidden"
        data-testid="mobile-about-type"
        onClick={() => {
          p.onSelect("about");
        }}
      >
        {t("about-tab")}
      </Button>
    ) : null;
  const createBtn = p.target.canCreate ? (
    <Button type="button" onClick={p.onToggle}>
      {p.creating ? t("hide-form") : t("create")}
    </Button>
  ) : null;
  if (!aboutBtn && !createBtn) return null;
  return (
    <>
      {aboutBtn}
      {createBtn}
    </>
  );
}

export function CollectionHeader(p: HeaderProps): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const { breadcrumbs, tabs } = headerSlots(p);
  const hasSwitcher = typeOptions(p.context).length >= 2;
  const badge =
    p.total != null ? (
      <span className="tabular-nums text-[var(--fs-small)] text-secondary" data-testid="collection-count">
        {String(p.total)}
      </span>
    ) : null;
  const className = hasSwitcher
    ? "max-md:!min-h-0 max-md:!mb-0 max-md:!gap-0 [&_h1]:sr-only"
    : "max-md:!min-h-0 max-md:!mb-0 max-md:!gap-0 max-md:[&_h1]:!mb-0";
  return (
    <PageHeader
      variant="entity"
      title={p.target.metadata.label}
      titleControl={<EntityTypeSwitcher context={p.context} target={p.target} />}
      badge={badge}
      breadcrumbs={breadcrumbs}
      actions={headerActions(p)}
      className={className}
    >
      {tabs}
    </PageHeader>
  );
}

export function CollectionAboutType({
  context,
  target,
  onBack,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly onBack?: () => void;
}): ReactElement {
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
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
      {onBack ? (
        <Button variant="outline" size="sm" fit className="md:hidden" onClick={onBack}>
          {t("back-to-records")}
        </Button>
      ) : null}
      <Card title={t("about-tab")} content={<DefinitionList items={items} />} />
    </div>
  );
}
