import { z } from 'zod';

const unique = <T>(values: T[]) => new Set(values).size === values.length;

export const accessAction = z.enum(['read', 'create', 'update', 'delete']);
export const accessKinds = z.array(z.string().trim().min(1).max(256)).min(1).max(2048).refine(unique);
export const accessActions = z.array(accessAction).min(1).max(4).refine(unique);
export const accessRights = z.strictObject({
  product: z.string().min(1).nullable(),
  actions: accessActions,
  kinds: accessKinds.nullable(),
});

export type AccessAction = z.infer<typeof accessAction>;
export type AccessRights = z.infer<typeof accessRights>;
export type DelegatedScope = { readonly action: AccessAction; readonly kinds: readonly string[] | 'all' | 'none' };

export const delegatedAttribution = z.strictObject({
  id: z.uuid(),
  client: z.string(),
  delegatedBy: z.uuid(),
  confirmedBy: z.literal('delegated-token'),
});

export type DelegatedAttribution = z.infer<typeof delegatedAttribution>;

export interface DelegatedPrincipal {
  readonly tokenId: string;
  readonly ownerId: string;
  readonly clientName: string;
  readonly rights: AccessRights;
}

export function allowsProduct(rights: AccessRights, product: string): boolean {
  return rights.product === null || rights.product === product;
}

export function allowsOperation(rights: AccessRights, scope: DelegatedScope): boolean {
  const kinds = rights.kinds;
  return rights.actions.includes(scope.action) &&
    (scope.kinds === 'none' || kinds === null || (scope.kinds !== 'all' && scope.kinds.length > 0 && scope.kinds.every(kind => kinds.includes(kind))));
}
