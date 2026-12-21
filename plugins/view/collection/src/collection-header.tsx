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

function EntityTypeSwitcher({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}): ReactElement | null {
  const options = context.operations
    .filter((op) => Boolean(op.collection))
    .map((op) => ({ value: op.name, label: op.collection?.label ?? op.name }));
  if (options.length < 2) return null;
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <ChoiceMenu
      label={t("entity-type")}
      value={target.operation}
      options={options}
      className="w-auto min-w-[10rem] max-w-[240px]"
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
  readonly creating: boolean;
  readonly onToggle: () => void;
  readonly activeTab: string;
  readonly onSelect: (tab: string) => void;
}

export function CollectionHeader({
  context,
  target,
  creating,
  onToggle,
  activeTab,
  onSelect,
}: HeaderProps): ReactElement {
  const Breadcrumb = context.component("ui.breadcrumb");
  const Tabs = context.component("ui.tabs");
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const actions = target.canCreate && (
    <Button type="button" onClick={onToggle}>
      {creating ? t("hide-form") : t("create")}
    </Button>
  );
  const crumbs = [{ label: t("home"), href: "#" }, { label: target.metadata.space }, { label: target.metadata.label }];
  const items = [
    { id: "records", label: t("records-tab") },
    { id: "about", label: t("about-tab") },
  ];
  return (
    <PageHeader
      variant="entity"
      title={target.metadata.label}
      titleControl={<EntityTypeSwitcher context={context} target={target} />}
      breadcrumbs={<Breadcrumb items={crumbs} />}
      actions={actions}
    >
      <Tabs items={items} activeId={activeTab} label={target.metadata.label} onSelect={onSelect} />
    </PageHeader>
  );
}

export function CollectionAboutType({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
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
  return <Card title={t("about-tab")} content={<DefinitionList items={items} />} />;
}
