/**
 * The space a primitive carries: around itself (its own margin), and between its parts (a stack's or a list's gap).
 * A page names how much space it needs; the kit holds the class names, so no page writes a utility class of its own
 * (madarch-sj9t). The steps are the spacing scale the app already draws with, and every name is written out here
 * because the stylesheet is built from the classes it reads in the source.
 */

/** One step of the app's spacing scale. */
export type Space = 0 | 0.5 | 1 | 1.5 | 2 | 3 | 4 | 5 | 6;

/** The sides a primitive's own margin may sit on. */
export type SpaceAround = { readonly top?: Space; readonly bottom?: Space };

const TOP_MARGIN: Record<Space, string> = { 0: 'mt-0', 0.5: 'mt-0.5', 1: 'mt-1', 1.5: 'mt-1.5', 2: 'mt-2', 3: 'mt-3', 4: 'mt-4', 5: 'mt-5', 6: 'mt-6' };
const BOTTOM_MARGIN: Record<Space, string> = { 0: 'mb-0', 0.5: 'mb-0.5', 1: 'mb-1', 1.5: 'mb-1.5', 2: 'mb-2', 3: 'mb-3', 4: 'mb-4', 5: 'mb-5', 6: 'mb-6' };
const BOTTOM_PADDING: Record<Space, string> = { 0: 'pb-0', 0.5: 'pb-0.5', 1: 'pb-1', 1.5: 'pb-1.5', 2: 'pb-2', 3: 'pb-3', 4: 'pb-4', 5: 'pb-5', 6: 'pb-6' };

export function paddingClasses(padding?: { readonly bottom?: Space }): string | undefined {
  return padding?.bottom === undefined ? undefined : BOTTOM_PADDING[padding.bottom];
}

const GAP: Record<Space, string> = { 0: 'gap-0', 0.5: 'gap-0.5', 1: 'gap-1', 1.5: 'gap-1.5', 2: 'gap-2', 3: 'gap-3', 4: 'gap-4', 5: 'gap-5', 6: 'gap-6' };
const GAP_X: Record<Space, string> = { 0: 'gap-x-0', 0.5: 'gap-x-0.5', 1: 'gap-x-1', 1.5: 'gap-x-1.5', 2: 'gap-x-2', 3: 'gap-x-3', 4: 'gap-x-4', 5: 'gap-x-5', 6: 'gap-x-6' };
const GAP_Y: Record<Space, string> = { 0: 'gap-y-0', 0.5: 'gap-y-0.5', 1: 'gap-y-1', 1.5: 'gap-y-1.5', 2: 'gap-y-2', 3: 'gap-y-3', 4: 'gap-y-4', 5: 'gap-y-5', 6: 'gap-y-6' };

/** The class names of a primitive's own margin, or undefined when it sits flush with its neighbours. */
export function spaceClasses(space?: SpaceAround): string | undefined {
  if (space === undefined) return undefined;
  const names: string[] = [];
  if (space.top !== undefined) names.push(TOP_MARGIN[space.top]);
  if (space.bottom !== undefined) names.push(BOTTOM_MARGIN[space.bottom]);
  return names.length === 0 ? undefined : names.join(' ');
}

/** The class names of the space between a stack's or a list's parts. */
export function gapClasses(gap?: Space, gapX?: Space, gapY?: Space): string | undefined {
  const names: string[] = [];
  if (gap !== undefined) names.push(GAP[gap]);
  if (gapX !== undefined) names.push(GAP_X[gapX]);
  if (gapY !== undefined) names.push(GAP_Y[gapY]);
  return names.length === 0 ? undefined : names.join(' ');
}
