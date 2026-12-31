import { automations } from "@madarch/contract-automation";
import { presentation } from "./messages.ts";

const areas: readonly { id: string; sections: Record<string, readonly string[]> }[] = [
  { id: "work", sections: { tasks: ["task.list"], requirements: ["requirement.list"] } },
  {
    id: "architecture",
    sections: {
      decisions: ["adr.list"],
      diagrams: ["diagram.list"],
      elements: ["component.list", "service.list"],
    },
  },
] as const;
const list = (operation: string) => ({ kind: "list", operation }) as const;

export const views = {
  navigation: {
    pages: ["home", "catalog", "sources", "automations", "events", "settings"],
    views: areas.flatMap(({ sections }) =>
      Object.values(sections).flatMap((operations) =>
        operations.map((operation: string) => ({ operation, view: "default" })),
      ),
    ),
  },
  home: {
    template: { operation: "dev.preset", titleField: "title" },
    workspace: { operation: "workspace.current", select: "workspace", titleField: "name" },
    events: { operation: "events.list", input: { limit: 1 }, displayLimit: 20 },
    projection: { titleFields: ["title", "name"], summaryFields: ["summary", "description"], dateField: "updatedAt" },
    sections: [
      { key: "work", labelKey: "work", items: [list("task.list")] },
      {
        key: "arch",
        labelKey: "architecture",
        items: [list("diagram.list"), list("component.list"), list("service.list")],
      },
      { key: "decisions", labelKey: "decisions", items: [list("adr.list")] },
    ],
  },
  // This template does not define Product Management roles.
  roleSource: undefined,
  catalog: { areas, presentation },
  relations: { operations: { nodes: "graph.nodes" } },
  automations,
  automationsPage: { nav: { anyOperation: [automations.operations.rule.list] } },
} as const;
