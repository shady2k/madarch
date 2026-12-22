const DIAGRAM_FIELDS = ["participants", "steps"] as const;
type DiagramField = (typeof DIAGRAM_FIELDS)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validStep(item: Record<string, unknown>): boolean {
  const { from, to, order, note } = item;
  return (
    requiredText(from) &&
    requiredText(to) &&
    Number.isSafeInteger(order) &&
    Number(order) >= 0 &&
    (note === undefined || typeof note === "string")
  );
}

function validItem(item: unknown, field: DiagramField): item is Record<string, unknown> & { id: string } {
  if (!isRecord(item) || !requiredText(item["id"]) || !requiredText(item["label"])) return false;
  if (item["targetRef"] !== undefined && !requiredText(item["targetRef"])) return false;
  return field === "participants" || validStep(item);
}

function parseItems(value: unknown, field: DiagramField): readonly (Record<string, unknown> & { id: string })[] {
  if (typeof value !== "string") throw new Error(`${field} must be a JSON array encoded as text`);
  let items: unknown;
  try {
    items = JSON.parse(value);
  } catch {
    throw new Error(`${field} must contain valid JSON`);
  }
  if (!Array.isArray(items) || !items.every((item: unknown) => validItem(item, field)))
    throw new Error(`Invalid ${field} entries`);
  return items;
}

function validateItems(value: unknown, field: DiagramField): void {
  if (value === undefined || value === null) return;
  const items = parseItems(value, field);
  if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error(`Duplicate ${field} IDs`);
  if (field === "steps" && new Set(items.map((item) => item["order"])).size !== items.length)
    throw new Error("Duplicate step order");
}

export function validateDiagramFields(input: unknown, fieldContainer: "patch" | undefined): void {
  if (!isRecord(input)) return;
  const data = fieldContainer === undefined ? input : input[fieldContainer];
  if (!isRecord(data)) return;
  for (const field of DIAGRAM_FIELDS) validateItems(data[field], field);
}
