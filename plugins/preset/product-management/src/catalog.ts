const listOps = (kinds: string): readonly string[] => kinds.split(" ").map((kind) => `${kind}.list`);

const area = <const Id extends string, const Sections extends Record<string, readonly string[]>>(
  id: Id,
  sections: Sections,
) => ({ id, sections });

export const catalogAreas = [
  area("product", {
    product: listOps("product goal persona feature"),
  }),
  area("tasks", {
    execution: ["task.list"],
    planning: ["milestone.list"],
    coordination: listOps("open-question note handoff"),
  }),
  area("requirements", {
    statements: listOps(
      "requirement user-story use-case user-journey rule glossary-term statement acceptance-criterion",
    ),
    quality: listOps("test-case test-result defect known-issue rule-check"),
  }),
  area("rnd", { rnd: listOps("idea research adr hypothesis risk technical-debt") }),
  area("organization", {
    people: listOps("person account organization team role"),
    practices: listOps("practice skill"),
  }),
  area("design", {
    design: listOps("screen design-frame ui-component"),
  }),
  area("architecture", {
    diagrams: listOps("diagram crosscutting-concept"),
    elements: listOps(
      "software-system domain bounded-context component service contract api-operation external-system technology",
    ),
    behavior: listOps("state-machine state transition state-event runtime-scenario scenario-step"),
  }),
  area("code", {
    structure: listOps("repository module directory file symbol commit"),
    review: listOps("pull-request review-finding"),
  }),
  area("data", { storage: ["database.list", "table.list"] }),
  area("infrastructure", {
    runtime: listOps("environment deployment host"),
    delivery: listOps("release ci-workflow ci-job"),
    incidents: ["incident.list"],
  }),
] as const;
