import { record } from "@madarch/contract-ui";

interface Item {
  readonly id: string;
  readonly label: string;
  readonly href?: string;
  readonly title?: string;
  readonly targetRef?: string;
  readonly note?: string;
}

interface Step extends Item {
  readonly order: number;
  readonly from?: string;
  readonly to?: string;
}

function array(value: unknown): unknown[] {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

function link(href: unknown): { href?: string } {
  return typeof href === "string" && /^(?:#|\/(?!\/)|https?:\/\/[^/])/i.test(href) && !/[\s\\\p{Cc}]/u.test(href)
    ? { href }
    : {};
}

function item(raw: unknown): Item | undefined {
  const row: Partial<Record<keyof Item, unknown>> | undefined = record(raw);
  if (typeof row?.id !== "string" || typeof row.label !== "string") return undefined;
  const { id, label, href, targetRef, title, note } = row;
  return {
    id,
    label,
    ...link(href),
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof targetRef === "string" ? { targetRef } : {}),
    ...(typeof note === "string" ? { note } : {}),
  };
}

function step(raw: unknown): Step | undefined {
  const entry = item(raw);
  const row: Partial<Record<keyof Step, unknown>> | undefined = record(raw);
  if (!entry || typeof row?.order !== "number") return undefined;
  const endpoints = typeof row.from === "string" && typeof row.to === "string" ? { from: row.from, to: row.to } : {};
  return { ...entry, ...endpoints, order: row.order };
}

export function readSequence(props: Record<string, unknown> | undefined) {
  const participants = array(props?.participants ?? props?.actors).flatMap((raw) => item(raw) ?? []);
  const labels = new Map(participants.map((p) => [p.id, p.label]));
  const steps = array(props?.steps)
    .flatMap((raw) => step(raw) ?? [])
    .sort((a, b) => a.order - b.order);
  if (!steps.length) return undefined;
  const diagramSteps = steps.filter(
    ({ from, to }) => from !== undefined && to !== undefined && labels.has(from) && labels.has(to),
  );
  return { participants, steps, diagramSteps };
}

export type Sequence = NonNullable<ReturnType<typeof readSequence>>;
export type SequenceItem = Item;
