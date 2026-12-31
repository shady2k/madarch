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
    {
      id: "product",
      labelKey: "role-product",
      descriptionKey: "role-product-description",
      navGroupOrder: ["tasks", "requirements", "organization", "rnd", "architecture", "data", "code", "infrastructure"],
      expandSections: ["work", "domains", "questions"],
    },
    {
      id: "tester",
      labelKey: "role-tester",
      descriptionKey: "role-tester-description",
      navGroupOrder: ["requirements", "tasks", "architecture", "rnd", "code", "data", "infrastructure", "organization"],
      expandSections: ["domains", "work", "questions", "properties"],
    },
    {
      id: "designer",
      labelKey: "role-designer",
      descriptionKey: "role-designer-description",
      navGroupOrder: ["requirements", "rnd", "tasks", "architecture", "organization", "code", "data", "infrastructure"],
      expandSections: ["domains", "questions", "decisions"],
    },
    {
      id: "operations",
      labelKey: "role-operations",
      descriptionKey: "role-operations-description",
      navGroupOrder: ["infrastructure", "architecture", "data", "tasks", "rnd", "code", "requirements", "organization"],
      expandSections: ["arch", "work", "properties", "relations"],
    },
    {
      id: "security",
      labelKey: "role-security",
      descriptionKey: "role-security-description",
      navGroupOrder: ["architecture", "infrastructure", "data", "requirements", "rnd", "code", "tasks", "organization"],
      expandSections: ["arch", "decisions", "properties", "relations"],
    },
  ],
} as const;
