import {
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { RuleEditor } from "./editor.tsx";
import { usePage, type Page } from "./model.ts";
import { t } from "./messages.ts";
import { available, EmptyState, RuleRow, RunRow, ruleDescription, text, type Row } from "./rows.tsx";

function visible(row: Row, page: Page): boolean {
  const active = page.tab === "rules" ? row.enabled === true : row.status === "running" || row.status === "queued";
  const haystack = [text(row.name), ruleDescription(row)].join(" ").toLowerCase();
  return (!page.filter || active) && haystack.includes(page.query.trim().toLowerCase());
}

function Rows({ context, page }: { readonly context: UiComponentContext; readonly page: Page }) {
  const data = page.data;
  const Skeleton = context.component<{ label: string }>("ui.skeleton");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const FilterBar = context.component("ui.filter-bar");
  if (data === undefined) return <Skeleton label={t("loading")} />;
  if (data === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  const all = data[page.tab];
  const reset = () => {
    page.setQuery("");
    page.setFilter(false);
  };
  if (!all.length) return <EmptyState context={context} tab={page.tab} filtered={false} reset={reset} />;
  const shown = all.filter((row) => visible(row, page));
  return (
    <>
      <FilterBar
        collapsible
        placeholder={page.tab === "rules" ? t("find-rule") : t("find-run")}
        query={page.query}
        onChange={(n: { query: string }) => {
          page.setQuery(n.query);
        }}
        countLabel={t("count", { shown: String(shown.length), total: String(all.length) })}
        filterActive={page.filter}
        filterLabel={page.tab === "rules" ? t("enabled") : t("running")}
        onToggleFilter={() => {
          page.setFilter(!page.filter);
        }}
      />
      {shown.length ? (
        <Items context={context} page={page} shown={shown} runs={data.runs} />
      ) : (
        <EmptyState context={context} tab={page.tab} filtered reset={reset} />
      )}
    </>
  );
}

function latestRuns(runs: readonly Row[]) {
  const latest = new Map<string, Row>();
  for (const run of runs) {
    const ruleId = text(run.ruleId);
    if (!latest.has(ruleId)) latest.set(ruleId, run);
  }
  return latest;
}

type ItemsProps = { context: UiComponentContext; page: Page; shown: readonly Row[]; runs: readonly Row[] };
function Items({ context, page, shown, runs }: ItemsProps) {
  const Card = context.component("ui.card");
  const latest = latestRuns(runs);
  const start = (r: Row) => void page.invoke("automation.run.start", { id: r.ruleId, revision: r.revision });
  const cancel = (r: Row) => void page.invoke("automation.run.cancel", { id: r.runId });
  const rows = shown.map((item) => {
    if (page.tab === "rules") {
      const key = text(item.ruleId);
      const p = { row: item, context, pending: page.pending, latest: latest.get(key), edit: page.edit, start };
      return { key, content: <RuleRow {...p} /> };
    }
    return {
      key: text(item.runId),
      content: <RunRow run={item} context={context} pending={page.pending} cancel={cancel} />,
    };
  });
  return <Card variant="reading" rows={rows} />;
}

const tabItems = () => [
  { id: "rules", label: t("rules") },
  { id: "runs", label: t("runs") },
];
function headerCreate(context: UiComponentContext, page: Page) {
  const Button = context.component<UiButtonProps>("ui.button");
  if (page.tab !== "rules" || !available(context, "automation.rule.create")) return undefined;
  return (
    <Button
      size="sm"
      onClick={() => {
        page.edit({});
      }}
    >
      + {t("create")}
    </Button>
  );
}
export default function Automations({ context }: UiReactComponentProps) {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const page = usePage(context);
  const close = () => {
    page.edit(undefined);
  };
  const saved = () => {
    page.edit(undefined);
    page.refresh();
  };
  return (
    <section className="mx-auto w-full min-w-0">
      <Header title={t("title")} actions={headerCreate(context, page)}>
        <Tabs activeId={page.tab} label={t("title")} onSelect={page.select} items={tabItems()} />
      </Header>
      {page.failed && <Alert variant="problem">{t("write-error")}</Alert>}
      <Rows context={context} page={page} />
      {page.editor && <RuleEditor context={context} rule={page.editor} close={close} saved={saved} />}
    </section>
  );
}
