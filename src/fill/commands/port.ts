import type { GraphContract } from '../../graph/contract.js';

export type CommandName = 'put_entities' | 'put_relations' | 'retract_facts' | 'open_question' | 'report_problem' | 'finish_fill';

interface KindGrant {
  readonly kind: string;
  readonly fields: readonly string[];
}

interface RelationGrant extends KindGrant {
  /** Endpoint pairs selected by the effective plan. */
  readonly ends?: readonly { readonly from: string; readonly to: string }[];
}

export interface FillCommandPort {
  readonly contract: GraphContract;
  readonly revision: string;
  readonly primary?: KindGrant;
  readonly relations: readonly RelationGrant[];
  readonly canRetract: boolean;
  readonly canAsk: boolean;
  execute(name: CommandName, input: unknown): Promise<Record<string, unknown>>;
}
