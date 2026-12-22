import type { RenderInput } from "@madarch/contract-renderer";
import { uniqueSafeIds } from "./safe-ids.ts";

type SequenceDocument = NonNullable<RenderInput["sequence"]>;

export function participantIds(sequence: SequenceDocument): Map<string, string> {
  return uniqueSafeIds(
    sequence.participants.map(({ id }) => id),
    (id) => `ma_actor_${id.replace(/[^A-Za-z0-9_]/g, "_")}`,
  );
}

export function orderedSteps(sequence: SequenceDocument) {
  return [...sequence.steps].sort((a, b) => a.order - b.order);
}

// Sequence aliases and messages use unquoted grammar. Encode delimiters before Mermaid parses them.
function sequenceText(label: string): string {
  return label.replace(/[^\p{L}\p{N} ]/gu, (char) => `#${String(char.codePointAt(0))};`);
}

export function sequenceMermaid(sequence: SequenceDocument): string {
  const ids = participantIds(sequence);
  const steps = orderedSteps(sequence);
  if (ids.size !== sequence.participants.length || new Set(steps.map((step) => step.id)).size !== steps.length)
    throw new Error("Sequence participant and step IDs must be unique");
  const actors = sequence.participants.map(
    ({ id, label }) => `  participant ${ids.get(id) ?? ""} as ${sequenceText(label || id)}`,
  );
  const messages = steps.map((step) => {
    const from = ids.get(step.from);
    const to = ids.get(step.to);
    if (!from || !to) throw new Error(`Unknown participant for sequence step ${step.id}`);
    return `  ${from}->>${to}: ${sequenceText(step.label || step.id)}`;
  });
  return ["sequenceDiagram", ...actors, ...messages, ""].join("\n");
}
