import { z } from "zod";

type DiagramField = "participants" | "steps";
const nonblank = z.string().refine((value) => value.trim().length > 0);
const identity = z.object({ id: nonblank, label: nonblank });
const participants = z.array(
  identity
    .extend({ targetRef: nonblank.optional().catch(undefined) })
    .nullable()
    .catch(null),
);
const step = identity
  .extend({
    targetRef: nonblank.optional(),
    order: z.number().int().nonnegative(),
    note: z.string().optional(),
    from: nonblank.optional(),
    to: nonblank.optional(),
  })
  .refine(({ from, to }) => (from === undefined) === (to === undefined));
const steps = z.array(step.nullable().catch(null));

// Keep explicit null and missing fields distinct from supplied non-text values.
const fieldText = z
  .union([z.string(), z.null(), z.literal(false)])
  .optional()
  .catch(false);
const diagramFields = z.object({ goal: fieldText, participants: fieldText, steps: fieldText });
const diagramPatch = z.object({ patch: diagramFields.optional() });

function decodeItems<T>(value: z.output<typeof fieldText>, field: DiagramField, list: z.ZodType<T>): T {
  if (typeof value !== "string") throw new Error(`${field} must be a JSON array encoded as text`);
  const parse = () => {
    try {
      return list.safeParse(JSON.parse(value) as unknown);
    } catch {
      throw new Error(`${field} must contain valid JSON`);
    }
  };
  const items = parse();
  if (!items.success) throw new Error(`Invalid ${field} entries`);
  return items.data;
}

function validateParticipants(value: z.output<typeof fieldText>): void {
  const items = decodeItems(value, "participants", participants);
  if (items.length === 0) throw new Error("A primary participant is required");
  const ids = items.map((item) => {
    if (!item) throw new Error("Invalid participants entries");
    if (!item.targetRef) {
      throw new Error(
        "Each participant must include a nonblank targetRef pointing to an existing role, persona, or software-system.",
      );
    }
    return item.id;
  });
  if (new Set(ids).size !== items.length) throw new Error("Duplicate participants IDs");
}

function validateSteps(value: z.output<typeof fieldText>): void {
  const items = decodeItems(value, "steps", steps);
  if (items.some((item) => item === null)) throw new Error("Invalid steps entries");
  const valid = items.filter((item) => item !== null);
  if (new Set(valid.map((item) => item.id)).size !== items.length) throw new Error("Duplicate steps IDs");
  if (new Set(valid.map((item) => item.order)).size !== items.length) throw new Error("Duplicate step order");
}

export function validateDiagramFields(
  input: Parameters<typeof diagramFields.safeParse>[0],
  fieldContainer: "patch" | undefined,
): void {
  const data = fieldContainer ? diagramPatch.safeParse(input).data?.patch : diagramFields.safeParse(input).data;
  if (!data) return;
  const check = (field: keyof typeof data) => !fieldContainer || Object.hasOwn(data, field);
  if (check("goal") && !nonblank.safeParse(data.goal).success) throw new Error("A nonblank goal is required");
  if (check("participants")) validateParticipants(data.participants);
  if (data.steps != null) validateSteps(data.steps);
}
