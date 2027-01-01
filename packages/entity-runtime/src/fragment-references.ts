import { z } from "zod";

export interface FragmentReferenceEntry {
  readonly targetId: string;
  readonly surface: string;
  readonly occurrence?: number;
}

export const fragmentReferenceEntry = z
  .object({
    targetId: z.string().trim().min(1),
    surface: z.string().trim().min(1),
    occurrence: z.number().int().nonnegative().optional(),
  })
  .transform(
    ({ targetId, surface, occurrence }): FragmentReferenceEntry =>
      occurrence === undefined ? { targetId, surface } : { targetId, surface, occurrence },
  );
