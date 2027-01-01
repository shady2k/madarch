import { useRef, useState } from "react";
import {
  showToast,
  type OperationDispatch,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormLayoutProps,
  type UiFormProps,
  jsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import { DispatchFields, fieldMenu, fieldValue, normalizeDispatchInput, setField, textField } from "./dispatch.tsx";
import { DispatchAvailability, useDispatchAvailability } from "./dispatch-notice.tsx";
import { fieldVisible, validNumberField } from "./dispatch-model.ts";
import { t, tKey } from "./messages.ts";
import { useEventCatalog, useWorkspaceTimeZone, type Page } from "./model.ts";
import { available, fText, isRuleEnabled, type Bindings, type Row, type EventOption } from "./rows.tsx";
import { ScheduleHelper } from "./schedule.tsx";
import { SourceControl, useSourceField } from "./source.tsx";

type Json = JsonValue | undefined;

export type ViewProps = { ctx: UiComponentContext; b: Bindings; page: Page; id: string };
type FormProps = ViewProps & {
  rule: Row;
  schema: OperationDispatch;
  operation: string;
  settings: boolean;
  onDone?: ((run?: Row) => void) | undefined;
};
const modes = ["manual", "event", "schedule"] as const;
const defaultTrigger = (trigger: Row) => (trigger.topic ? "event" : trigger.cron ? "schedule" : "manual");
const ruleInput = (b: Bindings, rule: Row) => jsonObject(rule[b.ruleFields?.input ?? ""]) ?? {};
const ruleTrigger = (b: Bindings, rule: Row) => jsonObject(rule[b.ruleFields?.trigger ?? ""]) ?? {};
function initialInput(ctx: UiComponentContext, b: Bindings, rule: Row, schema: OperationDispatch, settings: boolean) {
  const base = normalizeDispatchInput(ctx.operations, schema, ruleInput(b, rule));
  const selection = schema.sourceSelection;
  const source = settings ? undefined : new URLSearchParams(location.hash.split("?")[1] ?? "").get("source");
  if (!selection || !source || fieldValue(base, selection.path)) return base;
  return setField(base, selection.path, source);
}
const triggerFields = (trigger: Row) => ({ topic: fText(trigger, "topic"), cron: fText(trigger, "cron") });
const hasText = (value: Json) => typeof value === "string" && value.trim() !== "";
const validTrigger = (mode: string, fields: ReturnType<typeof triggerFields>) =>
  mode === "manual" || (mode === "event" ? hasText(fields.topic) : hasText(fields.cron));

type BatchState = {
  readonly queued: readonly string[];
  readonly pending: readonly string[];
};
type StartResult = { readonly ok: boolean; readonly run?: Row; readonly batch?: BatchState };

async function runStartBatch(
  page: Page,
  op: string | undefined,
  id: string,
  revision: string,
  normalized: Row,
  selection: NonNullable<OperationDispatch["sourceSelection"]>,
  sourceIds: readonly string[],
  alreadyQueued: readonly string[],
): Promise<StartResult> {
  const queuedSet = new Set(alreadyQueued);
  const remaining = sourceIds.filter((sourceId) => !queuedSet.has(sourceId));
  for (const sourceId of remaining) {
    const result = await page.invokeResult(op, {
      id,
      revision,
      input: setField(normalized, selection.path, sourceId),
    });
    if (!result.ok) {
      page.dismissError();
      return {
        ok: false,
        batch: {
          queued: sourceIds.filter((item) => queuedSet.has(item)),
          pending: sourceIds.filter((item) => !queuedSet.has(item)),
        },
      };
    }
    queuedSet.add(sourceId);
  }
  return { ok: true };
}

async function runStart(
  page: Page,
  op: string | undefined,
  id: string,
  revision: string,
  normalized: Row,
  selection: OperationDispatch["sourceSelection"],
  sourceIds?: readonly string[],
  alreadyQueued: readonly string[] = [],
): Promise<StartResult> {
  if (selection && sourceIds && sourceIds.length > 0) {
    return runStartBatch(page, op, id, revision, normalized, selection, sourceIds, alreadyQueued);
  }
  const result = await page.invokeResult(op, { id, revision, input: normalized }, false, () => t("start-error"));
  const run = jsonObject(jsonObject(result.response)?.value);
  return { ok: result.ok, ...(run ? { run } : {}) };
}

function recordBatch(
  result: StartResult,
  sourceIds: readonly string[] | undefined,
  queuedRef: { current: readonly string[] },
) {
  if (result.batch) {
    queuedRef.current = result.batch.queued;
    return;
  }
  if (result.ok && sourceIds && sourceIds.length > 0) {
    queuedRef.current = [];
  }
}

async function startRuleRun(
  page: Page,
  op: string | undefined,
  id: string,
  revision: string,
  normalized: Row,
  selection: OperationDispatch["sourceSelection"],
  sourceIds: readonly string[] | undefined,
  queuedRef: { current: readonly string[] },
): Promise<StartResult> {
  const result = await runStart(page, op, id, revision, normalized, selection, sourceIds, queuedRef.current);
  recordBatch(result, sourceIds, queuedRef);
  return result;
}

function saveWorkflowSettings(
  { page, b, rule, id, operation }: FormProps,
  op: string | undefined,
  revision: string,
  input: Row,
  trigger: Row,
) {
  return page.invoke(op, {
    id,
    revision,
    input,
    operation,
    name: fText(rule, b.ruleFields?.name),
    enabled: isRuleEnabled(b, rule),
    trigger,
  });
}

function useWorkflowForm(props: FormProps & { timeZone: string }) {
  const { ctx, b, rule, page, id, schema, settings, timeZone } = props;
  const [input, change] = useState(() => initialInput(ctx, b, rule, schema, settings));
  const trigger = ruleTrigger(b, rule);
  const [mode, setMode] = useState(() => defaultTrigger(trigger));
  const [fields, setFields] = useState(() => triggerFields(trigger));
  const queuedRef = useRef<readonly string[]>([]);
  const op = settings ? b.operations?.rule?.update : b.operations?.run?.start;
  const valid = !settings || validTrigger(mode, fields);
  async function submit(
    sourceIds?: readonly string[],
    rows?: readonly Row[] | null,
  ): Promise<{ readonly ok: boolean; readonly run?: Row }> {
    const revision = fText(rule, b.ruleFields?.revision);
    const normalized = normalizeDispatchInput(ctx.operations, schema, input);
    if (!settings) {
      const result = await startRuleRun(
        page,
        op,
        id,
        revision,
        normalized,
        schema.sourceSelection,
        sourceIds,
        queuedRef,
      );
      if (result.batch) notifyBatchFailure(result.batch, rows);
      return result;
    }
    const { topic, cron } = fields;
    const trigger = mode === "event" ? { topic } : mode === "schedule" ? { cron, timeZone } : { manual: true };
    return { ok: await saveWorkflowSettings(props, op, revision, normalized, trigger) };
  }
  return { input, change, mode, setMode, fields, setFields, op, valid, submit };
}

type TriggerProps = {
  ctx: UiComponentContext;
  state: ReturnType<typeof useWorkflowForm>;
  timeZone: string;
  eventOptions: readonly EventOption[];
  preview?: string | undefined;
  disabled: boolean;
};
function topicOptions(eventOptions: readonly EventOption[], current: string): readonly EventOption[] {
  const value = current.trim();
  if (!value || eventOptions.some((option) => option.value === value)) return eventOptions;
  return [{ value, label: t("event-unavailable") }, ...eventOptions];
}
function topicError(mode: string, topic: Json): string | undefined {
  return mode === "event" && !hasText(topic) ? t("topic-required") : undefined;
}
function cronError(mode: string, cron: Json): string | undefined {
  return mode === "schedule" && !hasText(cron) ? t("cron-required") : undefined;
}
type TopicFieldProps = Pick<TriggerProps, "ctx" | "state" | "eventOptions" | "disabled"> & {
  readonly hasCatalog: boolean;
};
function TopicField({ ctx, state, eventOptions, disabled, hasCatalog }: TopicFieldProps) {
  const changeTopic = (value: Json) => {
    if (typeof value === "string") state.setFields((fields) => ({ ...fields, topic: value }));
  };
  const error = topicError(state.mode, state.fields.topic);
  const meta = {
    hint: t("topic-hint"),
    placeholder: t("topic-placeholder"),
    required: true,
    ...(error !== undefined ? { error } : {}),
  };
  if (!hasCatalog)
    return textField({ ctx, label: t("topic"), value: state.fields.topic, change: changeTopic, disabled, ...meta });
  const options = topicOptions(eventOptions, state.fields.topic);
  return fieldMenu(ctx, t("topic"), state.fields.topic, options, changeTopic, disabled, meta);
}
function Trigger({ ctx, state, timeZone, eventOptions, preview, disabled }: TriggerProps) {
  const pickMode = (value: string) => {
    const mode = modes.find((item) => item === value);
    if (mode) state.setMode(mode);
  };
  const changeCron = (cron: string) => {
    state.setFields((fields) => ({ ...fields, cron }));
  };
  const hasCatalog = available(ctx, "events.catalog") && eventOptions.length > 0;
  const modeItems = modes.map((value) => ({ value, label: tKey(value, value) }));
  return (
    <>
      {fieldMenu(ctx, t("trigger"), state.mode, modeItems, pickMode, disabled, { required: true })}
      {state.mode === "event" && (
        <TopicField ctx={ctx} state={state} eventOptions={eventOptions} disabled={disabled} hasCatalog={hasCatalog} />
      )}
      {state.mode === "schedule" && (
        <ScheduleHelper
          ctx={ctx}
          cron={state.fields.cron}
          timeZone={timeZone}
          preview={preview}
          disabled={disabled}
          error={cronError(state.mode, state.fields.cron)}
          change={changeCron}
        />
      )}
    </>
  );
}
type TriggerSectionProps = TriggerProps & { readonly settings: boolean };
function TriggerSection({ settings, ...props }: TriggerSectionProps) {
  if (!settings) return null;
  return <Trigger {...props} />;
}
type SourceSectionProps = {
  readonly ctx: UiComponentContext;
  readonly control: ReturnType<typeof useSourceField>["control"];
  readonly disabled: boolean;
};
function SourceSection({ ctx, control, disabled }: SourceSectionProps) {
  if (!control) return null;
  return <SourceControl ctx={ctx} {...control} disabled={disabled} />;
}
const missingInput = (schema: OperationDispatch, input: Row) =>
  schema.fields.some((field) => {
    if (!fieldVisible(field, input)) return false;
    const value = fieldValue(input, field.path);
    return field.type === "string" && field.required ? !hasText(value) : !validNumberField(field, value);
  });
const formLabels = (settings: boolean): readonly [string, string] =>
  settings ? [t("save"), t("settings")] : [t("start"), t("parameters")];
const formDisabled = (page: Page, settings: boolean, b: Bindings, rule: Row) =>
  page.pending || (!settings && !isRuleEnabled(b, rule));
const formInvalid = (state: ReturnType<typeof useWorkflowForm>, source: ReturnType<typeof useSourceField>) =>
  !state.valid || !source.ready || missingInput(source.schema, state.input);
const canSubmit = (disabled: boolean, invalid: boolean) => !disabled && !invalid;
function submitForm(
  event: { preventDefault: () => void },
  ready: boolean,
  state: ReturnType<typeof useWorkflowForm>,
  settings: boolean,
  onDone?: (run?: Row) => void,
  sourceIds?: readonly string[],
  rows?: readonly Row[] | null,
) {
  event.preventDefault();
  if (!ready) return;
  void state.submit(sourceIds, rows).then((result) => {
    if (result.ok && !settings) onDone?.(result.run);
  });
}
function sourceLabel(rows: readonly Row[] | null | undefined, id: string): string {
  const row = rows?.find((item) => fText(item, "id") === id);
  return fText(row, "displayName") || id;
}

function formatBatchMessage(batch: BatchState, rows: readonly Row[] | null | undefined): string {
  const format = (ids: readonly string[]) => ids.map((item) => sourceLabel(rows, item)).join(", ");
  if (batch.queued.length > 0) {
    return t("batch-partial", { queued: format(batch.queued), pending: format(batch.pending) });
  }
  return t("batch-failed", { pending: format(batch.pending) });
}

function notifyBatchFailure(batch: BatchState, rows: readonly Row[] | null | undefined): void {
  if (batch.pending.length === 0) return;
  showToast({ variant: "alert", message: formatBatchMessage(batch, rows) });
}

const STICKY_RUN_ACTIONS_CLASS =
  "fixed inset-x-2 bottom-0 z-20 border-t border-line bg-page px-5 py-3 sm:sticky sm:inset-x-auto sm:px-0";

function WorkflowActions({
  ctx,
  label,
  ready,
  stickyRunActions,
}: {
  ctx: UiComponentContext;
  label: string;
  ready: boolean;
  stickyRunActions?: boolean;
}) {
  const Actions = ctx.component<UiFormActionsProps>("ui.form-actions");
  const Button = ctx.component<UiButtonProps>("ui.button");
  return (
    <Actions {...(stickyRunActions ? { className: STICKY_RUN_ACTIONS_CLASS } : {})}>
      <Button type="submit" disabled={!ready} {...(stickyRunActions ? { className: "w-full sm:w-auto" } : {})}>
        {label}
      </Button>
    </Actions>
  );
}

function WorkflowSource({
  ctx,
  control,
  disabled,
}: {
  ctx: UiComponentContext;
  control: ReturnType<typeof useSourceField>["control"];
  disabled: boolean;
}) {
  if (!control) return null;
  return (
    <div className="min-w-0" data-testid="workflow-source-block">
      <SourceSection ctx={ctx} control={control} disabled={disabled} />
    </div>
  );
}

function useWorkflowView(props: FormProps) {
  const { ctx, schema, page, settings, b, rule } = props;
  const timeZone = useWorkspaceTimeZone(ctx);
  const eventOptions = useEventCatalog(ctx);
  const state = useWorkflowForm({ ...props, timeZone });
  const source = useSourceField(ctx, schema, state, !settings);
  const disabled = formDisabled(page, settings, b, rule);
  const availability = useDispatchAvailability(ctx, source.schema, state.input);
  const blocked = availability.status !== "idle" && availability.status !== "ready";
  const invalid = formInvalid(state, source) || (!settings && blocked);
  const ready = canSubmit(disabled, invalid);
  const [label, formLabel] = formLabels(settings);
  return {
    ctx,
    settings,
    b,
    timeZone,
    eventOptions,
    state,
    source,
    availability,
    disabled,
    invalid,
    ready,
    label,
    formLabel,
  };
}

type WorkflowView = ReturnType<typeof useWorkflowView>;

function makeTriggerProps(view: WorkflowView): TriggerSectionProps {
  return {
    settings: view.settings,
    ctx: view.ctx,
    state: view.state,
    timeZone: view.timeZone,
    eventOptions: view.eventOptions,
    preview: view.b.operations?.schedule?.preview,
    disabled: view.disabled,
  };
}

function WorkflowFormBody(view: WorkflowView & { onDone?: (() => void) | undefined }) {
  const { ctx, settings, state, source, disabled, invalid, ready, label, formLabel } = view;
  const Form = ctx.component<UiFormProps>("ui.form");
  const Layout = ctx.component<UiFormLayoutProps>("ui.form-layout");
  return (
    <Form
      aria-label={formLabel}
      embedded={!settings}
      focusInvalid={!disabled && invalid}
      onSubmit={(event) => {
        submitForm(event, ready, state, settings, view.onDone, source.sourceIds, source.control?.rows);
      }}
    >
      <Layout {...(settings ? {} : { className: "max-w-[760px] gap-3! pb-20 sm:pb-0" })}>
        <TriggerSection {...makeTriggerProps(view)} />
        <WorkflowSource ctx={ctx} control={source.control} disabled={disabled} />
        <DispatchFields
          ctx={ctx}
          schema={source.schema}
          input={state.input}
          change={state.change}
          disabled={disabled}
          availabilityNotice={<DispatchAvailability ctx={ctx} schema={source.schema} result={view.availability} />}
        />
        <WorkflowActions ctx={ctx} label={label} ready={ready} stickyRunActions={!settings} />
      </Layout>
    </Form>
  );
}

export function WorkflowForm(props: FormProps) {
  const view = useWorkflowView(props);
  if (!available(view.ctx, view.state.op)) return null;
  return <WorkflowFormBody {...view} onDone={props.onDone} />;
}
