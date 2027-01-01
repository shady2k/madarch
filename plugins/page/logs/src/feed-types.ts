import { record } from "@madarch/contract-ui";
import { isEventItem, type EventItem } from "./event-row.tsx";

export type EventFilters = Readonly<Record<string, string>>;
export type FeedState = {
  items: readonly EventItem[];
  cursor?: string;
  total?: number;
  status: string;
  loaded?: boolean;
};
export type RefreshPage = { readonly items: readonly EventItem[]; readonly snapshot?: string };
export type FeedRequest = Readonly<{
  state: FeedState;
  load: (cursor?: string) => Promise<void>;
  refresh: () => Promise<RefreshPage | null>;
  apply: (page: RefreshPage) => void;
  prepend: (items: readonly EventItem[]) => void;
}>;

export const asRows = (raw: unknown): EventItem[] => {
  const rows = record(raw)?.items;
  return Array.isArray(rows) ? rows.filter(isEventItem) : [];
};
