import { useEffect, useState } from "react";
import {
  hashHref,
  record,
  type OperationDispatch,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormProps,
  type UiPageHeaderProps,
  type UiSkeletonProps,
} from "@madarch/contract-ui";
import { DispatchFields, fieldValue, menu, setField, textField } from "./dispatch.tsx";
import { t, tKey } from "./messages.ts";
import type { Page } from "./model.ts";
import {
  available,
  EmptyState,
  fText,
  isRuleEnabled,
  RunRow,
  workflowTitle,
  type Bindings,
  type Row,
} from "./rows.tsx";

type ViewProps = { ctx: UiComponentContext; b: Bindings; page: Page; id: string };
type FormProps = ViewProps & { rule: Row; schema: OperationDispatch; operation: string; settings: boolean };
const modes = ["manual", "event", "schedule"] as const;
const defaultTrigger = (trigger: Row) => (trigger.topic ? "event" : trigger.cron ? "schedule" : "manual");
const ruleInput = (b: Bindings, rule: Row) => record(rule[b.ruleFields?.input ?? ""]) ?? {};
const ruleTrigger = (b: Bindings, rule: Row) => record(rule[b.ruleFields?.trigger ?? ""]) ?? {};
const triggerFields = (trigger: Row) => ({
  topic: fText(trigger, "topic"),
  cron: fText(trigger, "cron"),
  timeZone: fText(trigger, "timeZone") || "UTC",
});
const validTrigger = (mode: string, fields: ReturnType<typeof triggerFields>) =>
  mode === "manual" || (mode === "event" ? hasText(fields.topic) : hasText(fields.cron) && hasText(fields.timeZone));
const hasText = (value: unknown) => typeof value === "string" && value.trim() !== "";

function useWorkflowForm({ b, rule, page, id, operation, settings }: FormProps) {
  const [input, change] = useState(() => ruleInput(b, rule));
  const trigger = ruleTrigger(b, rule);
  const [mode, setMode] = useState(() => defaultTrigger(trigger));
  const [fields, setFields] = useState(() => triggerFields(trigger));
  const op = settings ? b.operations?.rule?.update : b.operations?.run?.start;
  const valid = !settings || validTrigger(mode, fields);
  function submit() {
    const revision = fText(rule, b.ruleFields?.revision);
    const base = { id, revision, input };
    if (!settings) return page.invoke(op, base);
    const { topic, cron, timeZone } = fields;
    return page.invoke(op, {
      ...base,
      operation,
      name: fText(rule, b.ruleFields?.name),
      enabled: isRuleEnabled(b, rule),
      trigger: mode === "event" ? { topic } : mode === "schedule" ? { cron, timeZone } : { manual: true },
    });
  }
  return { input, change, mode, setMode, fields, setFields, op, valid, submit };
}

type TriggerProps = { ctx: UiComponentContext; state: ReturnType<typeof useWorkflowForm>; disabled: boolean };
function triggerField(
  { ctx, state, disabled }: TriggerProps,
  key: keyof TriggerProps["state"]["fields"],
  label: string,
) {
  return textField({
    ctx,
    label: tKey(label, label),
    value: state.fields[key],
    change: (value) => {
      if (typeof value === "string") state.setFields((fields) => ({ ...fields, [key]: value }));
    },
    disabled,
  });
}
function Trigger(props: TriggerProps) {
  const { ctx, state, disabled } = props;
  return (
    <>
      {menu(
        ctx,
        t("trigger"),
        state.mode,
        modes.map((value) => ({ value, label: tKey(value, value) })),
        (value) => {
          const mode = modes.find((m) => m === value);
          if (mode) state.setMode(mode);
        },
        disabled,
      )}
      {state.mode === "event" && triggerField(props, "topic", "topic")}
      {state.mode === "schedule" && (
        <>
          {triggerField(props, "cron", "cron")}
          {triggerField(props, "timeZone", "time-zone")}
        </>
      )}
    </>
  );
}

const missingInput = (schema: OperationDispatch, input: Row) =>
  schema.fields.some((field) => field.type === "string" && field.required && !hasText(fieldValue(input, field.path)));
const canSubmit = (disabled: boolean, invalid: boolean) => !disabled && !invalid;
const formLabels = (settings: boolean): readonly [string, string] =>
  settings ? [t("save"), t("settings")] : [t("start"), t("parameters")];
function useSourceOptions(ctx: UiComponentContext, operation?: string) {
  const [result, set] = useState<Row[] | null>();
  useEffect(() => {
    if (!operation) return;
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, ctx.signal]);
    void ctx.invoke(operation, {}, signal).then(
      (reply) => {
        const items = record(reply)?.items;
        if (!signal.aborted)
          set(Array.isArray(items) ? (items as unknown[]).map(record).filter((item) => item !== undefined) : null);
      },
      () => {
        if (!signal.aborted) set(null);
      },
    );
    return () => {
      ac.abort();
    };
  }, [ctx, operation]);
  return result;
}
type ControlProps = {
  ctx: UiComponentContext;
  rows: Row[] | null | undefined;
  selection: NonNullable<OperationDispatch["sourceSelection"]>;
  selected: Row | undefined;
  change: (id: string) => void;
  disabled: boolean;
};
function SourceControl({ ctx, rows, selection, selected, change, disabled }: ControlProps) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  if (rows === undefined) return <Alert>{t("loading")}</Alert>;
  if (rows === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  if (!rows.length)
    return (
      <Button
        type="button"
        onClick={() => {
          location.hash = hashHref(selection.page, "connect");
        }}
      >
        {t("connect-source")}
      </Button>
    );
  return menu(
    ctx,
    t("choose-source"),
    fText(selected, "id"),
    [
      { value: "", label: t("choose-source") },
      ...rows.map((row) => ({ value: fText(row, "id"), label: fText(row, "displayName") })),
    ],
    change,
    disabled,
  );
}
function useSourceField(ctx: UiComponentContext, schema: OperationDispatch, state: ReturnType<typeof useWorkflowForm>) {
  const selection = schema.sourceSelection;
  const sources = useSourceOptions(ctx, selection?.operation);
  const selected = selection && sources?.find(({ id }) => id === fieldValue(state.input, selection.path));
  const shownSchema =
    selection && (!selected || typeof selected.commit !== "string")
      ? { ...schema, fields: schema.fields.filter(({ path }) => path[0] !== selection.path[0]) }
      : schema;
  if (!selection) return { schema, ready: true };
  const change = (id: string) => {
    state.change(setField(setField(state.input, selection.path.slice(0, -1), {}), selection.path, id || undefined));
  };
  return { schema: shownSchema, ready: Boolean(selected), control: { rows: sources, selection, selected, change } };
}
function WorkflowForm(props: FormProps) {
  const { ctx, schema, page, settings, b, rule } = props;
  const state = useWorkflowForm(props);
  const Form = ctx.component<UiFormProps>("ui.form");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const source = useSourceField(ctx, schema, state);
  const invalid = !state.valid || !source.ready || missingInput(source.schema, state.input);
  const disabled = page.pending || (!settings && !isRuleEnabled(b, rule));
  const ready = canSubmit(disabled, invalid);
  const [label, formLabel] = formLabels(settings);
  if (!available(ctx, state.op)) return null;
  return (
    <Form
      aria-label={formLabel}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void state.submit();
      }}
    >
      {settings && <Trigger ctx={ctx} state={state} disabled={disabled} />}
      {source.control && <SourceControl ctx={ctx} {...source.control} disabled={disabled} />}
      <DispatchFields ctx={ctx} schema={source.schema} input={state.input} change={state.change} disabled={disabled} />
      <Button type="submit" disabled={!ready}>
        {label}
      </Button>
    </Form>
  );
}

function History({ ctx, b, page, id }: ViewProps) {
  const Card = ctx.component("ui.card");
  const runs = page.data?.runs.filter((run) => fText(run, b.runFields?.ruleId) === id) ?? [];
  const rows = runs.map((row) => ({
    key: fText(row, b.runFields?.id),
    content: (
      <RunRow
        row={row}
        ctx={ctx}
        b={b}
        pending={page.pending}
        cancel={() => {
          void page.invoke(b.operations?.run?.cancel, { id: fText(row, b.runFields?.id) });
        }}
      />
    ),
  }));
  return (
    <Card
      title={t("history")}
      variant="reading"
      rows={rows}
      content={
        !rows.length ? <EmptyState context={ctx} tab="runs" filtered={false} reset={() => undefined} /> : undefined
      }
    />
  );
}

function WorkflowBody(props: Omit<FormProps, "settings">) {
  const { ctx, b, rule, id } = props;
  const [settings, setSettings] = useState(false);
  const Button = ctx.component<UiButtonProps>("ui.button");
  return (
    <>
      {available(ctx, b.operations?.rule?.update) && (
        <Button
          variant="outline"
          aria-pressed={settings}
          onClick={() => {
            setSettings(!settings);
          }}
        >
          {settings ? t("parameters") : t("settings")}
        </Button>
      )}
      <WorkflowForm
        key={`${id}:${fText(rule, b.ruleFields?.revision)}:${String(settings)}`}
        {...props}
        settings={settings}
      />
      <History {...props} />
    </>
  );
}

function WorkflowContent({ props, rule }: { props: ViewProps; rule: Row | undefined }) {
  const { ctx, b, page } = props;
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const Skeleton = ctx.component<UiSkeletonProps>("ui.skeleton");
  if (page.data === undefined) return <Skeleton label={t("loading")} />;
  if (page.data === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  const operation = fText(rule, b.ruleFields?.operation);
  const schema = ctx.operations.find((op) => op.name === operation)?.dispatch;
  if (!rule || !schema) return <Alert variant="problem">{t("workflow-missing")}</Alert>;
  return (
    <>
      {page.failed && <Alert variant="problem">{t("write-error")}</Alert>}
      <WorkflowBody {...props} rule={rule} operation={operation} schema={schema} />
    </>
  );
}

export function WorkflowPage(props: ViewProps) {
  const { ctx, b, page, id } = props;
  const Header = ctx.component<UiPageHeaderProps>("ui.page-header");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const prefix = ctx.route?.[0];
  const rule = page.data?.rules.find((r) => fText(r, b.ruleFields?.id) === id);
  const title = rule ? workflowTitle(rule, b) : t("title");
  return (
    <>
      <Header
        title={title}
        actions={
          prefix ? (
            <Button href={hashHref(prefix)} variant="outline" size="sm">
              {t("back")}
            </Button>
          ) : undefined
        }
      />
      <WorkflowContent props={props} rule={rule} />
    </>
  );
}
