export function entityLabelKeys(
  fields: readonly string[],
  values: readonly string[],
  relations: readonly string[],
): readonly string[] {
  return [
    ...new Set([
      ...fields.map((field) => `field-${encodeURIComponent(field)}`),
      ...values.map((value) => `value-${value}`),
      ...relations.flatMap((type) => {
        const key = `rel-${encodeURIComponent(type)}`;
        return [`${key}:forward`, `${key}:inverse`];
      }),
    ]),
  ];
}

export function missingEntityLabels(
  keys: readonly string[],
  locales: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
) {
  return ["en", "ru"].flatMap((language) =>
    keys.flatMap((key) => {
      const entries = locales?.[language];
      const value = entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
      return typeof value === "string" && value.trim() ? [] : [{ language, key }];
    }),
  );
}
