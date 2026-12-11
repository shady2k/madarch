import type { StatusWorkflow } from '../../graph/contract.js';

type Report = (path: (string | number)[], message: string) => void;

function mapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readStatusWorkflow(value: unknown, file: string, line: number, report: Report): StatusWorkflow | undefined {
  if (!mapping(value) || typeof value['field'] !== 'string' || value['field'].trim() === '' ||
    Object.keys(value).some(key => !['field', 'statuses', 'transitions', 'satisfies', 'queue'].includes(key))) {
    report([], 'a status detail is { field, statuses, transitions, satisfies?, queue? }');
    return;
  }
  const { field, statuses, transitions } = value;
  if (!Array.isArray(statuses) || statuses.length === 0 ||
    statuses.some(status => typeof status !== 'string' || status.trim() === '') || new Set(statuses).size !== statuses.length) {
    report(['statuses'], 'statuses lists distinct, non-empty names');
    return;
  }
  if (!Array.isArray(transitions)) {
    report(['transitions'], 'transitions lists { from, to } declarations');
    return;
  }
  const rules: StatusWorkflow['transitions'][number][] = [];
  const seen = new Set<string>();
  let valid = true;
  for (const [index, rule] of transitions.entries()) {
    const from = mapping(rule) ? rule['from'] : undefined;
    const to = mapping(rule) ? rule['to'] : undefined;
    const transition = `transition ${JSON.stringify(from) ?? '?'} -> ${JSON.stringify(to) ?? '?'}`;
    const refuse = (reason: string, key?: string): void => {
      valid = false;
      report(['transitions', index, ...(key === undefined ? [] : [key])], `${transition}: ${reason}`);
    };
    if (!mapping(rule) || typeof from !== 'string' || typeof to !== 'string' ||
      !statuses.includes(from) || !statuses.includes(to) || from === to) {
      refuse('from and to must be distinct declared statuses');
      continue;
    }
    const key = JSON.stringify([from, to]);
    if (seen.has(key)) refuse('declared twice');
    seen.add(key);
    for (const [name, entry] of Object.entries(rule)) {
      if (name === 'from' || name === 'to') continue;
      if (name === 'guards' || name === 'effects') {
        // This engine version registers no optional transition hooks.
        if (!Array.isArray(entry) || entry.length !== 0) refuse(`unknown transition ${name}: ${JSON.stringify(entry)}`, name);
      } else refuse(`unknown transition field ${JSON.stringify(name)} with value ${JSON.stringify(entry)}`, name);
    }
    rules.push({ from, to });
  }
  const { satisfies, queue } = value;
  if (satisfies !== undefined && (!Array.isArray(satisfies) ||
      new Set(satisfies).size !== satisfies.length || satisfies.some(status => !statuses.includes(status)))) {
    report(['satisfies'], 'satisfies lists distinct declared statuses');
    return;
  }
  let queueStates: StatusWorkflow['queue'];
  if (queue !== undefined) {
    if (!mapping(queue) || Object.keys(queue).length !== 2 ||
        typeof queue['ready'] !== 'string' || typeof queue['claimed'] !== 'string' ||
        !statuses.includes(queue['ready']) || !statuses.includes(queue['claimed']) ||
        (Array.isArray(satisfies) && [queue['ready'], queue['claimed']].some(status => satisfies.includes(status))) ||
        !rules.some(rule => rule.from === queue['ready'] && rule.to === queue['claimed']) ||
        !rules.some(rule => rule.from === queue['claimed'] && rule.to === queue['ready'])) {
      report(['queue'], 'queue declares ready and claimed statuses with transitions in both directions, neither satisfying a blocker');
      return;
    }
    queueStates = { ready: queue['ready'], claimed: queue['claimed'] };
  }
  return valid ? {
    file, line, field, statuses, transitions: rules,
    ...(satisfies === undefined ? {} : { satisfies: satisfies as string[] }),
    ...(queueStates === undefined ? {} : { queue: queueStates }),
  } : undefined;
}
