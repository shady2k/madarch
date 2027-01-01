import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation, entityTestOperations, type EntityCall } from "./entity-test-operations.ts";

export function browserWorkspaceCalls(server: { invoke(name: string, input: GraphRow): Promise<object> }): EntityCall {
  return (operation, input) =>
    operation.call({ invoke: (name, raw) => server.invoke(name, graphRow.parse(raw)) }, input);
}

const navigation = z.object({
  pages: z.array(z.string()),
  views: z.array(z.object({ operation: z.string(), view: z.string() })),
});

export const browserWorkspaceOps = {
  create: defineEntityTestOperation("workspace.create", graphRow),
  updatePlugins: defineEntityTestOperation("workspace.update-plugins", graphRow),
  navigation: defineEntityTestOperation("workspace.navigation", z.object({ navigation })),
  nullableNavigation: defineEntityTestOperation(
    "workspace.navigation",
    z.object({ navigation: navigation.nullable() }),
  ),
  navigationIdentity: defineEntityTestOperation(
    "workspace.navigation",
    z.object({ workspaceId: z.string(), principalId: z.string() }),
  ),
  createGlossaryTerm: defineEntityTestOperation("glossary-term.create", graphRow),
  createRule: defineEntityTestOperation("rule.create", graphRow),
  createDirectory: defineEntityTestOperation("directory.create", graphRow),
  updateNavigation: defineEntityTestOperation("workspace.update-navigation", graphRow),
  person: entityTestOperations("person"),
  repository: entityTestOperations("repository"),
  file: entityTestOperations("file"),
  useCase: entityTestOperations("use-case"),
  softwareSystem: entityTestOperations("software-system"),
  requirement: entityTestOperations("requirement"),
  milestone: entityTestOperations("milestone"),
  task: entityTestOperations("task"),
  defect: entityTestOperations("defect"),
  milestoneDetail: defineEntityTestOperation("milestone.get", graphRow),
  dataQuery: entityTestOperations("data-query"),
  savedView: entityTestOperations("saved-view"),
};

const browserRule = z.object({ ruleId: z.string(), revision: z.string() });
export const browserAutomationOps = {
  rules: defineEntityTestOperation("automation.rule.list", z.object({ items: browserRule.array() })),
  scopedRules: defineEntityTestOperation(
    "automation.rule.list",
    z.object({
      items: browserRule.extend({ workspaceId: z.string(), principalId: z.string() }).array(),
    }),
  ),
  ensureDefaults: defineEntityTestOperation("automation.rule.ensure-defaults", graphRow),
  getRun: defineEntityTestOperation(
    "automation.run.get",
    z.object({ run: z.object({ status: z.string().optional() }).optional() }),
  ),
  startRun: defineEntityTestOperation("automation.run.start", graphRow),
  cancelRun: defineEntityTestOperation("automation.run.cancel", graphRow),
};
