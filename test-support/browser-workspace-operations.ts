import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation, entityTestOperations, type EntityCall } from "./entity-test-operations.ts";

export function browserWorkspaceCalls(server: { invoke(name: string, input: GraphRow): Promise<object> }): EntityCall {
  return (operation, input) =>
    operation.call({ invoke: (name, raw) => server.invoke(name, graphRow.parse(raw)) }, input);
}

export const browserWorkspaceOps = {
  create: defineEntityTestOperation("workspace.create", graphRow),
  navigation: defineEntityTestOperation(
    "workspace.navigation",
    z.object({
      navigation: z.object({
        pages: z.array(z.string()),
        views: z.array(
          z.object({
            operation: z.string(),
            view: z.string(),
          }),
        ),
      }),
    }),
  ),
  updateNavigation: defineEntityTestOperation("workspace.update-navigation", graphRow),
  person: entityTestOperations("person"),
  repository: entityTestOperations("repository"),
  requirement: entityTestOperations("requirement"),
  milestone: entityTestOperations("milestone"),
  task: entityTestOperations("task"),
  milestoneDetail: defineEntityTestOperation("milestone.get", graphRow),
  dataQuery: entityTestOperations("data-query"),
  savedView: entityTestOperations("saved-view"),
};
