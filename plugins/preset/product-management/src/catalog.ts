const listOps = (kinds: string): readonly string[] => kinds.split(" ").map((kind) => `${kind}.list`);

export const catalogAreas = [
  {
    id: "tasks",
    sections: { execution: ["task.list"], planning: ["milestone.list"], coordination: ["open-question.list"] },
  },
  {
    id: "requirements",
    sections: {
      statements: listOps("requirement use-case rule glossary-term statement acceptance-criterion"),
      quality: ["test-case.list", "test-result.list", "defect.list", "known-issue.list"],
    },
  },
  { id: "rnd", sections: { rnd: ["adr.list"] } },
  { id: "organization", sections: { people: ["person.list"] } },
  {
    id: "architecture",
    sections: {
      diagrams: ["diagram.list", "crosscutting-concept.list"],
      elements: listOps(
        "software-system domain bounded-context component service contract api-operation external-system technology",
      ),
      behavior: listOps("state-machine state transition state-event runtime-scenario scenario-step"),
    },
  },
  {
    id: "code",
    sections: {
      structure: ["repository.list", "module.list", "directory.list", "file.list", "symbol.list", "commit.list"],
    },
  },
  { id: "data", sections: { storage: ["database.list", "table.list"] } },
  {
    id: "infrastructure",
    sections: {
      runtime: ["environment.list", "deployment.list", "host.list"],
      delivery: ["release.list", "ci-workflow.list", "ci-job.list"],
      incidents: ["incident.list"],
    },
  },
] as const;
