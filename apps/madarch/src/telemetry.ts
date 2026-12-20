import { appendFileSync } from "node:fs";
import { createTelemetry } from "@madarch/plugin-telemetry";

export function telemetryWiring(path: string | undefined) {
  if (!path) return { plugins: [], grants: {} };
  return {
    plugins: [
      createTelemetry((line) => {
        appendFileSync(path, line, { mode: 0o600 });
      }),
    ],
    grants: { telemetry: { observeLogs: true as const } },
  };
}
