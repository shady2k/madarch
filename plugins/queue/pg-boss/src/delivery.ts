import type { Delivery } from "@madarch/contract-queue";

const EPHEMERAL_PREFIX = "ephemeral:";
const EPHEMERAL_BUCKET_MS = 1000;

export const isEphemeralDelivery = ({ channel, subscriptionId }: Delivery): boolean =>
  channel === "events" && subscriptionId.startsWith(EPHEMERAL_PREFIX);

export const ephemeralCoalesceKey = ({ event, channel, subscriptionId }: Delivery): string =>
  JSON.stringify([event.workspaceId, subscriptionId, event.topic, channel]);

export const deliveryKey = (delivery: Delivery): string => {
  const { event, channel, subscriptionId } = delivery;
  if (isEphemeralDelivery(delivery)) {
    const bucket = Math.floor(Date.now() / EPHEMERAL_BUCKET_MS);
    return JSON.stringify([
      event.workspaceId,
      `${EPHEMERAL_PREFIX}${String(bucket)}`,
      subscriptionId,
      event.topic,
      channel,
    ]);
  }
  return JSON.stringify([event.workspaceId, event.id, subscriptionId, channel]);
};

const isChannel = (value: unknown): boolean => value === "events" || value === "automation";

export function validateDelivery(delivery: Delivery): void {
  const { channel, subscriptionId, event, notBefore, retryLimit } = delivery;
  if (!isChannel(channel)) throw new Error("Invalid delivery channel");
  if (![channel, subscriptionId, event.workspaceId, event.id, event.topic].every(Boolean))
    throw new Error("Incomplete delivery identity");
  if (notBefore !== undefined && !Number.isFinite(Date.parse(notBefore))) throw new Error("Invalid delivery time");
  if (retryLimit !== undefined) validateRetryLimit(retryLimit);
}

function validateRetryLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 2_147_483_647)
    throw new Error("Invalid delivery retry limit");
}
