/** The product-relative address the wiki uses for an entity. */
export function entityAddress(kind: string, id: string): string {
  return `/e/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`;
}

export interface DiagramEndpoint {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly label: string;
}

export interface DiagramConstraint {
  readonly id: string;
  readonly label?: string;
  readonly direction?: 'outgoing' | 'incoming' | 'self';
  readonly onDelete?: string;
  readonly onUpdate?: string;
  readonly pairs: readonly {
    readonly from: DiagramEndpoint;
    readonly to: DiagramEndpoint;
    readonly evidence?: unknown;
    readonly sourceTrail?: unknown;
  }[];
}
