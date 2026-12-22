export const catalogAreas = [
  {
    id: "tasks",
    sections: { execution: ["task.list"], planning: ["milestone.list"], coordination: ["open-question.list"] },
  },
  {
    id: "requirements",
    sections: {
      statements: ["requirement.list", "use-case.list", "rule.list", "glossary-term.list", "statement.list"],
    },
  },
  { id: "rnd", sections: { rnd: ["adr.list"] } },
  { id: "organization", sections: { people: ["person.list"] } },
  {
    id: "architecture",
    sections: {
      diagrams: ["diagram.list", "crosscutting-concept.list"],
      elements: [
        "software-system.list",
        "domain.list",
        "bounded-context.list",
        "component.list",
        "service.list",
        "contract.list",
        "api-operation.list",
      ],
    },
  },
  {
    id: "code",
    sections: { structure: ["repository.list", "module.list", "directory.list", "file.list", "symbol.list"] },
  },
  { id: "data", sections: { storage: ["database.list", "table.list"] } },
  { id: "infrastructure", sections: { runtime: ["environment.list", "deployment.list", "host.list"] } },
] as const;
