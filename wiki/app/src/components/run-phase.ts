import type { BadgeVariant } from './ui/badge.js';

const phaseFacets: Readonly<Record<string, BadgeVariant>> = {
  queued: 'arch',
  running: 'proc',
  paused: 'key',
  cancelling: 'key',
  succeeded: 'code',
  partial: 'key',
  stopped: 'key',
  cancelled: 'key',
  failed: 'attention',
};

export function runPhaseFacet(phase: string): BadgeVariant {
  return phaseFacets[phase] ?? 'outline';
}
