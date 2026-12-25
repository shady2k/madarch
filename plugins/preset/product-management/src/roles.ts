import { presentation } from "./messages.ts";

export const roles = {
  defaultRole: "all",
  presentation,
  roles: [
    {
      id: "all",
      labelKey: "role-all",
      descriptionKey: "role-all-description",
    },
    {
      id: "analyst",
      labelKey: "role-analyst",
      descriptionKey: "role-analyst-description",
      navGroupOrder: ["requirements", "tasks", "architecture", "organization", "rnd", "data", "code", "infrastructure"],
      expandSections: ["domains", "questions", "work", "properties"],
    },
    {
      id: "architect",
      labelKey: "role-architect",
      descriptionKey: "role-architect-description",
      navGroupOrder: ["architecture", "requirements", "rnd", "data", "infrastructure", "code", "tasks", "organization"],
      expandSections: ["arch", "decisions", "domains", "properties", "relations"],
    },
    {
      id: "developer",
      labelKey: "role-developer",
      descriptionKey: "role-developer-description",
      navGroupOrder: ["tasks", "code", "requirements", "architecture", "data", "infrastructure", "rnd", "organization"],
      expandSections: ["work", "arch", "decisions", "properties", "body"],
    },
  ],
} as const;
