import type { ReactElement, ReactNode } from "react";
import type {
  UiDefinitionListItem,
  UiDefinitionListProps,
  UiReactComponentProps,
  UiReadingPageProps,
  UiReadingWorkspacePage,
  UiReadingWorkspaceProps,
} from "@madarch/contract-ui";
import type { workspaceLabels } from "./labels.ts";

type Context = UiReactComponentProps<UiReadingWorkspaceProps>["context"];
type Labels = ReturnType<typeof workspaceLabels>;

function detailsItems(page: UiReadingWorkspacePage, labels: Labels): UiDefinitionListItem[] {
  const items: UiDefinitionListItem[] = [{ id: "page", label: labels.pageLabel, value: page.title }];
  if (page.context) items.push({ id: "context", label: labels.contextLabel, value: page.context });
  if (page.records?.length) {
    items.push({ id: "records", label: labels.recordsLabel, value: String(page.records.length) });
  }
  return items;
}

export function DetailsPanel({
  context,
  raw,
  page,
  labels,
}: {
  readonly context: Context;
  readonly raw: UiReadingWorkspaceProps;
  readonly page: UiReadingWorkspacePage | undefined;
  readonly labels: Labels;
}): ReactElement {
  const Card = context.component("ui.card");
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  const explicit = page?.details !== undefined ? page.details : raw.details;
  const content =
    explicit !== undefined ? (
      (explicit as ReactNode)
    ) : page ? (
      <DefinitionList items={detailsItems(page, labels)} variant="compact" />
    ) : null;
  return (
    <div data-testid="reading-workspace-details" className="ui-reading-workspace-details min-w-0">
      <Card title={raw.detailsTitle ?? labels.details} content={content} />
    </div>
  );
}

export function ActivePage({
  context,
  page,
}: {
  readonly context: Context;
  readonly page: UiReadingWorkspacePage | undefined;
}): ReactElement | null {
  if (!page) return null;
  const Page = context.component<UiReadingPageProps>("ui.reading-page");
  return (
    <Page
      key={page.id}
      title={page.title}
      name={page.title}
      {...(page.route ? { route: page.route } : {})}
      {...(page.source !== undefined ? { source: page.source, format: page.format ?? "markdown" } : {})}
      {...(page.toc ? { toc: page.toc } : {})}
      {...(page.records ? { records: page.records } : {})}
    >
      {page.content as ReactNode}
    </Page>
  );
}
