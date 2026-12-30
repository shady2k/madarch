import type { UiBadgeVariant } from "./components.ts";
/** Optional operation names are resolved against the current workspace's visible descriptors. */
type UiGlossaryBindings = Readonly<{
  pageId?: string;
  createHintKey?: string;
  operations?: Readonly<Partial<Record<"list" | "schema" | "get" | "create", string>>>;
}>;

type UiAutomationBindings = Readonly<{
  defaultWorkflow?: Readonly<{ id: string; operation: string; titles?: Readonly<Record<string, string>> }>;
  operations?: Readonly<{
    rule?: Readonly<Partial<Record<"list" | "create" | "update" | "delete", string>>>;
    run?: Readonly<Partial<Record<"list" | "get" | "start" | "cancel", string>>>;
    schedule?: Readonly<{ preview?: string }>;
  }>;
  ruleFields?: Readonly<
    Record<"id" | "revision" | "name" | "enabled" | "trigger" | "operation" | "input", string> & { nextRunAt?: string }
  >;
  triggerFields?: Readonly<Record<"topic" | "cron" | "timeZone", string>>;
  runFields?: Readonly<
    Record<"id" | "ruleId" | "name" | "startedAt" | "finishedAt" | "status", string> & {
      ruleRevision?: string;
      queuedAt?: string;
      error?: string;
      summary?: string;
    }
  >;
  labels?: Readonly<Record<string, string>>;
  runStatus?: Readonly<{
    labelKeys: Readonly<Record<string, string>>;
    cancellable: readonly string[];
    attention: readonly string[];
    variants?: Readonly<Record<string, UiBadgeVariant>>;
  }>;
}>;

type UiEvidencePanelBindings = Readonly<{
  operations?: Readonly<Partial<Record<"page" | "dependents" | "get" | "excerpt", string>>>;
  relation?: Readonly<{ id: string; direction: "forward" | "inverse" }>;
  fields?: Readonly<
    Record<
      | "page"
      | "name"
      | "section"
      | "text"
      | "staleReason"
      | "acceptance"
      | "freshness"
      | "availability"
      | "support"
      | "language"
      | "version"
      | "author",
      string
    >
  >;
  excerptFields?: Readonly<Record<"path" | "content" | "lines" | "commitSha", string>>;
  /** Read field and enum labels from this visible descriptor's collection.locales. */
  localeOperation?: string;
  section?: string;
  markers?: Readonly<Record<"proposed" | "stale" | "missing" | "unknown", string>>;
}>;

type UiRelationsBindings = Readonly<{
  operations?: Readonly<Partial<Record<"nodes", string>>>;
}>;

export interface UiProfileNodeProps {
  readonly glossary?: UiGlossaryBindings;
  readonly automations?: UiAutomationBindings;
  readonly evidencePanel?: UiEvidencePanelBindings;
  readonly relations?: UiRelationsBindings;
}
