import { useEffect, useEffectEvent, useRef, useState } from "react";
import { pairingRequested, pairingResolved, pendingPairingOperation } from "@madarch/contract-auth";
import { record, type JsonValue, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { usePairingFlow } from "./pairing-flow.ts";
import { PairingConsentModal } from "./pairing-ui.tsx";
import type { PairingChannel } from "./pairing-model.ts";

const isAborted = (abort: AbortSignal) => abort.aborted;

function objectEvent(
  handler: (payload: object | undefined) => void,
): Parameters<NonNullable<UiComponentContext["subscribeEvent"]>>[2] {
  return (payload) => {
    handler(record(payload));
  };
}

function useLivePairing(
  context: UiComponentContext,
  flow: ReturnType<typeof usePairingFlow>,
  setChannel: (channel: PairingChannel) => void,
) {
  const { subscribeEvent, signal } = context;
  const generation = useRef(0);
  const canReadPending = context.operations.some(({ name }) => name === pendingPairingOperation);
  const requested = useEffectEvent((payload: object | undefined) => {
    const input = pendingRequest(payload);
    if (signal.aborted || !input) return;
    generation.current++;
    setChannel(input.adapter);
    flow.openCode(input.code, input);
  });
  const resolved = useEffectEvent((payload: object | undefined) => {
    generation.current++;
    if (!signal.aborted && textField(payload, "code") === flow.code)
      flow.resolve(textField(payload, "decision") === "approved");
  });
  const reconcile = useEffectEvent(async () => {
    if (!canReadPending || signal.aborted) return;
    const current = ++generation.current;
    const snapshot = await context.invoke(pendingPairingOperation, {}, signal).catch(() => undefined);
    if (isAborted(signal) || generation.current !== current) return;
    if (snapshot === null) flow.dismiss();
    else requested(record(snapshot));
  });
  useEffect(() => {
    if (!canReadPending) return undefined;
    const offRequest = subscribeEvent?.(pairingRequested.id, pairingRequested.eventVersion, objectEvent(requested));
    const offResolve = subscribeEvent?.(pairingResolved.id, pairingResolved.eventVersion, objectEvent(resolved), () => {
      void reconcile();
    });
    return () => {
      offRequest?.();
      offResolve?.();
    };
  }, [canReadPending, subscribeEvent, context.operations, context.invoke, signal]);
}

export default function LivePairing({ context }: UiReactComponentProps) {
  const [channel, setChannel] = useState<PairingChannel>("cli");
  const flow = usePairingFlow(context, () => {});
  useLivePairing(context, flow, setChannel);
  return <LiveConsent context={context} channel={channel} flow={flow} />;
}

type Json = JsonValue | undefined;
function textField(input: object | undefined, key: string): string | undefined {
  const value = record(input)?.[key];
  return typeof value === "string" ? value : undefined;
}
function text(value: Json): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function textList(value: Json): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = [
    ...new Set(
      (value as readonly JsonValue[]).filter((item): item is string => typeof item === "string" && item.length > 0),
    ),
  ];
  return items.length ? items : undefined;
}
function adapterValue(value: Json): PairingChannel | undefined {
  return value === "cli" || value === "mcp" ? value : undefined;
}
function expiryValue(value: Json): string | undefined {
  const expiry = text(value);
  return expiry && Date.parse(expiry) > Date.now() ? expiry : undefined;
}
function nameValue(input: object | undefined): string | undefined {
  const rawName = textField(input, "name") ?? textField(input, "suggestedName");
  return typeof rawName === "string" && rawName.trim() ? rawName.trim() : undefined;
}
function requestDetails(
  suggestedName: string | undefined,
  actions: readonly string[] | undefined,
  types: readonly string[] | undefined,
) {
  return {
    ...(suggestedName ? { suggestedName } : {}),
    ...(actions ? { actions } : {}),
    ...(types ? { types } : {}),
  };
}
function pendingRequest(payload: object | undefined) {
  const input = record(payload);
  const code = text(textField(input, "code"));
  const expiresAt = expiryValue(textField(input, "expiresAt"));
  const adapter = adapterValue(textField(input, "adapter"));
  if (!code || !expiresAt || !adapter) return undefined;
  return {
    code,
    adapter,
    expiresAt,
    ...requestDetails(
      nameValue(input),
      textList(Array.isArray(input?.actions) ? input.actions : undefined),
      textList(Array.isArray(input?.types) ? input.types : undefined),
    ),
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
