/**
 * Class name combiner for UI primitives. Joins truthy class tokens without extra runtime dependencies.
 */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

/**
 * Selects CSS class names for enabled boolean flags while keeping component complexity flat.
 */
export function flags(pairs: ReadonlyArray<readonly [boolean | undefined, string]>): string {
  return pairs
    .filter(([enabled]) => Boolean(enabled))
    .map(([, cls]) => cls)
    .join(" ");
}
