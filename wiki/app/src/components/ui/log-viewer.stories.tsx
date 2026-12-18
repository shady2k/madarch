import { useEffect, useMemo, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  LogViewer, type LogViewerEntry, type LogViewerFilters, type LogViewerLabels,
} from './log-viewer.js';

const LOG_ENTRIES: readonly LogViewerEntry[] = [
  {
    id: 'sample-1',
    at: '2026-11-15T09:41:02.114Z',
    level: 'info',
    source: 'fill',
    run: 'fill-sample',
    unit: 'disk:code.file',
    message: 'Unit extracted from repository snapshot.',
    quoted: false,
    detail: null,
    fields: { attempt: '1', fence: '3' },
  },
  {
    id: 'sample-2',
    at: '2026-11-15T09:41:02.480Z',
    level: 'warn',
    source: 'plugin',
    run: 'fill-sample',
    unit: 'disk:code.file',
    message: 'the plugin read a file whose language its parser does not know',
    quoted: true,
    detail: null,
    fields: { path: 'repos/app/src/notes.txt' },
  },
  {
    id: 'sample-3',
    at: '2026-11-15T09:41:07.007Z',
    level: 'error',
    source: 'fill',
    run: 'fill-sample',
    unit: 'disk:code.repository',
    message: 'The plugin session failed: src/index.ts:3: the fixture plugin refused the unit',
    raw: 'the plugin session failed: src/index.ts:3: the fixture plugin refused the unit',
    quoted: false,
    detail: 'Error: the plugin is pinned to bun 1.4.5, and this madarch runs another interpreter\n    at startPluginProcess (src/plugin/sandbox.ts:210:11)',
    detailLabel: 'Plugin error output',
    fields: { code: 'plugin-closure', file: 'madarch/plugins.lock', path: 'plugins/disk/plugin.json' },
  },
  {
    id: 'sample-4',
    at: '2026-11-15T09:41:07.240Z',
    level: 'info',
    source: 'store',
    run: null,
    unit: null,
    message: 'database system is ready to accept connections',
    quoted: true,
    detail: null,
    fields: {},
  },
  {
    id: 'sample-5',
    at: '2026-11-15T09:41:08.902Z',
    level: 'debug',
    source: 'agent',
    run: 'fill-sample',
    unit: 'agent-fill:doc.term',
    message: 'Tool call: Read docs/terms.md (completed)',
    quoted: false,
    detail: null,
    fields: {},
  },
];

const DEFAULT_FILTERS: LogViewerFilters = {
  source: '',
  level: '',
  run: '',
  from: '',
  to: '',
  query: '',
};

const LOG_LABELS: LogViewerLabels = {
  source: 'Source',
  level: 'Level',
  run: 'Run',
  from: 'From',
  to: 'To',
  search: 'Search',
  all: 'All',
  older: 'Load older',
  empty: 'No log entries match the current filters.',
  loading: 'Loading logs…',
  follow: 'Follow',
  pause: 'Pause',
  copy: 'Copy entry',
  copied: 'Copied',
  context: 'Context',
  details: 'Log entries',
  quoted: 'Quoted',
  dateTime: {
    none: 'Any time',
    title: 'Pick a moment',
    clear: 'Clear',
    done: 'Done',
    hour: 'Hour',
    minute: 'Minute',
    second: 'Second',
    previous: 'Previous month',
    next: 'Next month',
    close: 'Close',
  },
  levels: {
    debug: 'Debug',
    info: 'Info',
    warn: 'Warn',
    error: 'Error',
  },
};

const SOURCES = [
  { value: 'fill', label: 'Fill' },
  { value: 'plugin', label: 'Plugin' },
  { value: 'agent', label: 'Agent' },
  { value: 'store', label: 'Store' },
] as const;

const RUNS = [{ value: 'fill-sample', label: 'fill-sample' }] as const;

const meta = {
  title: 'v4/Log Viewer',
  component: LogViewer,
  args: {
    entries: LOG_ENTRIES,
    filters: DEFAULT_FILTERS,
    sources: SOURCES,
    runs: RUNS,
    labels: LOG_LABELS,
    live: false,
    loading: false,
    more: false,
    summary: '5 shown of 5 scanned',
    height: 300,
    locale: 'en',
    onFilters: (_filters: LogViewerFilters) => undefined,
    onLive: (_live: boolean) => undefined,
  },
  argTypes: {
    live: { control: 'boolean' },
    loading: { control: 'boolean' },
    more: { control: 'boolean' },
    summary: { control: 'text' },
    locale: { control: 'select', options: ['en', 'ru'] },
  },
} satisfies Meta<typeof LogViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

function momentOf(value: string): number | undefined {
  if (value === '') return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

function summaryOf(template: string | undefined, shown: number, total: number): string | undefined {
  if (template === undefined) return undefined;
  const match = template.match(/^(\d+) shown of (\d+) scanned$/);
  if (match === null) return template;
  const scanned = Math.max(Number(match[2]), total);
  return `${String(shown)} shown of ${String(scanned)} scanned`;
}

export const Default: Story = {
  render: function Render(args) {
    const [filters, setFilters] = useState(args.filters);
    const [live, setLive] = useState(args.live);
    useEffect(() => { setFilters(args.filters); }, [args.filters]);
    useEffect(() => { setLive(args.live); }, [args.live]);
    const filtered = useMemo(() => {
      const fromAt = momentOf(filters.from);
      const toAt = momentOf(filters.to);
      const needle = filters.query.trim().toLowerCase();
      return args.entries.filter((entry) => {
        if (filters.source !== '' && entry.source !== filters.source) return false;
        if (filters.level !== '' && entry.level !== filters.level) return false;
        if (filters.run !== '' && entry.run !== filters.run) return false;
        if (fromAt !== undefined || toAt !== undefined) {
          const entryAt = entry.at === null ? undefined : momentOf(entry.at);
          if (fromAt !== undefined && (entryAt === undefined || entryAt < fromAt)) return false;
          if (toAt !== undefined && (entryAt === undefined || entryAt > toAt)) return false;
        }
        if (needle !== '') {
          const haystack = `${entry.message}\n${entry.raw ?? ''}\n${entry.detail ?? ''}`.toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
        return true;
      });
    }, [args.entries, filters]);
    const summary = summaryOf(args.summary, filtered.length, args.entries.length);
    return (
      <LogViewer
        {...args}
        entries={filtered}
        filters={filters}
        live={live}
        summary={summary}
        onFilters={(next) => { setFilters(next); args.onFilters(next); }}
        onLive={(next) => { setLive(next); args.onLive(next); }}
      />
    );
  },
};

export const SelectedError: Story = {
  ...Default,
  args: {
    filters: { ...DEFAULT_FILTERS, level: 'error', query: 'refused' },
    initialSelectedId: 'sample-3',
    summary: '1 shown of 5 scanned',
  },
};

export const Empty: Story = {
  ...Default,
  args: {
    entries: [],
    summary: '0 shown of 0 scanned',
  },
};

export const Loading: Story = {
  ...Default,
  args: {
    entries: [],
    loading: true,
    summary: undefined,
  },
};

export const Live: Story = {
  ...Default,
  args: {
    entries: LOG_ENTRIES.slice(-2),
    live: true,
    more: true,
    summary: '2 shown of 5 scanned',
  },
};
