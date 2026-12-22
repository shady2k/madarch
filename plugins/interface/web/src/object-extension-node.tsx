import { useCallback, useEffect, useMemo, type ReactElement } from "react";
import type { UiAlertProps, UiComponentContext, UiComponentNode, UiObjectCardContext } from "@madarch/contract-ui";
import { UiRuntimeContext } from "./react-registry.tsx";
import { useBinding } from "./workspace-node-hooks.ts";
import { t } from "./messages.ts";

type Props = {
  readonly node: UiComponentNode;
  readonly context: UiComponentContext;
  readonly card: UiObjectCardContext;
  readonly id: string;
};

function useExtensionScope({ context, card, id }: Props): UiComponentContext {
  const scope = useMemo(() => new AbortController(), []);
  useEffect(
    () => () => {
      scope.abort();
    },
    [scope],
  );
  const { invoke, invalidateDiscovery } = context;
  const call = useCallback<UiComponentContext["invoke"]>(
    (name, input, signal) =>
      invokeScoped(invoke, invalidateDiscovery, name, input, AbortSignal.any([signal, scope.signal])),
    [invoke, invalidateDiscovery, scope],
  );
  return useMemo(
    () => ({
      ...context,
      instanceId: id,
      signal: scope.signal,
      objectCard: card,
      invoke: call,
    }),
    [context, card, id, scope, call],
  );
}

async function invokeScoped(
  invoke: UiComponentContext["invoke"],
  invalidate: UiComponentContext["invalidateDiscovery"],
  name: string,
  input: unknown,
  signal: AbortSignal,
) {
  try {
    signal.throwIfAborted();
    const result = await invoke(name, input, signal);
    signal.throwIfAborted();
    return result;
  } catch (err) {
    if (!signal.aborted && isDiscoveryError(err)) invalidate?.();
    throw err;
  }
}

function isDiscoveryError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "status" in err && [403, 404, 422].includes(Number(err.status));
}

export function ObjectExtensionNode(props: Props): ReactElement | null {
  const { node } = props;
  const ctx = useExtensionScope(props);
  const bound = useBinding(node, ctx);
  if (!bound.ready) return null;
  const View = ctx.component(node.componentId);
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  if (bound.error) return <Alert variant="problem">{t("component-unavailable")}</Alert>;
  return (
    <UiRuntimeContext.Provider value={bound.data === undefined ? ctx : { ...ctx, data: bound.data }}>
      <View {...node.props} />
    </UiRuntimeContext.Provider>
  );
}
