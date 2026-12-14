/** Decode catalogue YAML where the caller owns the source bytes. */
export function parseCatalogYaml(text: string): unknown {
  return Bun.YAML.parse(text);
}
