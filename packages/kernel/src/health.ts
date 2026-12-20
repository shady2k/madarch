import type { Plugin } from "@madarch/plugin-api";
type Capability = Plugin["manifest"]["requires"][number];
function requiredHealth(
  live: boolean,
  started: boolean,
  ready: boolean,
  required: readonly Capability[],
  hasService: (name: Capability) => boolean,
): { live: boolean; ready: boolean; reason?: string } {
  if (!live) return { live: false, ready: false, reason: "Kernel is stopped" };
  if (!started) return { live: true, ready: false, reason: "Kernel is not started" };
  const missing = required
    .filter((ref) => !hasService(ref))
    .map((ref) => (typeof ref === "string" ? ref : `${ref.name}@${ref.version}`));
  if (missing.length) return { live: true, ready: false, reason: `Missing required services: ${missing.join(", ")}` };
  if (!ready) return { live: true, ready: false, reason: "Activation is not ready" };
  return { live: true, ready: true };
}
export function health(
  live: boolean,
  started: boolean,
  ready: boolean,
  count: number,
  required: readonly Capability[],
  hasService: (name: Capability) => boolean,
): { live: boolean; ready: boolean; reason?: string } {
  if (!required.length) return { live, ready: live && started && ready && count > 0 };
  return requiredHealth(live, started, ready, required, hasService);
}
