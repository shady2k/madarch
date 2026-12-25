import { useEffect, useEffectEvent, useRef, useState } from "react";
import { pairingRequested, pairingResolved, pendingPairingOperation } from "@madarch/contract-auth";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { usePairingFlow } from "./pairing-flow.ts";
import { PairingConsentModal } from "./pairing-ui.tsx";
import type { PairingChannel } from "./pairing-model.ts";

const isAborted = (abort: AbortSignal) => abort.aborted;

export default function LivePairing({ context }: UiReactComponentProps) {
  const { subscribeEvent, signal } = context;
  const [channel, setChannel] = useState<PairingChannel>("cli");
  const flow = usePairingFlow(context, () => {});
  const generation = useRef(0);
  const canReadPending = context.operations.some(({ name }) => name === pendingPairingOperation);
  const requested = useEffectEvent((payload: unknown) => {
    const input = pendingRequest(payload);
    if (signal.aborted || !input) return;
    generation.current++;
    setChannel(input.adapter);
    flow.openCode(input.code);
  });
  const resolved = useEffectEvent((payload: unknown) => {
    generation.current++;
    const input = record(payload);
    if (!signal.aborted && input?.code === flow.code) flow.resolve(input.decision === "approved");
  });
  const reconcile = useEffectEvent(async () => {
    if (!canReadPending || signal.aborted) return;
    const current = ++generation.current;
    const snapshot = await context.invoke(pendingPairingOperation, {}, signal).catch(() => undefined);
    if (isAborted(signal) || generation.current !== current) return;
    if (snapshot === null) flow.dismiss();
    else requested(snapshot);
  });
  useEffect(() => {
    if (!canReadPending) return undefined;
    const offRequest = subscribeEvent?.(pairingRequested.id, pairingRequested.eventVersion, requested);
    const offResolve = subscribeEvent?.(pairingResolved.id, pairingResolved.eventVersion, resolved, () => {
      void reconcile();
    });
    return () => {
      offRequest?.();
      offResolve?.();
    };
  }, [canReadPending, subscribeEvent, context.operations, context.invoke, signal]);
  return <LiveConsent context={context} channel={channel} flow={flow} />;
}

function pendingRequest(payload: unknown) {
  const input = record(payload);
  if (typeof input?.code !== "string" || typeof input.expiresAt !== "string") return undefined;
  if (!(Date.parse(input.expiresAt) > Date.now()) || (input.adapter !== "cli" && input.adapter !== "mcp"))
    return undefined;
  return { code: input.code, adapter: input.adapter } as const;
}

function LiveConsent({
  context,
  channel,
  flow,
}: {
  context: UiReactComponentProps["context"];
  channel: PairingChannel;
  flow: ReturnType<typeof usePairingFlow>;
}) {
  if (flow.phase !== "confirm") return null;
  return (
    <PairingConsentModal
      context={context}
      open
      channel={channel}
      flow={flow}
      onName={flow.setName}
      onApprove={flow.approve}
      onReject={flow.reject}
      onClose={flow.close}
    />
  );
}
