import { z } from "zod";
import { defineEntityTestOperation } from "./entity-test-operations.ts";

export const archifyPreviewOperation = defineEntityTestOperation("archify.preview", z.object({ html: z.string() }));
