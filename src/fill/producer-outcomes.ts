/** Observable producer results, published as ordinary system.unit assertions. */

export type ProducerOutcome = 'completed' | 'unchanged' | 'empty' | 'inapplicable' | 'abstained' | 'failed';
/**
 * How a producer's turn ended, as the turn itself recorded it: `complete` for an answer that read every
 * place it selected, `partial` for one that published what it could read and left others out, and
 * `inapplicable` for a search that found no applicable place. The outcome alone does not say this — a
 * partial answer is a `completed` one where it published facts — so the completion records it beside the
 * outcome, and a finalizer reads both.
 */
export type ProducerEnd = 'complete' | 'partial' | 'inapplicable';
export interface ProducerOutcomeDraft {
  readonly plugin: string;
  readonly kind: string;
  readonly outcome: ProducerOutcome;
  readonly produced: number;
  /** The turn's own terminal state; a stage that answers deterministically names none, so its answer is complete. */
  readonly end?: ProducerEnd;
  /** How many places the turn could not read: an answer with a problem is no clean answer. */
  readonly problems?: number;
  /** This completion covers the product's whole kind, including all partitions of a split output. */
  readonly wholeProduct?: boolean;
  readonly reason?: string;
  readonly producerVersion?: string;
  /**
   * The atomic groups the turn's LAST final reconcile pass left deferred, as that pass confirmed them in this attempt:
   * references only. A completion records them only where the turn ended `complete` with no problem, so a failed or
   * partial attempt confirms nothing, and nothing here counts as a retired fact.
   */
  readonly deferred?: readonly { readonly operationKey: string; readonly groupKey: string }[];
}
export interface ProducerRunOutcome extends ProducerOutcomeDraft {
  readonly runId: string;
  readonly unitId: string;
  readonly generation: number;
  /**
   * The run that produced this generation, where the run asked about inherited it instead: the answer is that run's own
   * and this one is only holding it (ALX-3959). Absent when the run asked about produced the generation itself.
   */
  readonly producedIn?: string;
  /** The producing run's own answer, where the alias above replaced it with the fill's bookkeeping `unchanged`. */
  readonly sourceOutcome?: ProducerOutcome;
}

export function producerSucceeded(outcome: ProducerOutcome): boolean {
  // An inapplicable answer is a search that found no applicable place, so the producer did its work: the kind's absence
  // is its result, not a silence of the producer.
  return outcome === 'completed' || outcome === 'unchanged' || outcome === 'empty' || outcome === 'inapplicable';
}

/**
 * Whether a completion is one a finalizer may act on: the producer succeeded AND its turn ended completely
 * with no place left unread. `producerSucceeded` is not enough — a `partial` answer that published facts is
 * recorded as `completed`, and a `complete` answer can carry problems — so the two decorations the turn
 * wrote beside its outcome are what decide. A producer that names no terminal state is a deterministic
 * stage of the run rather than a turn that could answer partly, so its success stands as a clean one.
 */
export function producerClean(completion: { readonly outcome: ProducerOutcome; readonly end?: ProducerEnd; readonly problems?: number }): boolean {
  if (!producerSucceeded(completion.outcome)) return false;
  if (completion.end === 'partial') return false;
  return (completion.problems ?? 0) === 0;
}
