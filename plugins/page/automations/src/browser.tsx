import { WorkflowPage } from "./workflow.tsx";
import {
  hashHref,
  type JsonValue,
  type UiAlertProps,
  type UiSkeletonProps,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { RuleEditor } from "./editor.tsx";
import { usePage, type Page } from "./model.ts";
import { filterLabelOf, latestRuns, visible } from "./list-model.ts";
import { t } from "./messages.ts";
import {
  available,
  cancelRunError,
  EmptyState,
  fText,
  isCancellable,
  isRuleEnabled,
  labelOf,
  ruleDescription,
  runStatusOf,
  runTitle,
  statusText,
  workflowTitle,
  type Bindings,
  type Row,
} from "./rows.tsx";

type ViewProps = { readonly ctx: UiComponentContext; readonly b: Bindings; readonly page: Page };
const hasDispatch = (ctx: UiComponentContext, op: string) =>
  Boolean(op && ctx.operations.find((item) => item.name === op)?.dispatch);
const dispatchHref = (ctx: UiComponentContext, b: Bindings, r: Row): string | undefined => {
  const id = fText(r, b.ruleFields?.id);
  const prefix = ctx.route?.[0];
  if (!id || !prefix || !hasDispatch(ctx, fText(r, b.ruleFields?.operation))) return undefined;
  return hashHref(prefix, id, "run");
};
const startRun = (ctx: UiComponentContext, b: Bindings, page: Page) => (r: Row) => {
  const href = dispatchHref(ctx, b, r);
  if (href) {
    location.hash = href;
    return;
  }
  const rf = b.ruleFields;
  void page.invoke(b.operations?.run?.start, {
    id: rf ? r[rf.id] : undefined,
    revision: rf ? r[rf.revision] : undefined,
  });
};
const toggleRule = (b: Bindings, page: Page) => (r: Row, next: boolean) => {
  const rf = b.ruleFields;
  void page.invoke(
    b.operations?.rule?.update,
    {
      id: rf ? r[rf.id] : undefined,
      revision: rf ? r[rf.revision] : undefined,
      enabled: next,
    },
    true,
  );
};
const cancelRun = (b: Bindings, page: Page) => (r: Row) => {
  const rf = b.runFields;
  void page.invoke(b.operations?.run?.cancel, { id: rf ? r[rf.id] : undefined }, true, cancelRunError);
};
const formatDate = (raw: string) => (Number.isFinite(Date.parse(raw)) ? new Date(raw).toLocaleString() : "");
const attentionVariants = (b: Bindings) =>
  Object.fromEntries((b.runStatus?.attention ?? []).map((st) => [statusText(b, st).toLowerCase(), "attention"]));
function ruleStartActions(canStart: boolean, on: boolean, pending: boolean, onStart: () => void) {
  if (!canStart) return {};
  return {
    actions: [
      {
        id: "start",
        label: t("start"),
        disabled: pending || !on,
        ...(on ? {} : { title: t("enable-first") }),
        variant: "outline" as const,
        onClick: onStart,
      },
    ],
  };
}
function ruleToggleProps(
  canUpdate: boolean,
  source: Row,
  b: Bindings,
  page: Page,
  on: boolean,
  toggle: (r: Row, next: boolean) => void,
) {
  if (!canUpdate) return {};
  return {
    toggle: {
      checked: on,
      label: workflowTitle(source, b),
      disabled: page.pending,
      onChange: (next: boolean) => {
        toggle(source, next);
      },
    },
    onOpen: () => {
      page.edit(source);
    },
  };
}
function ruleRowControls(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  byId: Map<string, Row>,
): (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined {
  const [toggle, start] = [toggleRule(b, page), startRun(ctx, b, page)];
  const canUpdate = available(ctx, b.operations?.rule?.update);
  const canStart = available(ctx, b.operations?.run?.start);
  return (row) => {
    const source = byId.get(typeof row.id === "string" ? row.id : "");
    if (!source) return undefined;
    const on = isRuleEnabled(b, source);
    return {
      ...ruleToggleProps(canUpdate, source, b, page, on, toggle),
      subtitle: ruleDescription(source, b, ctx),
      ...ruleStartActions(canStart, on, page.pending, () => {
        start(source);
      }),
    };
  };
}
function automationTableProps(
  b: Bindings,
  page: Page,
  sourceId: string,
  entityKind: string,
  columns: readonly string[],
  rows: readonly Record<string, string>[],
  rowControls: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined,
): UiCollectionViewProps {
  return {
    data: {
      format: "row-set",
      version: "1.0.0",
      source: { entityKind: sourceId, id: sourceId },
      entityKind,
      idField: "id",
      titleField: "name",
      total: rows.length,
      offset: 0,
      limit: rows.length || 1,
      rows,
      view: { display: "table", density: "normal", columns },
    },
    views: [],
    fields: [
      { key: "name", label: labelOf(b, "name"), format: "text", sortable: false },
      { key: "status", label: t("result"), format: "text", sortable: false },
      { key: columns[2] ?? "startedAt", label: t("started"), format: "text", sortable: false },
    ],
    state: { search: page.query, offset: 0, limit: rows.length || 1, busy: page.pending },
    allowed: [],
    onIntent: () => {},
    rowControls,
    badgeColumns: ["status"],
    statusVariants: attentionVariants(b),
    compact: true,
    hideChrome: true,
  };
}
function buildRulesView(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  shown: readonly Row[],
  latest: Map<string, Row>,
): UiCollectionViewProps {
  const byId = new Map(shown.map((r) => [fText(r, b.ruleFields?.id), r]));
  const rows = shown.map((row) => {
    const id = fText(row, b.ruleFields?.id);
    const run = latest.get(id);
    const status = run ? statusText(b, runStatusOf(b, run)) : "";
    const lastRun = run ? formatDate(fText(run, b.runFields?.startedAt)) : "";
    return { id, name: workflowTitle(row, b), status, lastRun };
  });
  return automationTableProps(
    b,
    page,
    "automation-rules",
    "automation-rule",
    ["name", "status", "lastRun"],
    rows,
    ruleRowControls(ctx, b, page, byId),
  );
}
function runRowControls(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  byId: Map<string, Row>,
): (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined {
  const cancel = cancelRun(b, page);
  const canCancel = available(ctx, b.operations?.run?.cancel);
  return (row) => {
    const source = byId.get(typeof row.id === "string" ? row.id : "");
    if (!source || !canCancel || !isCancellable(b, runStatusOf(b, source))) return undefined;
    return {
      actions: [
        {
          id: "cancel",
          label: t("cancel"),
          disabled: page.pending,
          variant: "outline" as const,
          onClick: () => {
            cancel(source);
          },
        },
      ],
    };
  };
}
function buildRunsView(ctx: UiComponentContext, b: Bindings, page: Page, shown: readonly Row[]): UiCollectionViewProps {
  const byId = new Map(shown.map((r) => [fText(r, b.runFields?.id), r]));
  const rulesById = new Map((page.data?.rules ?? []).map((r) => [fText(r, b.ruleFields?.id), r]));
  const rows = shown.map((row) => ({
    id: fText(row, b.runFields?.id),
    name: runTitle(row, rulesById.get(fText(row, b.runFields?.ruleId)), b),
    status: statusText(b, runStatusOf(b, row)),
    startedAt: formatDate(fText(row, b.runFields?.startedAt)),
  }));
  return automationTableProps(
    b,
    page,
    "automation-runs",
    "automation-run",
    ["name", "status", "startedAt"],
    rows,
    runRowControls(ctx, b, page, byId),
  );
}
function Items({
  ctx,
  b,
  page,
  shown,
  runs,
}: ViewProps & { readonly shown: readonly Row[]; readonly runs: readonly Row[] }) {
  const CollectionView = ctx.component<UiCollectionViewProps>("ui.collection-view");
  const viewProps =
    page.tab === "rules"
      ? buildRulesView(ctx, b, page, shown, latestRuns(runs, b))
      : buildRunsView(ctx, b, page, shown);
  return <CollectionView {...viewProps} />;
}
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
  const shown = all.filter((row) => visible(row, page, b, ctx));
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
function ErrorToast({ ctx, page }: { readonly ctx: UiComponentContext; readonly page: Page }) {
  if (!page.failed) return null;
  const [Alert, Button] = [ctx.component<UiAlertProps>("ui.alert"), ctx.component<UiButtonProps>("ui.button")];
  return (
    <Alert
      data-testid="automation-toast"
      className="fixed bottom-4 right-4 z-[4000] max-w-md shadow-[var(--shadow-medium)]"
      variant="problem"
      title={t("write-error")}
    >
      <div className="flex items-start justify-between gap-3">
        <span>{page.errorReason ?? t("write-error")}</span>
        <Button type="button" variant="ghost" size="sm" onClick={page.dismissError} aria-label={t("close")}>
          ×
        </Button>
      </div>
    </Alert>
  );
}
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
      <ErrorToast ctx={ctx} page={page} />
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
