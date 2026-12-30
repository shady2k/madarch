import { lookupLabel, missingLabel, type Dictionaries } from "@madarch/contract-i18n";
import { schemaPresentation } from "@madarch/contract-ui";

export function catalogFieldLabel(owner: string, locales: Dictionaries | undefined, name: string): string {
  const key = `field-${encodeURIComponent(name)}`;
  const plugin = `entity.${owner}`;
  return (
    lookupLabel(plugin, locales, key) ??
    lookupLabel(schemaPresentation.namespace, schemaPresentation.locales, key) ??
    missingLabel(plugin, key, "field")
  );
}

export function catalogFieldPurpose(
  owner: string,
  locales: Dictionaries | undefined,
  name: string,
): string | undefined {
  const key = `field-${encodeURIComponent(name)}-purpose`;
  const plugin = `entity.${owner}`;
  return (
    lookupLabel(plugin, locales, key) ?? lookupLabel(schemaPresentation.namespace, schemaPresentation.locales, key)
  );
}
