import { useEffect, useState } from "react";
import {
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { localization } from "@madarch/contract-i18n";
import { t } from "./messages.ts";

const actions = {
  list: "connections.list",
  types: "connections.types",
  connect: "connections.connect",
  remove: "connections.remove",
};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const translated = (v: unknown) => {
  const labels = record(v);
  const lang = localization()?.language().split("-")[0] ?? "en";
  return text(labels?.[lang] ?? labels?.en);
};
const items = (v: unknown) => {
  const rows = record(v)?.items;
  return Array.isArray(rows) ? (rows as unknown[]).map(record).filter((item) => item !== undefined) : [];
};
function useConnections(context: UiComponentContext, afterWrite: () => void) {
  const [rows, setRows] = useState<ReturnType<typeof items>>();
  const [types, setTypes] = useState<ReturnType<typeof items>>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, context.signal]);
    void Promise.all([context.invoke(actions.list, {}, signal), context.invoke(actions.types, {}, signal)]).then(
      ([list, kinds]) => {
        if (!signal.aborted) {
          setRows(items(list));
          setTypes(items(kinds));
        }
      },
      () => {
        if (!signal.aborted) setError(true);
      },
    );
    return () => {
      ac.abort();
    };
  }, [context]);
  async function write(op: string, params: unknown) {
    setError(false);
    setBusy(true);
    try {
      const result = record(await context.invoke(op, params, context.signal));
      if (result?.outcome !== "committed") throw new Error("Source change failed");
      setRows(items(await context.invoke(actions.list, {}, context.signal)));
      afterWrite();
    } catch {
      if (!context.signal.aborted) setError(true);
    } finally {
      setBusy(false);
    }
  }
  return { rows, types, error, busy, write };
}
const has = (context: UiComponentContext, op: string) => context.operations.some(({ name }) => name === op);
type State = ReturnType<typeof useConnections>;
export function Connections({ context }: { context: UiComponentContext }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const [open, setOpen] = useState(() => context.route?.[1] === "connect");
  const close = () => {
    setOpen(false);
  };
  const state = useConnections(context, close);
  const connect = (type: string, location: string) => {
    void state.write(actions.connect, { type, location });
  };
  return (
    <>
      {has(context, actions.connect) &&
        (open ? (
          <ConnectForm context={context} types={state.types} busy={state.busy} cancel={close} connect={connect} />
        ) : (
          <Button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            {t("connect")}
          </Button>
        ))}
      {state.error && <Alert variant="problem">{t("access-error")}</Alert>}
      {state.rows?.length === 0 && <Alert>{t("empty")}</Alert>}
      {state.rows?.map((row) => (
        <SourceCard key={text(row.id)} context={context} state={state} row={row} />
      ))}
    </>
  );
}
function SourceCard({
  context,
  state,
  row,
}: {
  context: UiComponentContext;
  state: State;
  row: Record<string, unknown>;
}) {
  const Card = context.component("ui.card");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const title = translated(state.types.find(({ id }) => id === row.connectorId)?.displayNames);
  const meta = [title, text(row.branch), text(row.commit), text(row.remoteAddress)].filter(Boolean).join(" · ");
  const nested = Array.isArray(row.alternatives) && row.alternatives.length > 0;
  return (
    <Card
      title={text(row.displayName)}
      meta={meta}
      content={
        <>
          {nested && (
            <Alert>
              {t("nested")} {(row.alternatives as string[]).join(", ")}
            </Alert>
          )}
          {has(context, actions.remove) && <RemoveButton context={context} state={state} id={row.id} />}
        </>
      }
    />
  );
}

type FormProps = {
  context: UiComponentContext;
  types: ReturnType<typeof items>;
  busy: boolean;
  cancel: () => void;
  connect: (type: string, location: string) => void;
};

function TypeField({
  context,
  types,
  id,
  busy,
  choose,
  reset,
}: {
  context: UiComponentContext;
  types: ReturnType<typeof items>;
  id: string;
  busy: boolean;
  choose: (value: string) => void;
  reset: () => void;
}) {
  const { component: ui } = context;
  const Field = ui<UiFormFieldProps>("ui.form-field");
  const Choice = ui<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Field label={t("type")}>
      <Choice
        label={t("type")}
        value={id}
        options={types.map((item) => ({ value: text(item.id), label: translated(item.displayNames) }))}
        onChange={(next) => {
          choose(next);
          reset();
        }}
        {...(busy ? { disabledReason: t("loading") } : {})}
      />
    </Field>
  );
}

function ConnectActions({
  context,
  disabled,
  busy,
  cancel,
}: {
  context: UiComponentContext;
  disabled: boolean;
  busy: boolean;
  cancel: () => void;
}) {
  const { component: ui } = context;
  const Actions = ui<UiFormActionsProps>("ui.form-actions");
  const Button = ui<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" disabled={disabled}>
        {t("connect")}
      </Button>
      <Button type="button" variant="outline" disabled={busy} onClick={cancel}>
        {t("cancel")}
      </Button>
    </Actions>
  );
}

function connectSubmit(
  e: { preventDefault: () => void },
  id: string,
  value: string,
  busy: boolean,
  connect: FormProps["connect"],
  setSubmitted: (value: boolean) => void,
): void {
  e.preventDefault();
  setSubmitted(true);
  if (id && value.trim() && !busy) connect(id, value.trim());
}

function connectHandler(
  id: string,
  value: string,
  busy: boolean,
  connect: FormProps["connect"],
  setSubmitted: (value: boolean) => void,
) {
  return (e: { preventDefault: () => void }) => {
    connectSubmit(e, id, value, busy, connect, setSubmitted);
  };
}

function ConnectForm({ context, types, busy, cancel, connect }: FormProps) {
  const [selected, choose] = useState("");
  const [value, change] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const type = types.find(({ id }) => id === selected) ?? types[0];
  const id = text(type?.id);
  const locationError = submitted && value.trim() === "" ? t("location-required") : undefined;
  const { component: ui } = context;
  const Form = ui<UiFormProps>("ui.form");
  const Layout = ui<UiFormLayoutProps>("ui.form-layout");
  const submit = connectHandler(id, value, busy, connect, setSubmitted);
  return (
    <Form aria-label={t("connect")} onSubmit={submit}>
      <Layout>
        <TypeField
          context={context}
          types={types}
          id={id}
          busy={busy}
          choose={choose}
          reset={() => {
            change("");
            setSubmitted(false);
          }}
        />
        {type && (
          <Location
            context={context}
            field={translated(type.locationLabels)}
            value={value}
            busy={busy}
            error={locationError}
            change={change}
          />
        )}
        <ConnectActions context={context} disabled={busy || !id} busy={busy} cancel={cancel} />
      </Layout>
    </Form>
  );
}

function Location({
  context,
  field,
  value,
  busy,
  error,
  change,
}: {
  context: UiComponentContext;
  field: string;
  value: string;
  busy: boolean;
  error?: string | undefined;
  change: (v: string) => void;
}) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field
      label={field}
      placeholder={t("location-placeholder")}
      hint={t("location-hint")}
      {...(error !== undefined ? { error } : {})}
    >
      <Input
        value={value}
        disabled={busy}
        onChange={(e) => {
          change(e.target.value);
        }}
      />
    </Field>
  );
}

function RemoveButton({ context, state, id }: { context: UiComponentContext; state: State; id: unknown }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="outline"
      disabled={state.busy}
      onClick={() => {
        void state.write(actions.remove, { id });
      }}
    >
      {t("disconnect")}
    </Button>
  );
}
