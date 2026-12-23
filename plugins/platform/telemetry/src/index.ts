import type { Plugin } from "@madarch/plugin-api";

export function createTelemetry(writeLine: (line: string) => void | Promise<void>): Plugin {
  return {
    manifest: { version: "0.1.0", id: "telemetry", requires: [], provides: [] },
    setup(context) {
      const { logs } = context;
      if (!logs) return;
      context.effect(() => logs.subscribe((entry) => writeLine(JSON.stringify(entry) + "\n")));
    },
  };
}
