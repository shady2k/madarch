import { DEFAULT_HOST_LIMITS } from '../plugin/host-limits.js';

/** How long the queue allows silence between run or unit claim heartbeats. */
export const RUN_JOB_HEARTBEAT_SECONDS = 30;

/**
 * The queue one product's units wait in. A unit job of a run is a process still owing the run work, so a stop reads it
 * beside the run's own `fill-runs` job before it decides that nobody holds the run any more (ALX-2172).
 */
export const FILL_UNIT_QUEUE = 'fill-units';

/** pg-boss's maximum run attempt and liveness bounds; no engine-owned lease table. */
export const RUN_JOB_LEASE_SECONDS = 24 * 60 * 60;

/**
 * Covers the plugin host's runBound (src/plugin/host.ts:912): max(runMs, agentUnitMs + 60 s),
 * plus its handshake and five minutes for orchestration. Heartbeat checks liveness, not this ceiling.
 */
export function unitJobAttemptSeconds(agentMinutes = DEFAULT_HOST_LIMITS.agentUnitMs / 60_000): number {
  const agentUnitMs = Math.max(DEFAULT_HOST_LIMITS.agentUnitMs, agentMinutes * 60_000);
  return Math.ceil((DEFAULT_HOST_LIMITS.handshakeMs + Math.max(DEFAULT_HOST_LIMITS.runMs, agentUnitMs + 60_000)) / 1000) + 5 * 60;
}

/** The default claim ceiling, before the product's plugin bounds are read. */
export const UNIT_JOB_ATTEMPT_SECONDS = unitJobAttemptSeconds();
