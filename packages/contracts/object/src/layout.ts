import { z } from "zod";
import { version, type LayoutNode } from "./object.ts";
import { bounded, key } from "./shape.ts";
const common = { instanceId: key };
const node: z.ZodType<LayoutNode> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...common,
      kind: z.literal("region"),
      region: z.enum(["title", "properties", "body", "relations"]),
    }),
    z.strictObject({ ...common, kind: z.literal("field"), field: key, format: key }),
    z.strictObject({ ...common, kind: z.literal("extension"), extensionId: key }),
    z.strictObject({
      ...common,
      kind: z.literal("group"),
      axis: z.enum(["row", "column"]),
      children: z.array(node).min(1),
    }),
  ]),
);
const root = z
  .unknown()
  .refine((raw) => bounded(raw, "children", 16, 128, true))
  .pipe(node);
export const objectLayoutSchema = z.strictObject({ version, root });
