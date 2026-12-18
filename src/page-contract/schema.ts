/**
 * The page contract as data (decision 0036, section 9): the JSON Schema of a template file (section 6) and of every
 * component's parameters (section 7). One module holds both sides of the mechanism: the server validates a product's
 * templates against it before it serves, and the app reads the same declarations to compose a page and draw a section.
 *
 * A schema here is plain JSON Schema (draft 2020-12). The validator compiles it with Ajv, which enforces every keyword
 * of the dialect and names the failing `instancePath`, and the finding is drawn at the line of the YAML node that path
 * stands on — so a schema may state `minimum` and any other keyword beside the ones it states today (ALX-3175).
 */

/** A text a template states in the interface languages: `{ en: Facts, ru: Факты }`. */
export const LOCALIZED_TEXT_SCHEMA = {
  type: 'object',
  minProperties: 1,
  properties: { en: { type: 'string' }, ru: { type: 'string' } },
  additionalProperties: { type: 'string' },
} as const;

/** The components the app draws today. A template naming anything else is refused. */
export const COMPONENT_NAMES = [
  'header', 'details', 'facts', 'stats-strip', 'fact', 'text', 'file-text', 'relations', 'table', 'bars', 'treemap', 'diagram', 'source', 'source-page', 'tabs', 'search', 'kinds',
  // Command components (section 7): they call the command API and read what they show from the retained command reads.
  'catalogue', 'dependencies', 'prepare', 'runs', 'first-run', 'fill-kind', 'run', 'problem-actions', 'settings-form', 'sources',
  'product-overview', 'repositories', 'logs', 'authored', 'agent-journal',
] as const;
export type ComponentName = (typeof COMPONENT_NAMES)[number];

const FORMATS = ['text', 'number', 'percent', 'date', 'bytes', 'link', 'links', 'commit', 'hash', 'boolean', 'group', 'purpose', 'audience', 'class', 'repository'] as const;
export type FieldFormat = (typeof FORMATS)[number];

/** Accept only formats the component schemas declare. */
export function isFieldFormat(value: unknown): value is FieldFormat {
  return typeof value === 'string' && FORMATS.some(format => format === value);
}
const OPERATORS = ['_eq', '_neq', '_in', '_nin', '_contains', '_like', '_lt', '_lte', '_gt', '_gte', '_is_null'] as const;

const LABELLED_PATH = { label: LOCALIZED_TEXT_SCHEMA, path: { type: 'string' } } as const;

const labelledPaths = (extra: Record<string, unknown> = {}) => ({
  type: 'array',
  minItems: 1,
  items: { type: 'object', required: ['label', 'path'], additionalProperties: false, properties: { ...LABELLED_PATH, ...extra } },
});

/**
 * One section's parameters, by component (section 7). Every parameter is optional unless the list of required names
 * holds it; a text parameter is `{ en, ru }`, and `path` is a dot path into the section's data (a number stands for
 * an index, `.` or the empty string for the section's own data).
 */
export const COMPONENT_SCHEMAS: Readonly<Record<ComponentName, {
  readonly parameters: Record<string, unknown>;
  readonly required: readonly string[];
  /**
   * The component draws the section's `emptyText` when the section asks the graph nothing: the query-free form of a
   * section is honest only there, and a section of any other component that states no query holds nothing at all
   * (ALX-2621, finding 6).
   */
  readonly drawsEmptyWithoutQuery?: true;
}>> = {
  header: {
    parameters: {
      titlePath: { type: 'string' },
      kindPath: { type: 'string' },
      provenancePath: { type: 'string' },
      'metadata-line': labelledPaths({ format: { type: 'string', enum: ['text', 'number', 'badge'] }, entityPath: { type: 'string' }, qualifyByTrail: { type: 'boolean' }, values: { type: 'object', additionalProperties: LOCALIZED_TEXT_SCHEMA } }),
      provenanceRepositoryKind: { type: 'string' },
      /** The home page takes the product's own name from the frame, not the home entity's page title. */
      productTitle: { type: 'boolean' },
      /** The page stands directly in the product (the entity catalogue): its trail starts at the product's own page. */
      productCrumb: { type: 'boolean' },
      /** The containers the graph answered, each a link: the list of `{id, kind, label}` the breadcrumb walks. */
      chainPath: { type: 'string' },
      /** The way up: the field holding the repository and the field holding the path, whose folders the trail names. */
      trail: {
        type: 'object',
        additionalProperties: false,
        properties: { repository: { type: 'string' }, path: { type: 'string' } },
      },
    },
    // A title the section states itself (`title:`) needs no path: a page whose header names no entity takes its heading and
    // its breadcrumb from the template, as the entity catalogue does (ALX-3088).
    required: [],
  },
  // Every field the graph states of the entity, with the opinions that hold it (madarch-64o5.134).
  details: {
    parameters: {
      path: { type: 'string' },
      omitEmpty: { type: 'boolean' },
      /** The words a value-set field's token reads as, by field name and by token: `status: { open: { en: Open } }`. */
      values: { type: 'object', additionalProperties: { type: 'object', additionalProperties: LOCALIZED_TEXT_SCHEMA } },
    },
    required: [],
  },
  'stats-strip': { parameters: { counters: labelledPaths({ kind: { type: 'string' } }) }, required: ['counters'] },
  facts: {
    parameters: {
      rows: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['label', 'path'],
          additionalProperties: false,
          properties: {
            label: LOCALIZED_TEXT_SCHEMA,
            path: { type: 'string' },
            format: { type: 'string', enum: [...FORMATS, 'warning'] },
            /** A value drawn beside the first: a commit beside its date, an end date beside a start. */
            then: {
              type: 'object',
              required: ['path'],
              additionalProperties: false,
              properties: { path: { type: 'string' }, format: { type: 'string', enum: FORMATS } },
            },
            /** Keep the row when its value is empty, drawn as a dash. */
            keep: { type: 'boolean' },
            values: { type: 'object', minProperties: 1, additionalProperties: LOCALIZED_TEXT_SCHEMA },
            /** The entity at this path supplies the link for the row's value. */
            entityPath: { type: 'string' },
          },
        },
      },
      /** Where the disputed field names arrive when the section reads them below the answer's root (see `details`). */
      contestedPath: { type: 'string' },
      provenancePath: { type: 'string' },
      omitEmpty: { type: 'boolean' },
    },
    required: ['rows'],
  },
  text: { parameters: { path: { type: 'string' }, emptyText: LOCALIZED_TEXT_SCHEMA }, required: ['path'], drawsEmptyWithoutQuery: true },
  /** A file's text, by (repository, blob id) through the plugin host (madarch-u3vw.16): its range and its page's chunks. */
  'file-text': {
    parameters: { repositoryPath: { type: 'string' }, pathPath: { type: 'string' }, languagePath: { type: 'string' }, chunk: { type: 'number' }, emptyText: LOCALIZED_TEXT_SCHEMA },
    required: ['repositoryPath', 'pathPath'],
    // A section with no answer of its own holds no address, and says the sentence it was given instead of asking for one.
    drawsEmptyWithoutQuery: true,
  },
  /** One graph fact as a card (madarch-64o5.133): the kind it counts, the field its rows group by and how it is drawn. */
  fact: {
    parameters: {
      kind: { type: 'string' },
      display: { type: 'string', enum: ['number', 'bar', 'treemap', 'timeline'] },
      /** The field the answer groups, buckets or ranks by, named as the graph names it and shown in the ground. */
      by: { type: 'string' },
    },
    required: ['kind', 'display'],
  },
  relations: {
    parameters: {
      path: { type: 'string' },
      sources: { type: 'array', minItems: 1, items: { type: 'object', required: ['path', 'direction'], additionalProperties: false, properties: { path: { type: 'string' }, direction: { type: 'string', enum: ['outgoing', 'incoming', 'self'] }, after: { type: 'string' } } } },
      columns: labelledPaths(),
      showDirection: { type: 'boolean' },
      sourcePath: { type: 'string' },
      unspecified: LOCALIZED_TEXT_SCHEMA,
      labelPath: { type: 'string' },
      qualifyByTrail: { type: 'boolean' },
      layout: { type: 'string', enum: ['table', 'chips', 'list'] },
      emptyText: LOCALIZED_TEXT_SCHEMA,
      omitEmpty: { type: 'boolean' },
      /** A section that asks one relation of its own names the edge and the direction it was read in. */
      edge: { type: 'string' },
      inverse: { type: 'boolean' },
      /** How many rows a relation shows on one page, when its query pages through `$<section>_first`. */
      pageSize: { type: 'integer' },
    },
    required: [],
  },
  table: {
    parameters: {
      path: { type: 'string' },
      rowSource: {
        type: 'object',
        required: ['path', 'key', 'fields'],
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          key: { type: 'string' },
          fields: { type: 'object', additionalProperties: { type: 'string' } },
        },
      },
      rowAnchorPath: { type: 'string' },
      rowAnchorPrefix: { type: 'string' },
      columns: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['label', 'path'],
          additionalProperties: false,
          properties: {
            label: LOCALIZED_TEXT_SCHEMA,
            path: { type: 'string' },
            detailField: { type: 'string' },
            detailFields: { type: 'array', minItems: 1, items: { type: 'string' } },
            format: { type: 'string', enum: [...FORMATS, 'badge', 'badges', 'chips', 'source', 'source-link', 'kind', 'readiness', 'evidence', 'problems'] },
            sourceRepository: {
              type: 'object',
              required: ['trailPath', 'kind'],
              additionalProperties: false,
              properties: { trailPath: { type: 'string' }, kind: { type: 'string' } },
            },
            entityPath: { type: 'string' },
            distinctLinks: { type: 'boolean' },
            trailKind: { type: 'string' },
            sourceRepositoryKind: { type: 'string' },
            /** The words a value-set cell reads as, by the token the field holds: `p1: { en: High }`. */
            values: { type: 'object', additionalProperties: LOCALIZED_TEXT_SCHEMA },
            qualifyByTrail: { type: 'boolean' },
            parts: labelledPaths({ values: { type: 'object', minProperties: 1, additionalProperties: LOCALIZED_TEXT_SCHEMA } }),
            badges: labelledPaths({ when: { type: 'string', enum: ['true', 'present'] } }),
            hideIfAllEmpty: { type: 'boolean' },
            sortField: { type: 'string' },
            /**
             * The column's cell is the amount of a nested list rather than one value: the field to add up in each row of
             * the list at `path`, and the list's declared whole count, which says when the page cut it (a cut list draws
             * a dash, never a smaller total).
             */
            total: {
              type: 'object',
              required: ['of', 'completePath'],
              additionalProperties: false,
              properties: { of: { type: 'string' }, completePath: { type: 'string' } },
            },
            /** The words a cell shows when its value is empty, so the column stays and says it stated nothing. */
            unspecified: LOCALIZED_TEXT_SCHEMA,
          },
        },
      },
      /** The table's header stays at the top of the region that scrolls the page, so a long list keeps its columns named. */
      stickyHeader: { type: 'boolean' },
      searchInHeader: { type: 'boolean' },
      autoColumns: { type: 'boolean' },
      filterFields: {
        type: 'array',
        items: {
          type: 'object',
          required: ['label', 'field'],
          additionalProperties: false,
          properties: {
            label: LOCALIZED_TEXT_SCHEMA,
            field: { type: 'string' },
            operator: { type: 'string', enum: OPERATORS },
          },
        },
      },
      pageSize: { type: 'integer' },
      emptyText: LOCALIZED_TEXT_SCHEMA,
      /** The field the search text narrows, and the facets whose counts the reader filters by (madarch-64o5.128). */
      searchField: { type: 'string' },
      facets: {
        type: 'array',
        items: {
          type: 'object',
          required: ['label', 'field', 'path'],
          additionalProperties: false,
          properties: {
            label: LOCALIZED_TEXT_SCHEMA,
            field: { type: 'string' },
            path: { type: 'string' },
          },
        },
      },
    },
    required: ['path', 'columns'],
  },
  bars: {
    parameters: {
      path: { type: 'string' },
      labelPath: { type: 'string' },
      valuePath: { type: 'string' },
      /** The rows are a histogram's buckets, each named by the days it covers. */
      buckets: { type: 'boolean' },
      display: { type: 'string', enum: ['bar', 'treemap', 'timeline'] },
    },
    required: ['path'],
  },
  treemap: {
    parameters: {
      path: { type: 'string' },
      pathPath: { type: 'string' },
      valuePath: { type: 'string' },
      languagePath: { type: 'string' },
      changedPath: { type: 'string' },
      rootPath: { type: 'string' },
      pageSize: { type: 'integer' },
      valuePaths: {
        type: 'array',
        items: {
          type: 'object',
          required: ['label', 'path'],
          additionalProperties: false,
          properties: { label: LOCALIZED_TEXT_SCHEMA, path: { type: 'string' } },
        },
      },
    },
    required: ['path', 'pathPath', 'valuePath'],
  },
  diagram: {
    parameters: {
      depth: { type: 'integer', enum: [1] },
      aggregateAbove: { type: 'integer' },
      renderer: { type: 'string', enum: ['archify'] },
      variant: { type: 'string', enum: ['erd'] },
      pageSize: { type: 'integer', minimum: 1, maximum: 200 },
      emptyText: LOCALIZED_TEXT_SCHEMA,
      linkListTitle: LOCALIZED_TEXT_SCHEMA,
      linkListLayout: { type: 'string', enum: ['table'] },
      linkEvidenceRepositoryKind: { type: 'string' },
      showDiagram: { type: 'boolean' },
      hideWhenIsolated: { type: 'boolean' },
      filterIsolated: { type: 'boolean' },
      // The paths of the section's own data that say the picture has links to draw: the section and its title stand only
      // while one of them holds something (ALX-3114).
      hideWhenEmpty: { type: 'array', items: { type: 'string' } },
    },
    required: [],
  },
  source: {
    parameters: {
      path: { type: 'string' }, urlPath: { type: 'string' },
      evidencePath: { type: 'string' }, assertionsPath: { type: 'string' },
      openExcerpt: { type: 'boolean' },
      repositoryPath: { type: 'string' }, repositoryKind: { type: 'string' },
    },
    required: [],
  },
  'source-page': {
    parameters: {
      repoVariable: { type: 'string' }, pathVariable: { type: 'string' }, lineVariable: { type: 'string' },
      endVariable: { type: 'string' }, evidenceVariable: { type: 'string' },
      // The page variable whose last segment names the page and its tab, for a template that draws no header (ALX-3119).
      titleVariable: { type: 'string' },
    },
    required: [],
  },
  'agent-journal': { parameters: {}, required: [] },
  tabs: {
    parameters: {
      label: LOCALIZED_TEXT_SCHEMA,
      keepVisited: { type: 'boolean' },
      sections: { type: 'array', items: { type: 'string' } },
      /** A tab that holds several sections: the overview a page opens with, and its picture. */
      groups: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['title', 'sections'],
          additionalProperties: false,
          properties: {
            title: LOCALIZED_TEXT_SCHEMA,
            sections: { type: 'array', minItems: 1, items: { type: 'string' } },
          },
        },
      },
    },
    required: [],
  },
  search: { parameters: { kinds: { type: 'array', items: { type: 'string' } }, results: { type: 'boolean' } }, required: [] },
  /** What the graph holds of each kind, the fullest first, each row opening the kind's catalogue page. */
  kinds: { parameters: {}, required: [] },
  catalogue: { parameters: {}, required: [] },
  dependencies: { parameters: { focus: { type: 'boolean' } }, required: [] },
  prepare: { parameters: {}, required: [] },
  runs: { parameters: {}, required: [] },
  'first-run': { parameters: {}, required: [] },
  'product-overview': { parameters: {}, required: [] },
  repositories: { parameters: {}, required: [] },
  'fill-kind': { parameters: { kindPath: { type: 'string' } }, required: ['kindPath'] },
  authored: { parameters: { mode: { type: 'string', enum: ['create', 'edit'] } }, required: ['mode'] },
  run: { parameters: { runVariable: { type: 'string' } }, required: ['runVariable'] },
  logs: { parameters: {}, required: [] },
  'problem-actions': { parameters: { path: { type: 'string' } }, required: ['path'] },
  'settings-form': { parameters: { group: { type: 'string' } }, required: ['group'] },
  sources: { parameters: {}, required: [] },
};

/**
 * The parameters of one section, as a schema: the object the `params` node of a section is judged by. One component has
 * one schema object for the life of the process, so the validator compiles it once rather than once per document.
 */
const PARAMETER_SCHEMAS = new Map<ComponentName, Record<string, unknown>>();

export function parametersSchema(component: ComponentName): Record<string, unknown> {
  const built = PARAMETER_SCHEMAS.get(component);
  if (built !== undefined) return built;
  const held = COMPONENT_SCHEMAS[component];
  const schema: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    required: [...held.required],
    properties: held.parameters,
    // A relation reads one connection by `path`, or several by `sources`; a table with no column to draw says nothing
    // about the rows it read, so the sources form names its columns (ALX-3037).
    ...(component === 'relations' ? {
      oneOf: [
        { required: ['path'] },
        { required: ['sources', 'columns'] },
        { required: ['sources', 'layout'], properties: { layout: { enum: ['list', 'chips'] } } },
      ],
    } : {}),
    ...(component === 'source' ? {
      oneOf: [
        { required: ['path'] },
        { required: ['evidencePath', 'repositoryPath', 'repositoryKind'] },
        { required: ['assertionsPath', 'repositoryPath', 'repositoryKind'] },
      ],
    } : {}),
  };
  PARAMETER_SCHEMAS.set(component, schema);
  return schema;
}

/** A template's declared variable (section 6): its GraphQL input type and whether an address must bind it. */
export const VARIABLE_SCHEMA = {
  type: 'object',
  required: ['type'],
  additionalProperties: false,
  properties: {
    type: { type: 'string', pattern: '^\\[?[A-Za-z][A-Za-z0-9_]*!?\\]?!?$' },
    required: { type: 'boolean' },
    default: {},
  },
};

/**
 * One section of a template (section 6). `params` is judged by the component's own schema, not here. A section that
 * states no `component` changes an inherited section of its `id` (madarch-47vw.20): it states how that section is drawn
 * and never what it asks.
 */
export const SECTION_SCHEMA = {
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' },
    component: { type: 'string', enum: COMPONENT_NAMES },
    on: { type: 'string', enum: ['subject', 'root'] },
    after: { type: 'string' },
    replace: { type: 'boolean' },
    title: LOCALIZED_TEXT_SCHEMA,
    roles: {
      type: 'object',
      additionalProperties: false,
      properties: {
        show: { type: 'array', items: { type: 'string' } },
        open: { type: 'array', items: { type: 'string' } },
      },
    },
    // The section stands behind a press on the first screen for every reader (madarch-47vw.20).
    collapsed: { type: 'boolean' },
    query: { type: 'string' },
    params: { type: 'object' },
  },
} as const;

/**
 * A template file (section 6): its name, the base it extends, the kinds and entities that open it, the variables it
 * declares and its sections. `records`, `entities` and `catalogue` are how a product says which pages this template
 * draws: the bootstrap's `recordTemplates` and `ownTemplates` are read from them (a catalogue entry's page is its kind's
 * `catalogue` template, when the product names one, and the catalogue template otherwise).
 */
export const TEMPLATE_SCHEMA = {
  type: 'object',
  required: ['template'],
  additionalProperties: false,
  properties: {
    template: { type: 'string', pattern: '^[^\\s]+$' },
    extends: { type: 'string', pattern: '^[^\\s]+$' },
    records: { type: 'array', items: { type: 'string', pattern: '^[^\\s]+$' } },
    entities: { type: 'array', items: { type: 'string', pattern: '^[^\\s]+$' } },
    /** The kinds whose catalogue page is this template (a product's own page of the catalogue entry of that kind). */
    catalogue: { type: 'array', items: { type: 'string', pattern: '^[^\\s]+$' } },
    excludeSections: { type: 'array', items: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*$' } },
    /** Where the page's own way into the entity's journal stands: at the top (the default), below its sections, or nowhere. */
    'journal-link': { type: 'string', enum: ['top', 'bottom', 'none'] },
    variables: { type: 'object', additionalProperties: VARIABLE_SCHEMA },
    sections: { type: 'array', minItems: 0, items: SECTION_SCHEMA },
  },
} as const;
