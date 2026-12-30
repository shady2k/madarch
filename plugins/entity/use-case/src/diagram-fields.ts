type DiagramField = "participants" | "steps";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validStep(item: Record<string, unknown>): boolean {
  const { from, to, order, note } = item;
  return (
    ((from === undefined && to === undefined) || (requiredText(from) && requiredText(to))) &&
    Number.isSafeInteger(order) &&
    Number(order) >= 0 &&
    (note === undefined || typeof note === "string")
  );
}

function validItem(item: unknown, field: DiagramField): item is Record<string, unknown> & { id: string } {
  if (!isRecord(item) || !requiredText(item["id"]) || !requiredText(item["label"])) return false;
  if (field === "participants") {
    if (!requiredText(item["targetRef"]))
      throw new Error(
        "Each participant must include a nonblank targetRef pointing to an existing role, persona, or software-system.",
      );
    return true;
  }
  if (item["targetRef"] !== undefined && !requiredText(item["targetRef"])) return false;
  return validStep(item);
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
  const items = parseItems(value, field);
  if (field === "participants" && items.length === 0) throw new Error("A primary participant is required");
  if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error(`Duplicate ${field} IDs`);
  if (field === "steps" && new Set(items.map((item) => item["order"])).size !== items.length)
    throw new Error("Duplicate step order");
}

export function validateDiagramFields(input: unknown, fieldContainer: "patch" | undefined): void {
  if (!isRecord(input)) return;
  const data = fieldContainer === undefined ? input : input[fieldContainer];
  if (!isRecord(data)) return;
  const check = (field: string) => !fieldContainer || Object.hasOwn(data, field);
  if (check("goal") && !requiredText(data["goal"])) throw new Error("A nonblank goal is required");
  if (check("participants")) validateItems(data["participants"], "participants");
  if (data["steps"] != null) validateItems(data["steps"], "steps");
}
