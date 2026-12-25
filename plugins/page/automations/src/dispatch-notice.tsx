import { useEffect, useRef, useState } from "react";
import { localization } from "@madarch/contract-i18n";
import type { OperationDispatch, UiAlertProps, UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { conditionMatches, fieldValue, setField } from "./dispatch-model.ts";

type Availability = NonNullable<OperationDispatch["availability"]>;
type Row = Record<string, unknown>;

function probeInput(availability: Availability, input: unknown): Row {
  let args: Row = {};
  for (const path of availability.forward ?? []) {
    const value = fieldValue(input, path);
    if (value !== undefined) args = setField(args, path, value);
  }
  return args;
}
function localeText(schema: OperationDispatch, key: string): string | undefined {
  const lang = localization()?.language().split("-")[0] ?? "en";
  return schema.locales[lang]?.[key] ?? schema.locales.en?.[key];
}
function useBlockedByAvailability(ctx: UiComponentContext, schema: OperationDispatch, input: unknown): boolean {
  const availability = schema.availability;
  const active = Boolean(availability && (!availability.when || conditionMatches(availability.when, input)));
  const args = active && availability ? probeInput(availability, input) : {};
  const key = JSON.stringify(args);
  const argsRef = useRef(args);
  argsRef.current = args;
  const [state, setState] = useState<{ readonly key: string; readonly blocked: boolean }>();
  useEffect(() => {
    if (!availability || !active) {
      setState(undefined);
      return;
    }
    let cancelled = false;
    const operation = availability.operation;
    const problemPath = availability.problemPath;
    void ctx.invoke(operation, argsRef.current, ctx.signal).then(
      (result) => {
        if (!cancelled) setState({ key, blocked: Boolean(fieldValue(result, problemPath)) });
      },
      () => {
        if (!cancelled) setState(undefined);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [active, availability, ctx, key]);
  return active && state?.key === key && state.blocked;
}
export function DispatchAvailability({
  ctx,
  schema,
  input,
}: {
  readonly ctx: UiComponentContext;
  readonly schema: OperationDispatch;
  readonly input: unknown;
}) {
  const blocked = useBlockedByAvailability(ctx, schema, input);
  const availability = schema.availability;
  if (!blocked || !availability) return null;
  const hint = localeText(schema, availability.hint);
  if (!hint) return null;
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const action = availability.action;
  const actionLabel = action ? localeText(schema, action.label) : undefined;
  return (
    <div className="min-w-0" data-testid="dispatch-availability">
      <Alert variant="warning" title={hint}>
        {action && actionLabel ? (
          <Button href={action.href} variant="outline" size="sm">
            {actionLabel}
          </Button>
        ) : null}
      </Alert>
    </div>
  );
}
