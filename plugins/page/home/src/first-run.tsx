import { useEffect, useState } from "react";
import { fillTarget, hashHref, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { connectionsConnectOperation, connectionsListOperation } from "@madarch/contract-fill";
import { t } from "./messages.ts";

function pageHref(context: UiComponentContext, pageId: string): string | undefined {
  return context.pages?.find((page) => page.pageId === pageId)?.href;
}
function catalogHref(context: UiComponentContext): string {
  return pageHref(context, "catalog") ?? hashHref("catalog");
}
function connectHref(context: UiComponentContext): string | undefined {
  const sources = pageHref(context, "sources");
  if (!sources || !context.operations.some(({ name }) => name === connectionsConnectOperation.name)) return undefined;
  return `${sources}/connect`;
}

function useConnectedSource(context: UiComponentContext): boolean {
  const [connected, setConnected] = useState(false);
  const listable = context.operations.some(({ name }) => name === connectionsListOperation.name);
  useEffect(() => {
    if (!listable) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void connectionsListOperation.call({ invoke: (name, input) => context.invoke(name, input, signal) }, {}).then(
      ({ items }) => {
        if (signal.aborted) return;
        setConnected(items.length > 0);
      },
      () => undefined,
    );
    return () => {
      controller.abort();
    };
  }, [context, listable]);
  return connected;
}

function ConnectedFirstRun({
  context,
  connect,
  fill,
}: {
  readonly context: UiComponentContext;
  readonly connect: string | undefined;
  readonly fill: string;
}) {
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Card
      title={t("start-title")}
      description={t("start-connected-description")}
      ordered
      items={[
        { label: t("start-step-types") },
        { label: t("start-step-connection-done"), badge: t("start-done") },
        { label: t("start-step-first") },
      ]}
      actions={
        <>
          <Button href={fill}>{t("start-fill-now")}</Button>
          <Button href={catalogHref(context)} variant="outline">
            {t("start-catalog")}
          </Button>
          {connect ? (
            <Button href={connect} variant="outline">
              {t("start-connect-another")}
            </Button>
          ) : null}
        </>
      }
    />
  );
}

export function FirstRun({ context }: { readonly context: UiComponentContext }) {
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
  const connect = connectHref(context);
  const connected = useConnectedSource(context);
  const fill = connected ? fillTarget(context) : undefined;
  if (fill) return <ConnectedFirstRun context={context} connect={connect} fill={fill} />;
  return (
    <Card
      title={t("start-title")}
      description={t("start-description")}
      ordered
      items={[{ label: t("start-step-types") }, { label: t("start-step-method") }, { label: t("start-step-first") }]}
      actions={
        <>
          <Button href={catalogHref(context)}>{t("start-catalog")}</Button>
          {connect ? (
            <Button href={connect} variant="outline">
              {t("start-fill")}
            </Button>
          ) : null}
        </>
      }
    />
  );
}
