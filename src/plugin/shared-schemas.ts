import { z } from 'zod';
import type { Static, TSchema } from 'typebox';
import { PluginEntityRef } from './data-schemas.js';

/**
 * The lifecycle and the application share entity references and evidence. TypeBox's
 * cyclic entity uses a relative ID. Normalize it to a document-local pointer before
 * importing the shared schema into Zod.
 */
export function sharedPluginSchema<T extends TSchema>(schema: T): z.ZodType<Static<T>> {
  const entityDefinition = (PluginEntityRef as unknown as { $defs: { Entity: object } }).$defs.Entity;
  const document = JSON.parse(JSON.stringify({ ...schema, $defs: { Entity: entityDefinition } }, (key, value) => {
    if (key === '$id' && value === 'Entity') return undefined;
    if (key === '$ref' && value === 'Entity') return '#/$defs/Entity';
    return value;
  }));
  return z.fromJSONSchema(document) as z.ZodType<Static<T>>;
}
