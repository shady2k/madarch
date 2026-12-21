import {
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentType,
  type UiComponentContext,
  type UiInputProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { RuleEditor } from "./editor.tsx";
import { usePage, type Page } from "./model.ts";
import { t } from "./messages.ts";
import { available, RuleRow, RunRow, ruleDescription, text, type Row } from "./rows.tsx";
function Toolbar({
  context,
  page,
  shown,
  total,
}: {
  readonly context: UiComponentContext;
  readonly page: Page;
  readonly shown: number;
  readonly total: number;
}) {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const label = page.tab === "rules" ? t("find-rule") : t("find-run");
  return (
    <div className="my-4 flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1 max-w-md">
        <Input
          type="search"
          aria-label={label}
          placeholder={label}
          value={page.query}
          onChange={({ target }) => {
            page.setQuery(target.value);
          }}
        />
      </div>
      <span className="shrink-0 whitespace-nowrap text-sm opacity-75">
        {t("count", { shown: String(shown), total: String(total) })}
      </span>
      <RunFilter Button={Button} page={page} />
    </div>
  );
}
function RunFilter({ Button, page }: { readonly Button: UiComponentType<UiButtonProps>; readonly page: Page }) {
  return (
    <div className="ml-auto">
      <Button
        variant="outline"
        size="sm"
        aria-pressed={page.filter}
        onClick={() => {
          page.setFilter(!page.filter);
        }}
      >
        {page.filter ? (page.tab === "rules" ? t("enabled") : t("running")) : t("filter")}
      </Button>
    </div>
  );
}
function visible(row: Row, page: Page): boolean {
  const active = page.tab === "rules" ? row.enabled === true : row.status === "running" || row.status === "queued";
  const haystack = [text(row.name), ruleDescription(row)].join(" ").toLowerCase();
  return (!page.filter || active) && haystack.includes(page.query.trim().toLowerCase());
}
function Rows({ context, page }: { readonly context: UiComponentContext; readonly page: Page }) {
  const data = page.data;
  const Skeleton = context.component<{ label: string }>("ui.skeleton");
  const Alert = context.component<UiAlertProps>("ui.alert");
  if (data === undefined) return <Skeleton label={t("loading")} />;
  if (data === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  const all = data[page.tab];
  const shown = all.filter((row) => visible(row, page));
  return (
    <>
      <Toolbar context={context} page={page} total={all.length} shown={shown.length} />
      {shown.length === 0 && <p>{t("empty")}</p>}
      <Items context={context} page={page} shown={shown} runs={data.runs} />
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
function Items({
  context,
  page,
  shown,
  runs,
}: {
  readonly context: UiComponentContext;
  readonly page: Page;
  readonly shown: readonly Row[];
  readonly runs: readonly Row[];
}) {
  const latest = latestRuns(runs);
  return (
    <ul className="m-0 list-none p-0">
      {page.tab === "rules"
        ? shown.map((row) => (
            <RuleRow
              key={text(row.ruleId)}
              row={row}
              context={context}
              pending={page.pending}
              latest={latest.get(text(row.ruleId))}
              edit={page.edit}
              start={(rule) => void page.invoke("automation.run.start", { id: rule.ruleId, revision: rule.revision })}
            />
          ))
        : shown.map((run) => (
            <RunRow
              key={text(run.runId)}
              run={run}
              context={context}
              pending={page.pending}
              cancel={(row) => void page.invoke("automation.run.cancel", { id: row.runId })}
            />
          ))}
    </ul>
  );
}
function tabItems() {
  return [
    { id: "rules", label: t("rules") },
    { id: "runs", label: t("runs") },
  ];
}
export default function Automations({ context }: UiReactComponentProps) {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const Button = context.component<UiButtonProps>("ui.button");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const page = usePage(context);
  const create = available(context, "automation.rule.create") ? (
    <Button
      size="sm"
      onClick={() => {
        page.edit({});
      }}
    >
      + {t("create")}
    </Button>
  ) : undefined;
  return (
    <section className="mx-auto w-full min-w-0 px-2">
      <Header title={t("title")} actions={create}>
        <Tabs activeId={page.tab} label={t("title")} onSelect={page.select} items={tabItems()} />
      </Header>
      {page.failed && <Alert variant="problem">{t("write-error")}</Alert>}
      <Rows context={context} page={page} />
      {page.editor && (
        <RuleEditor
          context={context}
          rule={page.editor}
          close={() => {
            page.edit(undefined);
          }}
          saved={() => {
            page.edit(undefined);
            page.refresh();
          }}
        />
      )}
    </section>
  );
}
