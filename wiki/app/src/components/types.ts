/**
 * What a page component is handed (decision 0036, section 7): the section of the template, the data the graph answered
 * under its alias, and the page's own runtime — where a press walks, how a table asks for its next page, how the
 * reader's language and role are spelled, and the product's names the frame read once.
 */
import type { ReactNode } from 'react';
import type { ComposedSection } from '../../../../src/page-contract/index.js';
import type { Navigation } from '../client.js';
import type { OpenPage } from '../address.js';

/** This machine's plugin isolation as the frame read it: what the start probe found, and what the person chose. */
export interface MachineSettings {
  readonly pluginIsolation: { readonly capable: boolean; readonly reason: string } | null;
  readonly pluginsUnconfined: boolean | null;
  /** Reads the settings again, after a page saved a choice. */
  readonly reload: () => void;
}

export interface SectionContext {
  readonly section: ComposedSection;
  readonly data: unknown;
  readonly language: string;
  readonly base: string;
  readonly busy: boolean;
  /** The page's variables as the composition bound them: a command component reads the one its parameters name. */
  readonly variables: Readonly<Record<string, unknown>>;
  readonly open: OpenPage;
  /** The same page, asked again with the variables the press named (a table's page, a filter, a sort). */
  readonly reload: (variables: Record<string, unknown>) => void;
  /**
   * Writes an address the page's own state holds — its filters, its mode — without asking the page again (ALX-3122): a
   * filter of data already read never re-asks the graph, and the page keeps its answer and the focus the reader holds.
   */
  readonly quiet?: (address: string) => void;
  readonly subject?: string;
  readonly diagramRevision?: string;
  readonly role?: string;
  readonly routeParams?: Readonly<Record<string, string>>;
  /** One section of this page drawn by its own component: what a `tabs` section shows inside its tab. */
  readonly renderSection: (id: string) => ReactNode;
  /** The product's name and the kinds the frame's navigation read: what a page's own words come from. */
  readonly product: string | null;
  readonly navigation: Navigation | null;
  /** Applies a role the reader chose on this page and keeps it for the frame. */
  readonly onRole?: (role: string) => void;
  /** The frame page or template page the address names, when it names one; an entity's page trails its kind instead. */
  readonly pageName: string | null;
  /** This machine's plugin isolation, read once by the frame; the page that offers the choice reads it here. */
  readonly machine?: MachineSettings;
  /** Kinds a unit publication just changed: a row that shows one wears a short highlight. */
  readonly changedKinds?: ReadonlySet<string>;
  /** The page already states this section's title above it (a collapsed section's press), so the component is not to
   *  state the same heading again (madarch-47vw.39). */
  readonly titleStated?: boolean;
}
