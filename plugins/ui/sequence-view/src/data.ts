import { z } from "zod";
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

function rows(input: object | undefined, key: "participants" | "steps"): readonly object[] {
  const props = record(input);
  const value = key === "participants" ? (props?.participants ?? props?.actors) : props?.steps;
  if (typeof value === "string") return parseRows(value);
  return Array.isArray(value) ? objectRows(value) : [];
}

const jsonRows = z.array(
  z
    .custom<object>((entry) => record(entry) !== undefined)
    .optional()
    .catch(undefined),
);

function parseRows(value: string): readonly object[] {
  try {
    return jsonRows.parse(JSON.parse(value)).filter((entry): entry is object => entry !== undefined);
  } catch {
    return [];
  }
}

function objectRows(items: readonly object[]): readonly object[] {
  return items.map(record).filter((row) => row !== undefined);
}

function link(href: string): { href?: string } {
  return /^(?:#|\/(?!\/)|https?:\/\/[^/])/i.test(href) && !/[\s\\\p{Cc}]/u.test(href) ? { href } : {};
}

function item(raw: object): Item | undefined {
  const row = record(raw);
  if (typeof row?.id !== "string" || typeof row.label !== "string") return undefined;
  const { id, label, href, targetRef, title, note } = row;
  return {
    id,
    label,
    ...(typeof href === "string" ? link(href) : {}),
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof targetRef === "string" ? { targetRef } : {}),
    ...(typeof note === "string" ? { note } : {}),
  };
}

function step(raw: object): Step | undefined {
  const entry = item(raw);
  const row = record(raw);
  if (!entry || typeof row?.order !== "number") return undefined;
  const endpoints = typeof row.from === "string" && typeof row.to === "string" ? { from: row.from, to: row.to } : {};
  return { ...entry, ...endpoints, order: row.order };
}

export function readSequence(props: object | undefined) {
  const participants = rows(props, "participants").flatMap((raw) => item(raw) ?? []);
  const labels = new Map(participants.map((p) => [p.id, p.label]));
  const steps = rows(props, "steps")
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
