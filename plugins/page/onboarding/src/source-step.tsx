import { useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  showToast,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
} from "@madarch/contract-ui";
import { readOperationErrorCode } from "@madarch/contract-operations";
import { ConnectForm } from "./connect-form.tsx";
import { FillOffer } from "./fill-offer.tsx";
import { goHash } from "./hash.ts";
import { t } from "./messages.ts";
import { useSourceTypes, type SourceTypesState } from "./source-types.ts";

interface ConnectedSource {
  readonly id: string;
  readonly name: string;
}

interface Connection {
  readonly busy: boolean;
  readonly fieldError: string | undefined;
  readonly setFieldError: (message: string | undefined) => void;
  readonly connected?: ConnectedSource;
  readonly connect: (type: string, location: string) => void;
}

function sourceOf(raw: unknown): ConnectedSource {
  const reply = record(raw);
  if (reply?.outcome !== "committed") throw new Error("Connect failed");
  const value = record(reply.value);
  const id = typeof value?.id === "string" ? value.id : "";
  if (!id) throw new Error("Connect failed");
  return { id, name: typeof value?.displayName === "string" ? value.displayName : "" };
}

function useConnection(context: UiComponentContext): Connection {
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string>();
  const [connected, setConnected] = useState<ConnectedSource>();
  const connect = (type: string, location: string) => {
    setBusy(true);
    setFieldError(undefined);
    void context
      .invoke("connections.connect", { type, location }, context.signal)
      .then(sourceOf)
      .then((next) => {
        setConnected(next);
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
}: {
  readonly context: UiComponentContext;
  readonly state: SourceTypesState;
  readonly connection: Connection;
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
    />
  );
}

export function SourceStep({ context }: { readonly context: UiComponentContext }): ReactElement {
  const state = useSourceTypes(context);
  const connection = useConnection(context);
  if (connection.connected) {
    return <FillOffer context={context} sourceId={connection.connected.id} sourceName={connection.connected.name} />;
  }
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <PageHeader title={t("connect-source")} description={t("connect-description")} />
      <Card
        content={<Body context={context} state={state} connection={connection} />}
        actions={
          <Button
            type="button"
            variant="outline"
            disabled={connection.busy}
            onClick={() => {
              goHash(hashHref());
            }}
          >
            {t("skip")}
          </Button>
        }
      />
    </>
  );
}
