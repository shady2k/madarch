import type { ReactElement } from "react";
import type {
  UiInputProps,
  UiNavigationProps,
  UiReactComponentProps,
  UiReadingHistoryItem,
  UiReadingWorkspacePage,
  UiReadingWorkspaceProps,
} from "@madarch/contract-ui";
import type { workspaceLabels } from "./labels.ts";

type Context = UiReactComponentProps<UiReadingWorkspaceProps>["context"];
type Labels = ReturnType<typeof workspaceLabels>;

function matchesQuery(page: UiReadingWorkspacePage, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const records = (page.records ?? []).map((record) =>
    [record.title, record.label, record.context].filter(Boolean).join(" "),
  );
  return [page.title, page.context ?? "", ...records].join(" ").toLowerCase().includes(needle);
}

export function PagePanel({
  context,
  pages,
  activeId,
  empty,
  onOpen,
}: {
  readonly context: Context;
  readonly pages: readonly UiReadingWorkspacePage[];
  readonly activeId: string | undefined;
  readonly empty: string;
  readonly onOpen: (page: UiReadingWorkspacePage) => void;
}): ReactElement {
  const Navigation = context.component<UiNavigationProps>("ui.navigation");
  if (!pages.length) return <p className="m-0 text-small text-muted">{empty}</p>;
  return (
    <div data-testid="reading-workspace-pages" className="flex min-w-0 flex-col gap-1">
      {pages.map((page) => (
        <Navigation
          key={page.id}
          text={page.title}
          active={page.id === activeId}
          {...(page.context ? { trailing: page.context } : {})}
          onClick={() => {
            onOpen(page);
          }}
        />
      ))}
    </div>
  );
}

export function SearchPanel({
  context,
  pages,
  activeId,
  query,
  onQueryChange,
  onOpen,
  labels,
}: {
  readonly context: Context;
  readonly pages: readonly UiReadingWorkspacePage[];
  readonly activeId: string | undefined;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onOpen: (page: UiReadingWorkspacePage) => void;
  readonly labels: Labels;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const matches = pages.filter((page) => matchesQuery(page, query));
  return (
    <div data-testid="reading-workspace-search" className="flex min-w-0 flex-col gap-2">
      <Input
        type="search"
        value={query}
        placeholder={labels.searchPlaceholder}
        aria-label={labels.search}
        onChange={(event) => {
          onQueryChange(event.target.value);
        }}
      />
      <PagePanel context={context} pages={matches} activeId={activeId} empty={labels.emptySearch} onOpen={onOpen} />
    </div>
  );
}

export function HistoryPanel({
  context,
  entries,
  pages,
  empty,
  onOpen,
}: {
  readonly context: Context;
  readonly entries: readonly UiReadingHistoryItem[];
  readonly pages: readonly UiReadingWorkspacePage[];
  readonly empty: string;
  readonly onOpen: (page: UiReadingWorkspacePage) => void;
}): ReactElement {
  const Navigation = context.component<UiNavigationProps>("ui.navigation");
  if (!entries.length) return <p className="m-0 text-small text-muted">{empty}</p>;
  return (
    <div data-testid="reading-workspace-history" className="flex min-w-0 flex-col gap-1">
      {entries.map((entry) => {
        const page = entry.pageId ? pages.find((item) => item.id === entry.pageId) : undefined;
        return (
          <Navigation
            key={entry.id}
            text={entry.title}
            {...(entry.context ? { trailing: entry.context } : {})}
            {...(!page && entry.href ? { href: entry.href } : {})}
            onClick={() => {
              if (page) onOpen(page);
            }}
          />
        );
      })}
    </div>
  );
}
