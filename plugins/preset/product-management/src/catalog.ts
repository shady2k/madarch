export const catalogAreas = [
  {
    id: "tasks",
    sections: {
      execution: ["task.list"],
      planning: ["milestone.list"],
      coordination: ["open-question.list"],
    },
  },
  {
    id: "requirements",
    sections: {
      statements: ["requirement.list", "use-case.list", "rule.list", "glossary-term.list", "statement.list"],
    },
  },
  {
    id: "rnd",
    sections: {
      rnd: ["adr.list"],
    },
  },
  {
    id: "organization",
    sections: {
      people: ["person.list"],
    },
  },
  {
    id: "documentation",
    sections: {
      documents: ["document.list"],
    },
  },
  {
    id: "architecture",
    sections: {
      diagrams: ["diagram.list"],
      elements: ["component.list", "service.list"],
    },
  },
  {
    id: "code",
    sections: {
      structure: ["repository.list", "module.list", "directory.list", "file.list", "symbol.list"],
    },
  },
  {
    id: "data",
    sections: {
      storage: ["database.list", "table.list"],
    },
  },
  {
    id: "infrastructure",
    sections: {
      runtime: ["environment.list", "deployment.list", "host.list"],
    },
  },
] as const;
