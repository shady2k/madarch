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
    flow.openCode(input.code, {
      expiresAt: input.expiresAt,
      ...(input.name ? { suggestedName: input.name } : {}),
      ...(input.actions ? { actions: input.actions } : {}),
      ...(input.types ? { types: input.types } : {}),
    });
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

function textList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0))];
  return items.length ? items : undefined;
}
function pendingRequest(payload: unknown) {
  const input = record(payload);
  if (typeof input?.code !== "string" || typeof input.expiresAt !== "string") return undefined;
  if (!(Date.parse(input.expiresAt) > Date.now()) || (input.adapter !== "cli" && input.adapter !== "mcp"))
    return undefined;
  const rawName = input.name ?? input.suggestedName;
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim() : undefined;
  const actions = textList(input.actions);
  const types = textList(input.types);
  return {
    code: input.code,
    adapter: input.adapter,
    expiresAt: input.expiresAt,
    ...(name ? { name } : {}),
    ...(actions ? { actions } : {}),
    ...(types ? { types } : {}),
  } as const;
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
