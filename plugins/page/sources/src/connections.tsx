import { useEffect, useState } from "react";
import {
  fillTarget,
  record,
  showToast,
  staticCollection,
  type UiCollectionViewProps,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiInputProps,
  type UiOfflineActionProps,
  type UiRowAction,
} from "@madarch/contract-ui";
import { readOperationErrorCode } from "@madarch/contract-operations";
import { localization } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { ServerFolderPicker } from "./folder-picker.tsx";

const actions = {
  list: "connections.list",
  types: "connections.types",
  connect: "connections.connect",
  remove: "connections.remove",
  folders: "connections.folders",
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
function reportWriteFailure(op: string, failure: unknown, fieldError: (message: string) => void) {
  const code = readOperationErrorCode(failure);
  if (
    op === actions.connect &&
    (code === "validation" || code === "source_absolute_path_required" || code === "source_git_url_invalid")
  ) {
    fieldError(t(code));
    return;
  }
  showToast({ variant: "alert", message: t(code ?? (op === actions.connect ? "connect-error" : "disconnect-error")) });
}

function readFailure(signal: AbortSignal) {
  if (!signal.aborted) showToast({ variant: "alert", message: t("unavailable") });
}

function useLoadConnections(
  context: UiComponentContext,
  setRows: (rows: ReturnType<typeof items>) => void,
  setTypes: (types: ReturnType<typeof items>) => void,
  setOffline: (offline: boolean) => void,
) {
  useEffect(() => {
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, context.signal]);
    void Promise.all([context.invoke(actions.list, {}, signal), context.invoke(actions.types, {}, signal)]).then(
      ([list, kinds]) => {
        if (!signal.aborted) {
          setRows(items(list));
          setTypes(items(kinds));
          setOffline(false);
        }
      },
      () => {
        readFailure(signal);
        if (!signal.aborted) setOffline(true);
      },
    );
    return () => {
      ac.abort();
    };
  }, [context, setRows, setTypes, setOffline]);
}

function useConnections(context: UiComponentContext, afterWrite: () => void) {
  const [rows, setRows] = useState<ReturnType<typeof items>>();
  const [types, setTypes] = useState<ReturnType<typeof items>>([]);
  const [fieldError, setFieldError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  useLoadConnections(context, setRows, setTypes, setOffline);
  async function write(op: string, params: unknown) {
    setFieldError(undefined);
    setBusy(true);
    const { signal } = context;
    try {
      const result = record(await context.invoke(op, params, signal));
      if (result?.outcome !== "committed") throw new Error("Source change failed");
      afterWrite();
      await context.invoke(actions.list, {}, signal).then(
        (list) => {
          setRows(items(list));
        },
        () => {
          readFailure(signal);
        },
      );
    } catch (failure) {
      if (!signal.aborted) reportWriteFailure(op, failure, setFieldError);
    } finally {
      setBusy(false);
    }
  }
  return { rows, types, fieldError, setFieldError, busy, offline, write };
}
const has = (context: UiComponentContext, op: string) => context.operations.some(({ name }) => name === op);
type State = ReturnType<typeof useConnections>;
export function Connections({ context }: { context: UiComponentContext }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const OfflineAction = context.component<UiOfflineActionProps>("ui.offline-action");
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
          <ConnectForm context={context} state={state} cancel={close} connect={connect} />
        ) : (
          <OfflineAction offline={state.offline}>
            <Button
              type="button"
              disabled={state.offline}
              onClick={() => {
                state.setFieldError(undefined);
                setOpen(true);
              }}
            >
              {t("connect")}
            </Button>
          </OfflineAction>
        ))}
      {state.rows?.length === 0 && <Alert>{t("empty")}</Alert>}
      {state.rows?.length ? <SourceCollection context={context} state={state} rows={state.rows} /> : null}
    </>
  );
}

function sourceRows(rows: NonNullable<State["rows"]>, { types }: State) {
  return rows.map((row) => ({
    id: text(row.id),
    title: text(row.displayName),
    meta: [
      translated(types.find(({ id }) => id === row.connectorId)?.displayNames),
      text(row.branch),
      text(row.commit),
      text(row.remoteAddress),
    ]
      .filter(Boolean)
      .join(" · "),
    alternatives: Array.isArray(row.alternatives)
      ? row.alternatives.filter((value): value is string => typeof value === "string").join(", ")
      : "",
  }));
}

function sourceActions(context: UiComponentContext, state: State, id: unknown): readonly UiRowAction[] {
  const fill = fillTarget(context);
  const result: UiRowAction[] = [];
  if (fill) result.push({ id: "fill", label: t("fill"), href: fill, variant: "default" });
  if (has(context, actions.remove))
    result.push({
      id: "disconnect",
      label: t("disconnect"),
      disabled: state.busy,
      onClick: () => {
        void state.write(actions.remove, { id });
      },
    });
  return result;
}

function SourceCollection({
  context,
  state,
  rows,
}: {
  context: UiComponentContext;
  state: State;
  rows: NonNullable<State["rows"]>;
}) {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  return (
    <Collection
      {...staticCollection({ entityKind: "page", id: "sources" }, sourceRows(rows, state), [
        { key: "title", label: t("title") },
      ])}
      rowControls={(row) => ({
        subtitle: [text(row.meta), row.alternatives ? `${t("nested")} ${text(row.alternatives)}` : ""]
          .filter(Boolean)
          .join(" · "),
        actions: sourceActions(context, state, row.id),
      })}
    />
  );
}

type FormProps = {
  context: UiComponentContext;
  state: State;
  cancel: () => void;
  connect: (type: string, location: string) => void;
};
function useConnectInput(state: State) {
  const { types, setFieldError } = state;
  const [selected, choose] = useState("");
  const [value, change] = useState("");
  const type = types.find(({ id }) => id === selected) ?? types[0];
  const changeLocation = (next: string) => {
    change(next);
    setFieldError(undefined);
  };
  const changeType = (next: string) => {
    choose(next);
    changeLocation("");
  };
  return { type, id: text(type?.id), value, changeLocation, changeType };
}

function ConnectForm({ context, state, cancel, connect }: FormProps) {
  const { types, busy, fieldError, setFieldError } = state;
  const { type, id, value, changeLocation, changeType } = useConnectInput(state);
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Form
      aria-label={t("connect")}
      focusInvalid={Boolean(fieldError) && !busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!id || busy) return;
        if (value.trim()) connect(id, value.trim());
        else setFieldError(t("location-required"));
      }}
    >
      <Layout>
        <SourceTypeField {...{ context, types, busy, id }} change={changeType} />
        {type && (
          <Location
            {...{ context, value, busy }}
            field={translated(type.locationLabels)}
            error={fieldError}
            change={changeLocation}
          />
        )}
        <Actions>
          <Button type="submit" disabled={busy || !id}>
            {t("connect")}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={cancel}>
            {t("cancel")}
          </Button>
        </Actions>
      </Layout>
    </Form>
  );
}

function SourceTypeField({
  context,
  types,
  busy,
  id,
  change,
}: Pick<State, "types" | "busy"> & {
  context: UiComponentContext;
  id: string;
  change: (value: string) => void;
}) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Field label={t("type")}>
      <Choice
        label={t("type")}
        labelled
        className="sm:w-auto"
        value={id}
        options={types.map((item) => ({ value: text(item.id), label: translated(item.displayNames) }))}
        onChange={change}
        {...(busy ? { disabledReason: t("loading") } : {})}
      />
    </Field>
  );
}

type LocationControlProps = {
  readonly context: UiComponentContext;
  readonly id?: string;
  readonly value: string;
  readonly busy: boolean;
  readonly placeholder?: string;
  readonly "aria-invalid"?: boolean;
  readonly "aria-describedby"?: string;
  readonly change: (v: string) => void;
};

function LocationControl(p: LocationControlProps) {
  const { context, busy, change } = p;
  const Input = context.component<UiInputProps>("ui.input");
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-stretch gap-2">
      <Input
        {...(p.id !== undefined ? { id: p.id } : {})}
        className="min-w-0 flex-1"
        data-testid="source-location"
        placeholder={p.placeholder ?? t("location-placeholder")}
        value={p.value}
        disabled={busy}
        {...(p["aria-describedby"] !== undefined ? { "aria-describedby": p["aria-describedby"] } : {})}
        {...(p["aria-invalid"] ? { "aria-invalid": true } : {})}
        onChange={(e) => {
          change(e.target.value);
        }}
      />
      {has(context, actions.folders) ? (
        <ServerFolderPicker
          context={context}
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          onSelect={(next) => {
            change(next);
            setPickerOpen(false);
          }}
          disabled={busy}
        />
      ) : null}
    </div>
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
  error: string | undefined;
  change: (v: string) => void;
}) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field
      label={field}
      placeholder={t("location-placeholder")}
      hint={t("location-hint")}
      {...(error !== undefined ? { error } : {})}
    >
      <LocationControl {...{ context, value, busy, change }} />
    </Field>
  );
}
