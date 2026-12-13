import { z } from 'zod';
import { parseCatalogYaml } from '../product/manifest/kinds.js';
import { CATALOG_FILES } from '../knowledge/catalog-assets.js';

const scopeFile = 'policies/openbot.yaml';
const name = z.string().min(1);

/** The shipped policy limits the grant. The published graph supplies the actual kind and edge contracts. */
export const openBotScope = z.strictObject({ scenario: name, step: name, parent: name })
  .parse(parseCatalogYaml(CATALOG_FILES[scopeFile]!));
