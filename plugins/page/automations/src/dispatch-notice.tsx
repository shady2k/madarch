import { useEffect, useMemo, useState } from "react";
import { localization } from "@madarch/contract-i18n";
import type { OperationDispatch, UiAlertProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { conditionMatches, fieldValue, setField } from "./dispatch-model.ts";
import { type JsonObject, type JsonValue } from "@madarch/contract-ui";

type Json = JsonValue | undefined;

type Availability = NonNullable<OperationDispatch["availability"]>;
type Row = JsonObject;
type ProbeResult = { status: "idle" | "loading" | "blocked" | "error" } | { status: "ready"; details: Json };

function probeInput(availability: Availability, input: Json): Row {
  let args: Row = {};
  for (const path of availability.forward ?? []) {
    const value = fieldValue(input, path);
    if (value !== undefined) args = setField(args, path, value);
  }
  return args;
}

function localeText(schema: OperationDispatch, key: string | undefined): string | undefined {
  if (!key) return undefined;
  const lang = localization()?.language().split("-")[0] ?? "en";
  return schema.locales[lang]?.[key] ?? schema.locales.en?.[key];
}

async function probe(
  invoke: UiComponentContext["invoke"],
  availability: Availability,
  args: Row,
  signal: AbortSignal,
): Promise<ProbeResult> {
  const result = (await invoke(availability.operation, args, signal)) as Json;
  if (
    fieldValue(result, availability.problemPath) ||
    (availability.readyPath && fieldValue(result, availability.readyPath) !== true)
  )
    return { status: "blocked" };
  const details =
    availability.details && ((await invoke(availability.details.operation, {}, signal).catch(() => undefined)) as Json);
  return { status: "ready", details };
}

export function useDispatchAvailability(ctx: UiComponentContext, schema: OperationDispatch, input: Json): ProbeResult {
  const availability = schema.availability;
  const { invoke, signal } = ctx;
  const active = availability && (!availability.when || conditionMatches(availability.when, input));
  const key = JSON.stringify(active ? probeInput(availability, input) : {});
  const scope = useMemo(
    () => ({ invoke, signal, availability, key, active }),
    [invoke, signal, availability, key, active],
  );
  const [state, setState] = useState<{ scope: typeof scope; result: ProbeResult }>();
  useEffect(() => {
    if (!scope.active || !scope.availability) return;
    const controller = new AbortController();
    const request = AbortSignal.any([scope.signal, controller.signal]);
    void probe(scope.invoke, scope.availability, JSON.parse(scope.key) as Row, request).then(
      (result) => {
        if (!request.aborted) setState({ scope, result });
      },
      () => {
        if (!request.aborted) setState({ scope, result: { status: "error" } });
      },
    );
    return () => {
      controller.abort();
    };
  }, [scope]);
  if (!active) return { status: "idle" };
  return state?.scope === scope ? state.result : { status: "loading" };
}

function detailText(schema: OperationDispatch, details: Availability["details"], result: Json) {
  return details?.fields
    .flatMap(({ label, path }) => {
      const value = fieldValue(result, path);
      const title = localeText(schema, label);
      return title && typeof value === "string" && value.trim() ? [`${title}: ${value}`] : [];
    })
    .join(" · ");
}

function noticeTitle(schema: OperationDispatch, availability: Availability, status: ProbeResult["status"]) {
  if (status === "ready") return localeText(schema, availability.details?.label);
  if (status === "loading") return localeText(schema, availability.loadingHint);
  if (status === "error") return localeText(schema, availability.errorHint ?? availability.hint);
  return localeText(schema, availability.hint);
}

function AvailabilityAction({
  ctx,
  schema,
  availability,
  status,
}: {
  readonly ctx: UiComponentContext;
  readonly schema: OperationDispatch;
  readonly availability: Availability;
  readonly status: ProbeResult["status"];
}) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const action = availability.action;
  const label = localeText(schema, status === "ready" ? availability.readyActionLabel : action?.label);
  return action && label && status !== "loading" ? (
    <Button href={action.href} variant="outline" size="sm">
      {label}
    </Button>
  ) : null;
}

export function DispatchAvailability({
  ctx,
  schema,
  result,
}: {
  readonly ctx: UiComponentContext;
  readonly schema: OperationDispatch;
  readonly result: ProbeResult;
}) {
  const availability = schema.availability;
  if (!availability || result.status === "idle") return null;
  const title = noticeTitle(schema, availability, result.status);
  if (!title) return null;
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const details = result.status === "ready" ? detailText(schema, availability.details, result.details) : undefined;
  return (
    <div className="min-w-0" data-testid="dispatch-availability">
      <Alert
        {...(result.status === "blocked" || result.status === "error" ? { variant: "warning" } : {})}
        title={title}
      >
        {details ? <div>{details}</div> : null}
        <AvailabilityAction ctx={ctx} schema={schema} availability={availability} status={result.status} />
      </Alert>
    </div>
  );
}
