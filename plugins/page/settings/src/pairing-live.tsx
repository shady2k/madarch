import { useEffect, useEffectEvent, useState } from "react";
import { pairingRequested, pairingResolved } from "@madarch/contract-auth";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { pairingOperation } from "./pairing-ops.ts";
import { usePairingFlow } from "./pairing-flow.ts";
import { PairingConsentModal } from "./pairing-ui.tsx";
import type { PairingChannel } from "./pairing-model.ts";

export default function LivePairing({ context }: UiReactComponentProps) {
  const { subscribeEvent, signal } = context;
  const [channel, setChannel] = useState<PairingChannel>("cli");
  const flow = usePairingFlow(context, () => {});
  const requested = useEffectEvent((payload: unknown) => {
    const input = record(payload);
    if (signal.aborted || typeof input?.code !== "string" || typeof input.expiresAt !== "string") return;
    if (!(Date.parse(input.expiresAt) > Date.now()) || (input.adapter !== "cli" && input.adapter !== "mcp")) return;
    setChannel(input.adapter);
    flow.openCode(input.code);
  });
  const resolved = useEffectEvent((payload: unknown) => {
    const input = record(payload);
    if (!signal.aborted && input?.code === flow.code) flow.resolve(input.decision === "approved");
  });
  const reconcile = useEffectEvent(async () => {
    const { code, phase } = flow;
    if (!code || phase !== "confirm" || signal.aborted) return;
    const value = await context.invoke(pairingOperation(context, "hint"), { code }, signal).catch(() => undefined);
    if (record(value)?.pending === false) resolved({ code });
  });
  useEffect(() => {
    const offRequest = subscribeEvent?.(pairingRequested.id, pairingRequested.eventVersion, requested);
    const offResolve = subscribeEvent?.(pairingResolved.id, pairingResolved.eventVersion, resolved, (source) => {
      if (source === "stream") void reconcile();
    });
    return () => {
      offRequest?.();
      offResolve?.();
    };
  }, [subscribeEvent]);
  return <LiveConsent context={context} channel={channel} flow={flow} />;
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
