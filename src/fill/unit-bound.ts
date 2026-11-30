/**
 * A unit stopped by a bound its run declares (owner's decision, 2026-11-15): the wall-clock bound of an agent unit, the
 * silence a plugin may keep, the run's own deadline, or the token cap the fill was pressed with. The loop breaker
 * (`src/fill/turn-breaker.ts`) and an answer madarch cannot take — no JSON envelope, no final marker, a contract
 * refusal — are the same kind of stop (owner's decision, 2026-11-30): another attempt meets the same wall, or makes the
 * same loop. The run fails the unit with this reason instead of spending its retries on it — except for `pause`, the
 * run's own spend bound: that one releases the generation as cancelled by the pause and spends no retry, because the same
 * run continues the scope later (owner's decision, 2026-11-30).
 *
 * It is an error and not a value because the stage's `execute` answers a draft, a split or a block, and a stop is none
 * of them: the plugin turn raises it, and the attempt's own phase fails the unit rather than retrying it.
 */
export class UnitBoundStop extends Error {
  constructor(
    /**
     * Which bound stopped the unit: the agent's time, the plugin's silence, the run's time, the fill's tokens, the loop
     * breaker's own bound, an answer the engine cannot take, or the run's own spend bound pausing it (`pause`: the run
     * pauses, the generation is released and the same run continues it later).
     */
    readonly bound: 'agent-time' | 'plugin-silence' | 'run-time' | 'tokens' | 'loop' | 'answer' | 'pause',
    message: string,
  ) {
    super(message);
    this.name = 'UnitBoundStop';
  }
}
