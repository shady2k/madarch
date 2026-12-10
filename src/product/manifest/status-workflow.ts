import type { StatusWorkflow } from '../../graph/contract.js';

type Report = (path: (string | number)[], message: string) => void;

function mapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readStatusWorkflow(value: unknown, file: string, line: number, report: Report): StatusWorkflow | undefined {
  if (!mapping(value) || typeof value['field'] !== 'string' || value['field'].trim() === '' ||
    Object.keys(value).some(key => !['field', 'statuses', 'transitions'].includes(key))) {
    report([], 'a status detail is { field, statuses, transitions }');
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
  return valid ? { file, line, field, statuses, transitions: rules } : undefined;
}
