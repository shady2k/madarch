import type { UiSpace, UiSpaceAround } from "@madarch/contract-ui";

const TOP_MARGIN: Record<UiSpace, string> = {
  0: "mt-0",
  0.5: "mt-0.5",
  1: "mt-1",
  1.5: "mt-1.5",
  2: "mt-2",
  3: "mt-3",
  4: "mt-4",
  5: "mt-5",
  6: "mt-6",
};

const BOTTOM_MARGIN: Record<UiSpace, string> = {
  0: "mb-0",
  0.5: "mb-0.5",
  1: "mb-1",
  1.5: "mb-1.5",
  2: "mb-2",
  3: "mb-3",
  4: "mb-4",
  5: "mb-5",
  6: "mb-6",
};

export function spaceClasses(space?: UiSpaceAround): string | undefined {
  if (space === undefined) return undefined;
  const names: string[] = [];
  if (space.top !== undefined) names.push(TOP_MARGIN[space.top]);
  if (space.bottom !== undefined) names.push(BOTTOM_MARGIN[space.bottom]);
  return names.length === 0 ? undefined : names.join(" ");
}
