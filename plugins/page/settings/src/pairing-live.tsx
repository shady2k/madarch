import { useEffect, useEffectEvent, useRef, useState } from "react";
import { pairingRequested, pairingResolved, pendingPairingOperation } from "@madarch/contract-auth";
import {
  jsonObject,
  type JsonObject,
  type JsonValue,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { usePairingFlow } from "./pairing-flow.ts";
import { PairingConsentModal } from "./pairing-ui.tsx";
import type { PairingChannel } from "./pairing-model.ts";

const isAborted = (abort: AbortSignal) => abort.aborted;

function useLivePairing(
  context: UiComponentContext,
  flow: ReturnType<typeof usePairingFlow>,
  setChannel: (channel: PairingChannel) => void,
) {
  const { subscribeEvent, signal } = context;
  const generation = useRef(0);
  const canReadPending = context.operations.some(({ name }) => name === pendingPairingOperation);
  const requested = useEffectEvent((payload: unknown) => {
    const input = pendingRequest(payload);
    if (signal.aborted || !input) return;
    generation.current++;
    setChannel(input.adapter);
    flow.openCode(input.code, input);
  });
  const resolved = useEffectEvent((payload: unknown) => {
    generation.current++;
    const input = jsonObject(payload as JsonValue);
    if (!signal.aborted && field(input, "code") === flow.code) flow.resolve(field(input, "decision") === "approved");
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
}

export default function LivePairing({ context }: UiReactComponentProps) {
  const [channel, setChannel] = useState<PairingChannel>("cli");
  const flow = usePairingFlow(context, () => {});
  useLivePairing(context, flow, setChannel);
  return <LiveConsent context={context} channel={channel} flow={flow} />;
}

type Json = JsonValue | undefined;
function field(input: JsonObject | undefined, key: string): Json {
  return input?.[key];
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
function nameValue(input: JsonObject | undefined): string | undefined {
  const rawName = field(input, "name") ?? field(input, "suggestedName");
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
function pendingRequest(payload: unknown) {
  const input = jsonObject(payload as JsonValue);
  const code = text(field(input, "code"));
  const expiresAt = expiryValue(field(input, "expiresAt"));
  const adapter = adapterValue(field(input, "adapter"));
  if (!code || !expiresAt || !adapter) return undefined;
  return {
    code,
    adapter,
    expiresAt,
    ...requestDetails(nameValue(input), textList(input?.actions), textList(input?.types)),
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
