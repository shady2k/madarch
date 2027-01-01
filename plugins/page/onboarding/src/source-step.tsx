import { connectionsConnectOperation, connectionsListOperation } from "@madarch/contract-fill";
import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  showToast,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  type JsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import { readOperationErrorCode } from "@madarch/contract-operations";
import { ConnectForm, type ConnectSourceInput } from "./connect-form.tsx";
import { FillOffer } from "./fill-offer.tsx";
import { goHash } from "./hash.ts";
import { t } from "./messages.ts";
import { OnboardingCard } from "./shell.tsx";
import { localized, useSourceTypes, type SourceTypeOption, type SourceTypesState } from "./source-types.ts";

type Json = JsonValue | undefined;

interface ConnectedSource {
  readonly id: string;
  readonly name: string;
  readonly typeId?: string;
  readonly typeLabel: string;
  readonly location: string;
}

interface Connection {
  readonly busy: boolean;
  readonly fieldError: string | undefined;
  readonly setFieldError: (message: string | undefined) => void;
  readonly connected?: ConnectedSource;
  readonly connect: (input: ConnectSourceInput) => void;
}

const str = (value: Json) => (typeof value === "string" ? value : "");

function connectedQueryId(): string | undefined {
  const query = location.hash.split("?")[1];
  if (!query) return undefined;
  const value = new URLSearchParams(query).get("connected")?.trim();
  return value || undefined;
}

function sourceOf(value: JsonObject | undefined, submitted: ConnectSourceInput): ConnectedSource {
  const id = str(value?.id);
  if (!id) throw new Error("Connect failed");
  return {
    id,
    name: submitted.name ?? str(value?.displayName),
    typeLabel: submitted.typeLabel,
    location: submitted.location,
  };
}

function resolveTypeLabel(types: readonly SourceTypeOption[] | undefined, typeId: string): string {
  const matched = types?.find((item) => item.id === typeId);
  return matched ? localized(matched.displayNames) || matched.id : typeId;
}

function firstText(...values: readonly Json[]): string {
  for (const value of values) {
    const text = str(value);
    if (text) return text;
  }
  return "";
}

function findConnectedSource(
  items: readonly JsonObject[],
  id: string,
  types: readonly SourceTypeOption[] | undefined,
): ConnectedSource | undefined {
  const match = items.find((item) => str(item.id) === id);
  if (!match) return undefined;
  const typeId = firstText(match.connectorId, match.type);
  return {
    id,
    name: firstText(match.displayName, match.name),
    ...(typeId ? { typeId } : {}),
    typeLabel: resolveTypeLabel(types, typeId),
    location: firstText(match.remoteAddress, match.location, match.path),
  };
}

function useInitialConnected(
  context: UiComponentContext,
  types: readonly SourceTypeOption[] | undefined,
  connected: ConnectedSource | undefined,
  setConnected: (next: ConnectedSource) => void,
) {
  useEffect(() => {
    const id = connectedQueryId();
    if (!id || connected) return;
    if (!context.operations.some(({ name }) => name === connectionsListOperation.name)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void connectionsListOperation.call({ invoke: (name, input) => context.invoke(name, input, signal) }, {}).then(
      ({ items }) => {
        if (signal.aborted) return;
        const found = findConnectedSource(items, id, types);
        if (found) setConnected(found);
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [context, types, connected, setConnected]);
}

function useConnection(context: UiComponentContext, types: readonly SourceTypeOption[] | undefined): Connection {
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string>();
  const [connected, setConnected] = useState<ConnectedSource>();
  useInitialConnected(context, types, connected, setConnected);
  const connect = (input: ConnectSourceInput) => {
    setBusy(true);
    setFieldError(undefined);
    const payload = {
      type: input.type,
      location: input.location,
      ...(input.name ? { name: input.name } : {}),
    };
    void connectionsConnectOperation
      .call({ invoke: (name, input) => context.invoke(name, input, context.signal) }, payload)
      .then((raw) => sourceOf(raw, input))
      .then((next) => {
        setConnected(next);
        history.replaceState(null, "", "#onboarding?connected=" + encodeURIComponent(next.id));
      })
      .catch((failure: unknown) => {
        if (context.signal.aborted) return;
        const code = readOperationErrorCode(failure);
        if (code === "validation" || code === "source_absolute_path_required" || code === "source_git_url_invalid")
          setFieldError(t(code));
        else showToast({ variant: "alert", message: t(code ?? "connect-error") });
      })
      .finally(() => {
        if (!context.signal.aborted) setBusy(false);
      });
  };
  return { busy, fieldError, setFieldError, ...(connected ? { connected } : {}), connect };
}

function Body({
  context,
  state,
  connection,
  onSkip,
}: {
  readonly context: UiComponentContext;
  readonly state: SourceTypesState;
  readonly connection: Connection;
  readonly onSkip: () => void;
}): ReactElement | null {
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  if (state.failed) return null;
  if (!state.types) return <PageLoading label={t("loading")} variant="strip" />;
  if (!state.types.length) return <p className="m-0 text-small text-muted">{t("source-types-empty")}</p>;
  return (
    <ConnectForm
      context={context}
      types={state.types}
      busy={connection.busy}
      fieldError={connection.fieldError}
      setFieldError={connection.setFieldError}
      connect={connection.connect}
      onSkip={onSkip}
    />
  );
}

export function SourceStep({
  context,
  workspaceName,
}: {
  readonly context: UiComponentContext;
  readonly workspaceName?: string;
}): ReactElement {
  const state = useSourceTypes(context);
  const connection = useConnection(context, state.types);
  if (connection.connected) {
    return (
      <FillOffer
        context={context}
        {...(workspaceName ? { workspaceName } : {})}
        sourceId={connection.connected.id}
        sourceName={connection.connected.name}
        sourceTypeLabel={
          connection.connected.typeId
            ? resolveTypeLabel(state.types, connection.connected.typeId)
            : connection.connected.typeLabel
        }
        sourceLocation={connection.connected.location}
      />
    );
  }
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const skip = () => {
    goHash(hashHref());
  };
  return (
    <OnboardingCard context={context} {...(workspaceName ? { workspaceName } : {})} badge={t("optional")}>
      <PageHeader title={t("connect-source")} description={t("connect-description")} />
      <Body context={context} state={state} connection={connection} onSkip={skip} />
    </OnboardingCard>
  );
}
