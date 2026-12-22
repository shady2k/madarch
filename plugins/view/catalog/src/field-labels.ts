import { messages, type Dictionaries } from "@madarch/contract-i18n";
import { schemaPresentation } from "@madarch/contract-ui";

export function catalogFieldLabel(owner: string, locales: Dictionaries | undefined, name: string): string {
  const key = `field-${encodeURIComponent(name)}`;
  if (locales) {
    const label = messages(`entity.${owner}`, locales)(key);
    if (label !== key) return label;
  }
  const label = messages(schemaPresentation.namespace, schemaPresentation.locales)(key);
  return label === key ? name : label;
}
