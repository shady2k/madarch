import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";

const pluginId = z.object({ id: z.string() });
const catalogReply = graphRow.and(
  z.object({
    templates: z.array(pluginId.extend({ plugins: z.array(z.string()).optional() })),
    plugins: pluginId.array(),
  }),
);
const workspaceListReply = z.object({
  activeWorkspaceId: z.string().nullish(),
  workspaces: graphRow.array(),
});
const workspaceCreateReply = z.object({ outcome: z.string(), value: z.object({ id: z.string() }) });

export const startOperations = {
  create: defineOperation<GraphRow, z.infer<typeof workspaceCreateReply>>("workspace.create", (raw) =>
    workspaceCreateReply.parse(raw),
  ),
  open: defineOperation<GraphRow, GraphRow>("workspace.open", (raw) => graphRow.parse(raw)),
  list: defineOperation<GraphRow | undefined, z.infer<typeof workspaceListReply>>("workspace.list", (raw) =>
    workspaceListReply.parse(raw),
  ),
  plugins: defineOperation<GraphRow, GraphRow>("workspace.update-plugins", (raw) => graphRow.parse(raw)),
  catalog: defineOperation<GraphRow | undefined, z.infer<typeof catalogReply>>("marketplace.list", (raw) =>
    catalogReply.parse(raw),
  ),
  enable: defineOperation<GraphRow, GraphRow>("marketplace.enable", (raw) => graphRow.parse(raw)),
  addSource: defineOperation<GraphRow, GraphRow>("marketplace.add-source", (raw) => graphRow.parse(raw)),
};
