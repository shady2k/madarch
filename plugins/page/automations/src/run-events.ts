import { useEffect } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";

const topics = ["automation.run.started", "automation.run.finished", "automation.run.cancelled"] as const;
const progressTopic = "automation.run.progress";

export function useRunEvents(
  subscribe: UiComponentContext["subscribeEvent"],
  signal: AbortSignal,
  refresh: (update: (value: number) => number) => void,
  runId?: string,
) {
  useEffect(() => {
    if (!subscribe || signal.aborted) return;
    const invalidate = () => {
      if (!signal.aborted) refresh((version) => version + 1);
    };
    const listener: Parameters<typeof subscribe>[2] = (payload) => {
      if (!runId || record(payload)?.runId === runId) invalidate();
    };
    const onReady = (source: "snapshot" | "stream") => {
      if (source === "stream") invalidate();
    };
    const activeTopics = runId ? [...topics, progressTopic] : topics;
    const dispose = activeTopics.map((topic, i) => subscribe(topic, "1.0.0", listener, i === 0 ? onReady : undefined));
    return () => {
      dispose.forEach((unsubscribe) => {
        unsubscribe();
      });
    };
  }, [subscribe, signal, refresh, runId]);
}
