/** The repository catalogue, embedded as data rather than kind declarations in code. */
import { parseCatalogYaml } from '../product/manifest/catalog-yaml.js';
import { catalogFiles } from './catalog-files.js' with { type: 'macro' };

export const CATALOG_FILES: Readonly<Record<string, string>> = catalogFiles();

/** Parses a built-in asset selected by key, without accepting an external document. */
export function embeddedCatalogueValue(path: string): unknown {
  const text = CATALOG_FILES[path];
  if (typeof text !== 'string') throw new Error('catalog/' + path + ':1: no embedded catalogue file');
  return parseCatalogYaml(text);
}
