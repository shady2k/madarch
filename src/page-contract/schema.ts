/**
 * The page contract as data (decision 0036, section 9): the JSON Schema of a template file (section 6) and of every
 * component's parameters (section 7). One module holds both sides of the mechanism: the server validates a product's
 * templates against it before it serves, and the app reads the same declarations to compose a page and draw a section.
 *
 * A schema here is plain JSON Schema (draft 2020-12), limited to the keywords `validateAgainst` reads: `type`,
 * `required`, `properties`, `additionalProperties`, `items`, `enum`, `pattern`, `minItems`, `minProperties`,
 * `oneOf`. Kept to that set so a template's finding can name the line a YAML node stands on, the validator walks the
 * YAML document itself rather than the value it parses to.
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
  'header', 'details', 'facts', 'fact', 'text', 'file-text', 'relations', 'table', 'bars', 'treemap', 'diagram', 'entity-relations', 'source', 'source-page', 'tabs', 'search', 'kinds',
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
      /** The home page takes the product's own name from the frame, not the home entity's page title. */
      productTitle: { type: 'boolean' },
      /** The containers the graph answered, each a link: the list of `{id, kind, label}` the breadcrumb walks. */
      chainPath: { type: 'string' },
      /** The way up: the field holding the repository and the field holding the path, whose folders the trail names. */
      trail: {
        type: 'object',
        additionalProperties: false,
        properties: { repository: { type: 'string' }, path: { type: 'string' } },
      },
    },
    required: ['titlePath'],
  },
  // Every field the graph states of the entity, with the opinions that hold it (madarch-64o5.134).
  details: { parameters: { path: { type: 'string' } }, required: [] },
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
            format: { type: 'string', enum: FORMATS },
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
      labelPath: { type: 'string' },
      emptyText: LOCALIZED_TEXT_SCHEMA,
      /** A section that asks one relation of its own names the edge and the direction it was read in. */
      edge: { type: 'string' },
      inverse: { type: 'boolean' },
      /** How many rows a relation shows on one page, when its query pages through `$<section>_first`. */
      pageSize: { type: 'integer' },
    },
    required: ['path'],
  },
  table: {
    parameters: {
      path: { type: 'string' },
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
            format: { type: 'string', enum: FORMATS },
            sortField: { type: 'string' },
          },
        },
      },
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
  diagram: { parameters: { depth: { type: 'integer', enum: [1] }, aggregateAbove: { type: 'integer' } }, required: [] },
  /**
   * The entities a page draws with their own rows and the directed links between them (madarch-47vw.18): one shape for a
   * database's tables and their foreign keys, a service's neighbours, or any other set of entities the graph relates.
   * Every path is relative to the value its parameter names, so the block reads whatever question the template asks and
   * knows nothing of SQL: a row names an entity (`id`, `kind`, `label`), a node row may hold its own rows, and an edge
   * row names the entity — or the row — at each of its ends.
   */
  'entity-relations': {
    parameters: {
      /** Read all pages of a flat relation projection before laying it out. */
      projection: { type: 'boolean' },
      pageSize: { type: 'integer', minimum: 1, maximum: 200 },
      /** The node rows; absent, the section's own data is the list. */
      nodesPath: { type: 'string' },
      /** Inside one node row: the entity the block draws as a box, when the row wraps it (`edges.0.node`). */
      nodePath: { type: 'string' },
      /** Inside one node row: its child rows — a table's columns — drawn inside the box. */
      fieldsPath: { type: 'string' },
      /** Inside one child row: the entity the row names, when the row wraps it. */
      fieldPath: { type: 'string' },
      /** Inside one child row: the words its marks are (`PK`, `NOT NULL`): one text, or a list of them. */
      fieldMarksPath: { type: 'string' },
      fieldMarks: {
        type: 'array', items: {
          type: 'object', required: ['path', 'value', 'label'], additionalProperties: false,
          properties: { path: { type: 'string' }, value: { type: 'boolean' }, label: LOCALIZED_TEXT_SCHEMA },
        },
      },
      /** The mark for a field from which a projected link leaves. */
      outgoingMark: LOCALIZED_TEXT_SCHEMA,
      edgeGroupPath: { type: 'string' },
      edgePositionPath: { type: 'string' },
      linkListTitle: LOCALIZED_TEXT_SCHEMA,
      linkEvidenceRepositoryKind: { type: 'string' },
      /** The edge rows at the section's level; each names both ends. */
      edgesPath: { type: 'string' },
      /** Inside one node row: the edge rows whose source is that node, so a row names only the other end. */
      nodeEdgesPath: { type: 'string' },
      /** Inside one child row: the edge rows whose source is that row, so a row names only the other end. */
      fieldEdgesPath: { type: 'string' },
      /** Inside an edge row: the end the link starts at — an entity id or a child row's id (default `from`). */
      edgeFromPath: { type: 'string' },
      /** Inside an edge row: the end the link reaches — an entity id or a child row's id (default `to`). */
      edgeToPath: { type: 'string' },
      /** Inside an edge row: the link's own words (default `label`). */
      edgeLabelPath: { type: 'string' },
      /**
       * Inside an edge row: the edge's own identity (default `edgeId`), so two links between the same two rows are two
       * arrows and the same link answered twice is one. A row that names none is told apart by what it shows.
       */
      edgeIdPath: { type: 'string' },
      /**
       * Beside each list: the connection's page info (default `pageInfo`), whose `hasNextPage` the block counts — a list
       * the question cut short is said under the picture, never shown as the whole one.
       */
      morePath: { type: 'string' },
      /** The words over a picture the data leaves without a single entity. */
      emptyText: LOCALIZED_TEXT_SCHEMA,
    },
    required: [],
  },
  source: {
    parameters: {
      path: { type: 'string' }, urlPath: { type: 'string' },
      evidencePath: { type: 'string' }, assertionsPath: { type: 'string' },
      repositoryPath: { type: 'string' }, repositoryKind: { type: 'string' },
    },
    required: [],
  },
  'source-page': {
    parameters: {
      repoVariable: { type: 'string' }, pathVariable: { type: 'string' }, lineVariable: { type: 'string' },
      endVariable: { type: 'string' }, evidenceVariable: { type: 'string' },
    },
    required: [],
  },
  'agent-journal': { parameters: {}, required: [] },
  tabs: {
    parameters: {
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
  search: { parameters: { kinds: { type: 'array', items: { type: 'string' } } }, required: [] },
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

/** The parameters of one section, as a schema: the object the `params` node of a section is judged by. */
export function parametersSchema(component: ComponentName): Record<string, unknown> {
  const held = COMPONENT_SCHEMAS[component];
  return {
    type: 'object',
    additionalProperties: false,
    required: [...held.required],
    properties: held.parameters,
    ...(component === 'source' ? {
      oneOf: [
        { required: ['path'] },
        { required: ['evidencePath', 'repositoryPath', 'repositoryKind'] },
        { required: ['assertionsPath', 'repositoryPath', 'repositoryKind'] },
      ],
    } : {}),
  };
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
    variables: { type: 'object', additionalProperties: VARIABLE_SCHEMA },
    sections: { type: 'array', minItems: 0, items: SECTION_SCHEMA },
  },
} as const;
