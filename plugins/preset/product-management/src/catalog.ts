const listOps = (kinds: string): readonly string[] => kinds.split(" ").map((kind) => `${kind}.list`);

const area = <const Id extends string, const Sections extends Record<string, readonly string[]>>(
  id: Id,
  sections: Sections,
) => ({ id, sections });

export const catalogAreas = [
  area("tasks", { execution: ["task.list"], planning: ["milestone.list"], coordination: ["open-question.list"] }),
  area("requirements", {
    statements: listOps("requirement use-case rule glossary-term statement acceptance-criterion"),
    quality: listOps("test-case test-result defect known-issue rule-check"),
  }),
  area("rnd", { rnd: ["idea.list", "research.list", "adr.list"] }),
  area("organization", { people: ["person.list", "account.list"] }),
  area("architecture", {
    diagrams: listOps("diagram crosscutting-concept"),
    elements: listOps(
      "software-system domain bounded-context component service contract api-operation external-system technology",
    ),
    behavior: listOps("state-machine state transition state-event runtime-scenario scenario-step"),
  }),
  area("code", { structure: listOps("repository module directory file symbol commit") }),
  area("data", { storage: ["database.list", "table.list"] }),
  area("infrastructure", {
    runtime: listOps("environment deployment host"),
    delivery: listOps("release ci-workflow ci-job"),
    incidents: ["incident.list"],
  }),
] as const;
