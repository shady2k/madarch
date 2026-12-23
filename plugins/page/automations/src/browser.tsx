import { WorkflowPage } from "./workflow.tsx";
import type {
  UiAlertProps,
  UiSkeletonProps,
  UiButtonProps,
  UiComponentContext,
  UiPageHeaderProps,
  UiReactComponentProps,
  UiTabsProps,
} from "@madarch/contract-ui";
import { RuleEditor } from "./editor.tsx";
import { usePage, type Page } from "./model.ts";
import { t } from "./messages.ts";
import {
  available,
  EmptyState,
  fText,
  isCancellable,
  isRuleEnabled,
  labelOf,
  RuleRow,
  RunRow,
  ruleDescription,
  runStatusOf,
  statusText,
  type Bindings,
  type Row,
} from "./rows.tsx";

type ViewProps = { readonly ctx: UiComponentContext; readonly b: Bindings; readonly page: Page };
function visible(row: Row, page: Page, b: Bindings): boolean {
  const isRule = page.tab === "rules";
  const active = isRule ? isRuleEnabled(b, row) : isCancellable(b, runStatusOf(b, row));
  const hay = [fText(row, isRule ? b.ruleFields?.name : b.runFields?.name), isRule ? ruleDescription(row, b) : ""]
    .join(" ")
    .toLowerCase();
  return (!page.filter || active) && hay.includes(page.query.trim().toLowerCase());
}
function latestRuns(runs: readonly Row[], b: Bindings) {
  const map = new Map<string, Row>();
  for (const run of runs) {
    const id = fText(run, b.runFields?.ruleId);
    if (id && !map.has(id)) map.set(id, run);
  }
  return map;
}
const startRun = (b: Bindings, page: Page) => (r: Row) => {
  const rf = b.ruleFields;
  void page.invoke(b.operations?.run?.start, {
    id: rf ? r[rf.id] : undefined,
    revision: rf ? r[rf.revision] : undefined,
  });
};
const cancelRun = (b: Bindings, page: Page) => (r: Row) => {
  const rf = b.runFields;
  void page.invoke(b.operations?.run?.cancel, { id: rf ? r[rf.id] : undefined });
};
function Items({
  ctx,
  b,
  page,
  shown,
  runs,
}: ViewProps & { readonly shown: readonly Row[]; readonly runs: readonly Row[] }) {
  const Card = ctx.component("ui.card");
  const [latest, isRule] = [latestRuns(runs, b), page.tab === "rules"];
  const [start, cancel] = [startRun(b, page), cancelRun(b, page)];
  const rows = shown.map((row) => {
    const key = fText(row, isRule ? b.ruleFields?.id : b.runFields?.id);
    if (isRule) {
      const p = { row, b, ctx, pending: page.pending, latest: latest.get(key), edit: page.edit, start };
      return { key, content: <RuleRow {...p} /> };
    }
    return { key, content: <RunRow row={row} b={b} ctx={ctx} pending={page.pending} cancel={cancel} /> };
  });
  return <Card variant="reading" rows={rows} />;
}
const filterLabelOf = (b: Bindings, isRule: boolean) =>
  isRule ? labelOf(b, "enabled") : statusText(b, b.runStatus?.cancellable.at(-1) ?? "");
function ListBody({
  ctx,
  b,
  page,
  shown,
  runs,
  reset,
}: ViewProps & { readonly shown: readonly Row[]; readonly runs: readonly Row[]; readonly reset: () => void }) {
  if (!shown.length) return <EmptyState context={ctx} tab={page.tab} filtered reset={reset} />;
  return <Items ctx={ctx} b={b} page={page} shown={shown} runs={runs} />;
}
function Rows({ ctx, b, page }: ViewProps) {
  const data = page.data;
  const [Skel, Alert] = [ctx.component<UiSkeletonProps>("ui.skeleton"), ctx.component<UiAlertProps>("ui.alert")];
  if (data === undefined) return <Skel label={t("loading")} />;
  if (data === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  const [all, isRule] = [data[page.tab], page.tab === "rules"];
  const reset = () => {
    page.setQuery("");
    page.setFilter(false);
  };
  if (!all.length) return <EmptyState context={ctx} tab={page.tab} filtered={false} reset={reset} />;
  const shown = all.filter((row) => visible(row, page, b));
  const FilterBar = ctx.component("ui.filter-bar");
  const count = t("count", { shown: String(shown.length), total: String(all.length) });
  return (
    <>
      <FilterBar
        collapsible
        placeholder={isRule ? t("find-rule") : t("find-run")}
        query={page.query}
        onChange={(n: { query: string }) => {
          page.setQuery(n.query);
        }}
        countLabel={count}
        filterActive={page.filter}
        filterLabel={filterLabelOf(b, isRule)}
        onToggleFilter={() => {
          page.setFilter(!page.filter);
        }}
      />
      <ListBody ctx={ctx} b={b} page={page} shown={shown} runs={data.runs} reset={reset} />
    </>
  );
}
const createBtn = (ctx: UiComponentContext, b: Bindings | undefined, page: Page) => {
  if (!b || page.tab !== "rules" || !available(ctx, b.operations?.rule?.create)) return undefined;
  const Button = ctx.component<UiButtonProps>("ui.button");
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
};
function AutomationList({ ctx, b, page }: { ctx: UiComponentContext; b: Bindings | undefined; page: Page }) {
  const [Header, Tabs, Alert] = [
    ctx.component<UiPageHeaderProps>("ui.page-header"),
    ctx.component<UiTabsProps>("ui.tabs"),
    ctx.component<UiAlertProps>("ui.alert"),
  ];
  const items = [
    { id: "rules", label: t("rules") },
    { id: "runs", label: t("runs") },
  ];
  const saved = () => {
    page.edit(undefined);
    page.refresh();
  };
  return (
    <section className="mx-auto w-full min-w-0">
      <Header title={t("title")} actions={createBtn(ctx, b, page)}>
        <Tabs activeId={page.tab} label={t("title")} onSelect={page.select} items={items} />
      </Header>
      {page.failed && <Alert variant="problem">{t("write-error")}</Alert>}
      {b ? <Rows ctx={ctx} b={b} page={page} /> : <Alert variant="problem">{t("load-error")}</Alert>}
      {b && page.editor && (
        <RuleEditor
          context={ctx}
          bindings={b}
          rule={page.editor}
          close={() => {
            page.edit(undefined);
          }}
          saved={saved}
        />
      )}
    </section>
  );
}

export default function Automations({ context: ctx }: UiReactComponentProps) {
  const b = ctx.props?.automations;
  const page = usePage(ctx, b);
  const id = ctx.route?.[1];
  return b && id ? (
    <WorkflowPage key={id} ctx={ctx} b={b} page={page} id={id} />
  ) : (
    <AutomationList ctx={ctx} b={b} page={page} />
  );
}
