import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "./entity-test-operations.ts";

const overlayField = z.object({ value: z.string(), origin: z.string() }).and(graphRow);
const overlay = z.object({ revision: z.number(), fields: z.record(z.string(), overlayField) });
const writeReply = z.object({ outcome: z.string(), conflict: z.string().optional() });

export const taskTranslation = {
  read: defineEntityTestOperation("task.translation.read", overlay.nullable()),
  write: defineEntityTestOperation("task.translation.write", writeReply),
};
