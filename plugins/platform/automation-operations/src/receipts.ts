import type { Operations } from "@madarch/contract-operations";
import { parseId } from "./rule-input.ts";

export type Committed<T> = { outcome: "committed"; value: T };

export function committedValue(raw: Awaited<ReturnType<Operations["invoke"]>>) {
  if (!raw || typeof raw !== "object" || !("outcome" in raw) || raw.outcome !== "committed" || !("value" in raw)) {
    throw new Error("Invalid automation operation receipt");
  }
  return raw.value;
}

export function committedId(raw: Awaited<ReturnType<Operations["invoke"]>>): Committed<{ id: string }> {
  return { outcome: "committed", value: parseId(committedValue(raw)) };
}
