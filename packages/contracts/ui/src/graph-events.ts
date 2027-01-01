// The web bridge turns commit notifications into a scoped count snapshot.
export const graphCountUpdates = {
  name: "events",
  version: "1.0.0",
  extensions: [
    {
      slot: "event.subscription",
      id: "graph.committed",
      eventVersion: "1.0.0",
      accessOperation: "graph.counts",
      countProjection: "graph.counts.live",
    },
  ],
} as const;

export const graphCountTopic = graphCountUpdates.extensions[0].countProjection;
export const graphCountVersion = graphCountUpdates.extensions[0].eventVersion;
