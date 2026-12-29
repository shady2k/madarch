import { localization } from "@madarch/contract-i18n";
import { WorkflowPage } from "./workflow.tsx";
import {
  hashHref,
  type JsonValue,
  type UiAlertProps,
  type UiAutomationWorkspaceProps,
  type UiPageLoadingProps,
  type UiButtonProps,
  type UiCollectionRowControls,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiReactComponentProps,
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
  isRuleEnabled,
  ruleTrigger,
  ruleAction,
  runStatusOf,
  statusText,
  statusVariant,
  workflowTitle,
  type Bindings,
  type Row,
} from "./rows.tsx";
import { automationTableProps, useRunsView } from "./table-view.ts";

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
  const id = fText(r, b.runFields?.id);
  void page.invoke(b.operations?.run?.cancel, { id }, true, cancelRunError(b, id));
};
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
      subtitle: [ruleTrigger(source, b, page.eventOptions), ruleAction(source, b, ctx)].filter(Boolean).join(" → "),
      ...ruleStartActions(canStart, on, page.pending, () => {
        start(source);
      }),
    };
  };
}
function ruleDate(raw: string) {
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat(localization()?.language(), { dateStyle: "short", timeStyle: "short" }).format(ms);
}
function ruleTiming(b: Bindings, rule: Row, run: Row | undefined) {
  const started = ruleDate(fText(run, b.runFields?.startedAt));
  const next = ruleDate(fText(rule, b.ruleFields?.nextRunAt));
  return [t(isRuleEnabled(b, rule) ? "enabled" : "paused"), started, next ? `${t("next-run")} · ${next}` : ""]
    .filter(Boolean)
    .join(" · ");
}
function buildRulesView(
  ctx: UiComponentContext,
  b: Bindings,
  page: Page,
  shown: readonly Row[],
  latest: ReadonlyMap<string, Row>,
): UiCollectionViewProps {
  const byId = new Map(shown.map((r) => [fText(r, b.ruleFields?.id), r]));
  const rows = shown.map((row) => {
    const id = fText(row, b.ruleFields?.id);
    const run = latest.get(id);
    const status = run ? runStatusOf(b, run) : "";
    return {
      id,
      name: workflowTitle(row, b),
      timing: ruleTiming(b, row, run),
      lastRun: run ? statusText(b, status) : t("never-run"),
      variant: statusVariant(b, status),
    };
  });
  return {
    ...automationTableProps(
      b,
      page,
      "automation-rules",
      "automation-rule",
      ["name", "timing", "lastRun"],
      rows,
      ruleRowControls(ctx, b, page, byId),
      "lastRun",
    ),
    compact: false,
    summaryList: true,
    statusIcons: false,
  };
}
function Items({
  ctx,
  b,
  page,
  shown,
  latest,
}: ViewProps & { readonly shown: readonly Row[]; readonly latest: ReadonlyMap<string, Row> }) {
  const CollectionView = ctx.component<UiCollectionViewProps>("ui.collection-view");
  const runProps = useRunsView(ctx, b, page, page.tab === "runs" ? shown : [], cancelRun(b, page));
  const viewProps = page.tab === "rules" ? buildRulesView(ctx, b, page, shown, latest) : runProps;
  return <CollectionView {...viewProps} />;
}
function ListBody({
  ctx,
  b,
  page,
  shown,
  latest,
  reset,
}: ViewProps & {
  readonly shown: readonly Row[];
  readonly latest: ReadonlyMap<string, Row>;
  readonly reset: () => void;
}) {
  if (!shown.length) return <EmptyState context={ctx} tab={page.tab} filtered reset={reset} />;
  return <Items ctx={ctx} b={b} page={page} shown={shown} latest={latest} />;
}
function Rows({ ctx, b, page }: ViewProps) {
  const data = page.data;
  const [PageLoading, Alert] = [
    ctx.component<UiPageLoadingProps>("ui.page-loading"),
    ctx.component<UiAlertProps>("ui.alert"),
  ];
  if (data === undefined) return <PageLoading label={t("loading")} variant="strip" />;
  if (data === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  const [all, isRule] = [data[page.tab], page.tab === "rules"];
  const reset = () => {
    page.setQuery("");
    page.setFilter(false);
  };
  if (!all.length) return <EmptyState context={ctx} tab={page.tab} filtered={false} reset={reset} />;
  const latest = latestRuns(data.runs, b);
  const shown = all.filter((row) => visible(row, page, b, ctx, latest));
  const FilterBar = ctx.component("ui.filter-bar");
  const count = t("count", { shown: String(shown.length), total: String(all.length) });
  return (
    <>
      <FilterBar
        collapsible
        placeholder={isRule ? t("find-rule") : t("find-run")}
        searchLabel={isRule ? t("search") : undefined}
        searchHelp={isRule ? t("find-rule-help") : undefined}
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
      <ListBody ctx={ctx} b={b} page={page} shown={shown} latest={latest} reset={reset} />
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
  const [Workspace, Alert] = [
    ctx.component<UiAutomationWorkspaceProps>("ui.automation-workspace"),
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
    <Workspace
      title={t("title")}
      tabs={items}
      activeTab={page.tab}
      onSelectTab={page.select}
      actions={createBtn(ctx, b, page)}
      notice={<ErrorToast ctx={ctx} page={page} />}
    >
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
    </Workspace>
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
