/** A reference by visible UID or by complete declared identity. */
export type ReadRef = { readonly uid: string } | {
  readonly kind: string;
  readonly key: Record<string, string | number | boolean>;
  readonly keyEdges?: Record<string, ReadRef>;
};
