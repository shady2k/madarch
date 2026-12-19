function requiredHealth(
  live: boolean,
  started: boolean,
  ready: boolean,
  required: readonly string[],
  hasService: (name: string) => boolean,
): { live: boolean; ready: boolean; reason?: string } {
  if (!live) return { live: false, ready: false, reason: "Kernel is stopped" };
  if (!started) return { live: true, ready: false, reason: "Kernel is not started" };
  const missing = required.filter((name) => !hasService(name));
  if (missing.length) return { live: true, ready: false, reason: `Missing required services: ${missing.join(", ")}` };
  if (!ready) return { live: true, ready: false, reason: "Activation is not ready" };
  return { live: true, ready: true };
}
export function health(
  live: boolean,
  started: boolean,
  ready: boolean,
  count: number,
  required: readonly string[],
  hasService: (name: string) => boolean,
): { live: boolean; ready: boolean; reason?: string } {
  if (!required.length) return { live, ready: live && started && ready && count > 0 };
  return requiredHealth(live, started, ready, required, hasService);
}
