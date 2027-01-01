import {
  connectionsConnectOperation as connectSource,
  connectionsListOperation,
  connectionsRemoveOperation as removeSource,
  connectionsTypesOperation,
} from "@madarch/contract-fill";
import { useEffect, useState } from "react";
import {
  fillTarget,
  record,
  resolveSourceReferences,
  showToast,
  staticCollection,
  type JsonObject,
  type JsonValue,
  jsonObject,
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
  type UiPageHeaderProps,
  type UiRowAction,
} from "@madarch/contract-ui";
import { readOperationErrorCode, type OperationErrorCode, type TypedOperation } from "@madarch/contract-operations";
import { localization } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { ServerFolderPicker } from "./folder-picker.tsx";

const actions = {
  folders: "connections.folders",
  preview: "connections.preview",
};
const text = (v: JsonValue | undefined) => (typeof v === "string" ? v : "");
const translated = (v: JsonValue | undefined) => {
  const labels = jsonObject(v);
  const lang = localization()?.language().split("-")[0] ?? "en";
  return text(labels?.[lang] ?? labels?.en);
};
function reportWriteFailure(op: string, code: OperationErrorCode | undefined, fieldError: (message: string) => void) {
  if (
    op === connectSource.name &&
    (code === "validation" || code === "source_absolute_path_required" || code === "source_git_url_invalid")
  ) {
    fieldError(t(code));
    return;
  }
  showToast({
    variant: "alert",
    message: t(code ?? (op === connectSource.name ? "connect-error" : "disconnect-error")),
  });
}

function readFailure(signal: AbortSignal) {
  if (!signal.aborted) showToast({ variant: "alert", message: t("unavailable") });
}

function useLoadConnections(
  context: UiComponentContext,
  setRows: (rows: readonly JsonObject[]) => void,
  setTypes: (types: readonly JsonObject[]) => void,
) {
  useEffect(() => {
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, context.signal]);
    const ops = {
      invoke: (name: string, input: Parameters<UiComponentContext["invoke"]>[1]) => context.invoke(name, input, signal),
    };
    void Promise.all([connectionsListOperation.call(ops, {}), connectionsTypesOperation.call(ops, {})]).then(
      ([list, kinds]) => {
        if (!signal.aborted) {
          setRows(list.items);
          setTypes(kinds.items);
        }
      },
      () => {
        readFailure(signal);
      },
    );
    return () => {
      ac.abort();
    };
  }, [context, setRows, setTypes]);
}

function useConnections(context: UiComponentContext, afterWrite: () => void) {
  const [rows, setRows] = useState<readonly JsonObject[]>();
  const [types, setTypes] = useState<readonly JsonObject[]>([]);
  const [fieldError, setFieldError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useLoadConnections(context, setRows, setTypes);
  async function write<Input, Output extends boolean | JsonObject | undefined>(
    op: TypedOperation<Input, Output>,
    params: Input,
  ) {
    setFieldError(undefined);
    setBusy(true);
    const { signal } = context;
    try {
      const result = await op.call({ invoke: (name, input) => context.invoke(name, input, signal) }, params);
      if (!result) throw new Error("Source change failed");
      afterWrite();
      await connectionsListOperation.call({ invoke: (name, input) => context.invoke(name, input, signal) }, {}).then(
        (list) => {
          setRows(list.items);
        },
        () => {
          readFailure(signal);
        },
      );
    } catch (failure) {
      if (!signal.aborted) reportWriteFailure(op.name, readOperationErrorCode(failure), setFieldError);
    } finally {
      setBusy(false);
    }
  }
  return { rows, types, fieldError, setFieldError, busy, write };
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
  const connect = (type: string, location: string, name?: string, branch?: string) => {
    void state.write(connectSource, { type, location, ...(name ? { name } : {}), ...(branch ? { branch } : {}) });
  };
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const canConnect = has(context, connectSource.name);
  if (canConnect && open) {
    return (
      <section className="grid gap-3">
        <PageHeader title={t("connect")} />
        <ConnectForm context={context} state={state} cancel={close} connect={connect} />
      </section>
    );
  }
  return (
    <section className="grid gap-3">
      <PageHeader title={t("title")} />
      {canConnect && (
        <Button
          type="button"
          onClick={() => {
            state.setFieldError(undefined);
            setOpen(true);
          }}
        >
          {t("connect")}
        </Button>
      )}
      {state.rows?.length === 0 && <Alert>{t("empty")}</Alert>}
      {state.rows?.length ? <SourceCollection context={context} state={state} rows={state.rows} /> : null}
    </section>
  );
}

function sourceRows(rows: NonNullable<State["rows"]>, { types }: State) {
  return rows.map((row) => ({
    id: text(row.id),
    title: text(row.displayName),
    meta: [
      translated(types.find(({ id }) => id === row.connectorId)?.displayNames),
      text(row.branch),
      text(row.remoteAddress),
    ]
      .filter(Boolean)
      .join(" · "),
    commit: text(row.commit),
    alternatives: Array.isArray(row.alternatives)
      ? row.alternatives.filter((value): value is string => typeof value === "string").join(", ")
      : "",
  }));
}

function sourceActions(context: UiComponentContext, state: State, id: string): readonly UiRowAction[] {
  const fill = fillTarget(context);
  const result: UiRowAction[] = [];
  if (fill) result.push({ id: "fill", label: t("fill"), href: fill, variant: "default" });
  if (has(context, removeSource.name))
    result.push({
      id: "disconnect",
      label: t("disconnect"),
      disabled: state.busy,
      onClick: () => {
        void state.write(removeSource, { id });
      },
    });
  return result;
}

type SourceLinks = Awaited<ReturnType<typeof resolveSourceReferences>>;

function useSourceLinks(context: UiComponentContext, rows: NonNullable<State["rows"]>) {
  const [resolved, setResolved] = useState<ReadonlyMap<string, SourceLinks>>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void Promise.all(
      rows.map(
        async (row) =>
          [
            text(row.id),
            await resolveSourceReferences(context, text(row.repositoryName), text(row.commit), signal),
          ] as const,
      ),
    ).then((entries) => {
      if (!signal.aborted) setResolved(new Map(entries));
    });
    return () => {
      controller.abort();
    };
  }, [context, rows]);
  return resolved;
}

function SourceSubtitle({
  context,
  details,
  commit,
  href,
}: {
  context: UiComponentContext;
  details: string;
  commit: string;
  href: string | undefined;
}) {
  const Link = context.component<UiButtonProps>("ui.button");
  return (
    <>
      {details}
      {details && commit ? " · " : null}
      {href ? (
        <Link href={href} variant="link" size="content" className="max-w-full whitespace-normal break-all underline">
          {commit}
        </Link>
      ) : (
        commit
      )}
    </>
  );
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
  const resolved = useSourceLinks(context, rows);
  return (
    <Collection
      {...staticCollection({ entityKind: "page", id: "sources" }, sourceRows(rows, state), [
        { key: "title", label: t("title") },
      ])}
      rowControls={(row) => {
        const links = resolved?.get(text(row.id));
        const href = links?.repository?.href;
        const details = [text(row.meta), row.alternatives ? `${t("nested")} ${text(row.alternatives)}` : ""]
          .filter(Boolean)
          .join(" · ");
        return {
          ...(href ? { href } : {}),
          subtitle: (
            <SourceSubtitle
              context={context}
              details={details}
              commit={text(row.commit)}
              href={links?.revision?.href}
            />
          ),
          actions: sourceActions(context, state, text(row.id)),
        };
      }}
    />
  );
}

type FormProps = {
  context: UiComponentContext;
  state: State;
  cancel: () => void;
  connect: (type: string, location: string, name?: string, branch?: string) => void;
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

function useLocalPreview(context: UiComponentContext, id: string, value: string) {
  const [preview, setPreview] = useState<{ location: string; branch: string; commit: string }>();
  const [checking, setChecking] = useState(false);
  async function checkLocal() {
    const location = value.trim();
    if (!location || checking) return;
    setChecking(true);
    setPreview(undefined);
    try {
      const result = record(await context.invoke(actions.preview, { type: id, location }, context.signal));
      if (result) {
        const { branch, commit } = result;
        setPreview({
          location,
          branch: typeof branch === "string" ? branch : "",
          commit: typeof commit === "string" ? commit : "",
        });
      }
    } catch {
      setPreview({ location, branch: "", commit: "" });
    } finally {
      setChecking(false);
    }
  }
  return { preview, checking, checkLocal };
}
function LocalPreview({
  context,
  id,
  value,
  busy,
}: {
  context: UiComponentContext;
  id: string;
  value: string;
  busy: boolean;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const { preview, checking, checkLocal } = useLocalPreview(context, id, value);
  return has(context, actions.preview) ? (
    <>
      <Button
        type="button"
        variant="outline"
        className="sm:justify-self-start"
        disabled={busy || checking || !value.trim()}
        onClick={() => {
          void checkLocal();
        }}
      >
        {t("check-local")}
      </Button>
      {preview?.location === value.trim() && (
        <p role="status">
          {preview.commit
            ? `${t("repository-found")} · ${preview.branch || "HEAD"} · ${preview.commit.slice(0, 7)}`
            : t("repository-not-found")}
        </p>
      )}
    </>
  ) : null;
}

function LocationMode({
  context,
  remote,
  setRemote,
  changeLocation,
}: {
  context: UiComponentContext;
  remote: boolean;
  setRemote: (v: boolean) => void;
  changeLocation: (v: string) => void;
}) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Field label={t("location-mode")}>
      <Choice
        label={t("location-mode")}
        value={remote ? "remote" : "local"}
        options={[
          { value: "local", label: t("local-folder") },
          { value: "remote", label: t("remote-git") },
        ]}
        onChange={(mode) => {
          setRemote(mode === "remote");
          changeLocation("");
        }}
      />
    </Field>
  );
}
type ConnectFieldsProps = {
  context: UiComponentContext;
  state: State;
  input: ReturnType<typeof useConnectInput>;
  remote: boolean;
  setRemote: (v: boolean) => void;
  name: string;
  setName: (v: string) => void;
  branch: string;
  setBranch: (v: string) => void;
  canRemote: boolean;
};
function SourceText({
  context,
  busy,
  field,
  value,
  change,
}: {
  context: UiComponentContext;
  busy: boolean;
  field: string;
  value: string;
  change: (v: string) => void;
}) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field label={t(field)}>
      <Input
        value={value}
        disabled={busy}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
    </Field>
  );
}
function locationLabel(canRemote: boolean, remote: boolean, labels: JsonValue | undefined) {
  return canRemote ? t(remote ? "repository-url" : "local-folder") : translated(labels);
}
function ConnectFields(props: ConnectFieldsProps) {
  const { context, state, input, remote, setRemote, name, setName, branch, setBranch, canRemote } = props;
  const { type, id, value, changeLocation } = input;
  const { busy, fieldError } = state;
  return (
    <>
      {canRemote && <LocationMode {...{ context, remote, setRemote, changeLocation }} />}
      <SourceText {...{ context, busy }} field="source-name" value={name} change={setName} />
      {type && (
        <Location
          {...{ context, value, busy }}
          remote={canRemote && remote}
          field={locationLabel(canRemote, remote, type.locationLabels)}
          error={fieldError}
          change={changeLocation}
        />
      )}
      {canRemote && !remote && <LocalPreview key={id} {...{ context, id, value, busy }} />}
      {canRemote && remote && (
        <SourceText {...{ context, busy }} field="source-branch" value={branch} change={setBranch} />
      )}
    </>
  );
}
function ConnectForm({ context, state, cancel, connect }: FormProps) {
  const { types, busy, fieldError, setFieldError } = state;
  const input = useConnectInput(state);
  const { type, id, value, changeType } = input;
  const [remote, setRemote] = useState(false);
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const canRemote = type?.supportsRemote === true;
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
        if (value.trim()) connect(id, value.trim(), name.trim(), canRemote && remote ? branch.trim() : undefined);
        else setFieldError(t("location-required"));
      }}
    >
      <Layout>
        <SourceTypeField {...{ context, types, busy, id }} change={changeType} />
        <ConnectFields {...{ context, state, input, remote, setRemote, name, setName, branch, setBranch, canRemote }} />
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
  readonly remote: boolean;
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
      {!p.remote && has(context, actions.folders) ? (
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
  remote,
  value,
  busy,
  error,
  change,
}: {
  context: UiComponentContext;
  field: string;
  remote: boolean;
  value: string;
  busy: boolean;
  error: string | undefined;
  change: (v: string) => void;
}) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field
      label={field}
      placeholder={remote ? "https://example.org/team/repo.git" : t("location-placeholder")}
      hint={t(remote ? "remote-location-hint" : "location-hint")}
      {...(error !== undefined ? { error } : {})}
    >
      <LocationControl {...{ context, value, busy, remote, change }} />
    </Field>
  );
}
