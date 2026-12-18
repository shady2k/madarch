/** Protected system contracts, decision 0039 items 9, 24–26. */
import { JSON_DIALECT } from './value-types.js';
import { MANIFEST_CONTRACT } from './manifest-contract.js';
import { generatedTableName, type FieldContract, type GraphContract, type VertexContract, type EdgeContract } from './contract.js';

export const AGENT_USAGE = 'agent-usage';
export const CHANGE_HISTORY_VERSION = 1;
export const CHANGE_HISTORY_START = `change-history-v${CHANGE_HISTORY_VERSION}`;
/** Schema stamp recording whether tracked-read dependency keys and zero-read unit markers cover all stored units. */
export const FILL_DEP_INDEX_STAMP = 'fill-dep-index-state';
export const FILL_DEP_INDEX_READY = 'indexed';
export const FILL_DEP_INDEX_LEGACY = 'legacy';
export const AGENT_USAGE_RUN = 'system.agent-usage-run';
export const AGENT_USAGE_UNIT = 'system.agent-usage-unit';
const usageText = (name: string, options: Pick<FieldContract, 'nullable' | 'lookup'> = {}): FieldContract =>
  ({ name, type: 'text', mentions: false, ...options });

export const AGENT_USAGE_FIELDS: readonly FieldContract[] = [
  usageText('label', { nullable: true }),
  usageText('run_name', { lookup: true }), usageText('unit_name', { lookup: true }), usageText('kind', { lookup: true }),
  usageText('plugin'), usageText('plugin_version'), usageText('field'),
  ...['model_requested', 'model_confirmed', 'model_reported', 'model_effective', 'stopped', 'stopped_scope']
    .map(name => usageText(name, { nullable: true })),
  ...['generation', 'attempt', 'turn'].map(name => ({ name, type: 'integer' as const, nullable: true })),
  ...['input_tokens', 'output_tokens', 'cache_write_tokens', 'cache_read_tokens', 'total_tokens']
    .map(name => ({ name, type: 'bigint' as const })),
  { name: 'acp_session', type: 'json', nullable: true, schema: {
    $schema: JSON_DIALECT, type: 'object', required: ['id', 'tokens', 'costs'], additionalProperties: false,
    properties: {
      id: { type: 'string', minLength: 1 },
      tokens: { type: 'object', additionalProperties: false, properties: Object.fromEntries(
        ['inputTokens', 'outputTokens', 'cachedWriteTokens', 'cachedReadTokens', 'totalTokens']
          .map(name => [name, { type: 'integer', minimum: 0 }])
      ) },
      costs: { type: 'array', items: { type: 'object', required: ['amount', 'currency'], additionalProperties: false,
        properties: { amount: { type: 'number', minimum: 0 }, currency: { type: 'string', minLength: 1 } },
      } },
    },
  } },
  { name: 'cost', type: 'json', schema: { $schema: JSON_DIALECT, type: 'array', items: {
    type: 'object', required: ['amount', 'currency'], additionalProperties: false,
    properties: { amount: { type: 'string' }, currency: { type: 'string', minLength: 1 } },
  } } },
  { name: 'turns', type: 'integer' }, { name: 'reported', type: 'boolean' },
  { name: 'estimate', type: 'boolean', nullable: true }, { name: 'is_final', type: 'boolean' },
  { name: 'updated_at', type: 'timestamp' },
];

export const SYSTEM_PROBLEM='system.problem';
export const SYSTEM_PROBLEM_ABOUT='system.problem-about';

export const SYSTEM_VERTEX_DEFINITIONS: readonly {name:string; fields:VertexContract['fields']; key?:VertexContract['key']; evidence?:VertexContract['evidence']}[] = [
  {name:'system.merge',fields:[{name:'state',type:'text'},{name:'reason',type:'text'}]},
  {name:'system.merge-question',fields:[{name:'state',type:'text'},{name:'reason',type:'text'}]},
  {name:'system.merge-allocation',fields:[{name:'direction',type:'text',nullable:true}]},
  {name:'system.dispute-question',fields:[{name:'property',type:'text'},{name:'language',type:'text',nullable:true},{name:'segment_from',type:'timestamp'},{name:'segment_to',type:'timestamp',nullable:true},{name:'state',type:'text'}]},
  {name:'system.dispute-resolution',fields:[{name:'rationale',type:'text'},{name:'segment_from',type:'timestamp'},{name:'segment_to',type:'timestamp',nullable:true}]},
  {name:'system.dispute-pin',fields:[{name:'canonical_value',type:'text'},{name:'digest',type:'text'},{name:'segment_from',type:'timestamp'},{name:'segment_to',type:'timestamp',nullable:true}]},
  {name:'system.assertion',fields:[],evidence:{immutable:true}},
  {name:'system.kind-applicability',fields:[{name:'state',type:'text'},{name:'reason',type:'text',mentions:false}]},
  {name:'system.product',fields:[]},
  {name:SYSTEM_PROBLEM,fields:[{name:'rule',type:'text'},{name:'fingerprint',type:'text'},{name:'reason',type:'text',mentions:false},{name:'locator',type:'text',mentions:false}]},
  {name:'system.content-snapshot',evidence:{immutable:true,digestField:'digest',digestAlgorithm:'sha256',contentField:'content'},key:['digest'],fields:[{name:'digest',type:'text'},{name:'content',type:'text'}]},
  {name:'system.run',fields:[{name:'max_units',type:'bigint',nullable:true},{name:'retries_per_generation',type:'bigint',nullable:true},{name:'planned_units',type:'integer',nullable:true},{name:'left_out_units',type:'integer',nullable:true},{name:'pause_after_tokens',type:'bigint',nullable:true},{name:'pause_reason',type:'text',nullable:true},{name:'pause_resume_revision',type:'bigint',nullable:true},{name:'target_plugins_only',type:'boolean'},{name:'targets_present',type:'boolean'},{name:'end_state',type:'text'},{name:'end_message',type:'text',mentions:false},{name:'end_recorded',type:'boolean'},{name:'control_action',type:'text'},{name:'control_at',type:'bigint'},{name:'repository',type:'text'},{name:'default_branch',type:'text'},{name:'commit',type:'text'},{name:'registry_hash',type:'text'},{name:'target_vertex',type:'text'},{name:'configuration_digest',type:'text'},{name:'configuration_recorded_at',type:'bigint'},{name:'run_name',type:'text',lookup:true},{name:'product_name',type:'text'},{name:'planning_epoch',type:'integer'},{name:'planning_closed',type:'boolean'},{name:'has_selection',type:'boolean'},{name:'admission_snapshot',type:'text',nullable:true,mentions:false},{name:'created_at',type:'bigint'},{name:'updated_at',type:'bigint'},{name:'state',type:'text'}]},
  {name:'system.unit',fields:[{name:'plan_stage_name',type:'text'},{name:'plan_stage_unit_name',type:'text'},{name:'plan_scope',type:'text',mentions:false},{name:'plan_addressed_check',type:'text',mentions:false},{name:'plan_stage_position',type:'integer'},{name:'plan_position',type:'integer'},{name:'planned_at',type:'bigint'},{name:'unit_name',type:'text',lookup:true},{name:'product_name',type:'text'},{name:'stage_name',type:'text'},{name:'generation',type:'integer'},{name:'inputs_digest',type:'text'},{name:'fence',type:'integer'},{name:'attempt',type:'integer'},{name:'retries_left',type:'integer'},{name:'retry_at',type:'bigint',nullable:true},{name:'replacement_generation',type:'integer',nullable:true},{name:'skipped_because',type:'text',nullable:true,mentions:false},{name:'published_at',type:'bigint',nullable:true},{name:'stale_at',type:'bigint',nullable:true},{name:'updated_at',type:'bigint'},{name:'produced_kind',type:'text'},{name:'producer',type:'text'},{name:'outcome',type:'text'},{name:'produced',type:'integer'},{name:'reason',type:'text',mentions:false},{name:'producer_version',type:'text'},{name:'end_state',type:'text'},{name:'problems',type:'integer'},{name:'confirmed_roots',type:'text',mentions:false},{name:'confirmed_deferred',type:'text',mentions:false},{name:'scope',type:'text'},{name:'state',type:'text'},{name:'committed_operations',type:'integer'},{name:'last_progress',type:'text',mentions:false},{name:'untracked_reads',type:'text',lookup:true,nullable:true}]},
  {name:'system.chain',fields:[{name:'product_name',type:'text',lookup:true},{name:'state',type:'text'},{name:'updated_at',type:'bigint'}]},
  {name:'system.run-selection',fields:[{name:'role',type:'text'},{name:'position',type:'integer'},{name:'name',type:'text'},{name:'group_name',type:'text',nullable:true},{name:'plugin_name',type:'text',nullable:true},{name:'stage_unit_name',type:'text',nullable:true}]},
  {name:'system.fill-transition',fields:[{name:'step',type:'text'},{name:'from_state',type:'text'},{name:'to_state',type:'text'},{name:'event',type:'text'},{name:'cause',type:'text'},{name:'reason',type:'text',mentions:false},{name:'generation',type:'integer'},{name:'fence',type:'integer',nullable:true},{name:'at',type:'bigint'}]},
  {name:'system.run-target',fields:[{name:'role',type:'text'},{name:'name',type:'text'},{name:'position',type:'integer'}]},
  {name:'system.unit-cache-version',fields:[{name:'name',type:'text'},{name:'version',type:'text'}]},
  {name:'system.progress',fields:[{name:'seq',type:'integer'},{name:'at',type:'bigint'},{name:'stage',type:'text'},{name:'unit_name',type:'text'},{name:'generation',type:'integer'},{name:'kind',type:'text'},{name:'summary',type:'text',mentions:false}]},
  {name:'system.run-stage',fields:[{name:'stage_name',type:'text'},{name:'planned_at',type:'bigint'},{name:'units',type:'integer'},{name:'publications',type:'integer'}]},
  {name:'system.tracked-read',fields:[{name:'query_digest',type:'text'},{name:'query',type:'text',mentions:false},{name:'membership',type:'text'},{name:'members',type:'integer'},{name:'seq',type:'integer'},{name:'at',type:'bigint'},{name:'dependency_key',type:'text',lookup:true,nullable:true}]},
  {name:'system.unread',fields:[{name:'repository',type:'text'},{name:'path',type:'text',mentions:false},{name:'reason',type:'text',mentions:false}]},
  {name:'system.authored-import',fields:[{name:'source_path',type:'text'},{name:'content_digest',type:'text'}]},
  {name:'system.operation',fields:[{name:'words',type:'text',mentions:false},{name:'key',type:'text'},{name:'canonical_request',type:'text',mentions:false},{name:'digest',type:'text'},{name:'result',type:'text',mentions:false},{name:'delegation',type:'text',mentions:false}]},
  // One claimed attempt of one unit generation, and the normalized records it accepted (madarch-47vw.1). The key is the
  // claim's own identity, so a retry is another attempt and a generation's history is the series of its attempts.
  {name:'system.agent-journal-attempt',fields:[{name:'unit_name',type:'text',lookup:true},{name:'run_name',type:'text',lookup:true},{name:'unit_generation',type:'integer'},{name:'job',type:'text'},{name:'job_attempt',type:'integer'},{name:'dropped',type:'integer',nullable:true}]},
  // One record of an attempt, ordered by the position the collector accepted it at and never by a clock. The words a
  // record holds are the host's own: a static plan category, a host-confirmed tool name and a state.
  {name:'system.agent-journal-entry',fields:[{name:'position',type:'integer'},{name:'kind',type:'text'},{name:'state',type:'text',nullable:true},{name:'tool',type:'text',nullable:true},{name:'label',type:'text',nullable:true,mentions:false}]},
];
const vertices: readonly VertexContract[] = SYSTEM_VERTEX_DEFINITIONS.map(({name,fields,key,evidence}) => ({name,fields,...(evidence?{evidence}:{}),table:generatedTableName(name,'vertex'),key:key ?? [],...(name === 'system.kind-applicability' ? { keyEdges: [{ role:'system.product',edge:'system.applicability-product',direction:'from' as const,onDelete:'cascade' as const },{ role:'kind',edge:'system.applicability-kind',direction:'from' as const,onDelete:'cascade' as const }] } : {}),capability:'system'}));


/** Protected edges whose open endpoints follow the complete installed vertex registry. */
export function SYSTEM_EDGE_DEFINITIONS(targets: readonly string[]): readonly EdgeContract[] {
  const edge = (name:string,from:readonly string[],to:readonly string[],many=false,optional=false):EdgeContract => ({
    name,from,to,cardinality:{from:'many',to:many?'many':optional?'optional':'one'},
    labels:{en:{out:name,in:name},ru:{out:name,in:name}},repeats:many,...(many?{discriminator:'locator'}:{}),fields:[],capability:'system',
  });
  return [
    ...['subject','source','author','unit','operation','evidence','mentions'].map(relation => edge(`system.assertion-${relation}`,['system.assertion'],targets,relation==='evidence'||relation==='mentions',relation==='unit')),
    edge('system.applicability-product',['system.kind-applicability'],['system.product']),
    edge('system.applicability-kind',['system.kind-applicability'],['manifest.kind']),
    edge('system.merge-member',['system.merge'],targets,true),
    edge('system.merge-survivor',['system.merge'],targets),
    edge('system.merge-question-member',['system.merge-question'],targets,true),
    edge('system.merge-question-merge',['system.merge-question'],['system.merge'],false,true),
    edge('system.merge-allocation-merge',['system.merge-allocation'],['system.merge']),
    edge('system.merge-allocation-assertion',['system.merge-allocation'],['system.assertion']),
    edge('system.merge-allocation-member',['system.merge-allocation'],targets),

    edge('system.dispute-candidate',['system.dispute-question'],['system.assertion'],true),
    edge('system.dispute-resolution-question',['system.dispute-resolution'],['system.dispute-question']),
    edge('system.resolution-assertion',['system.dispute-resolution'],['system.assertion']),
    edge('system.dispute-chosen',['system.dispute-resolution'],['system.assertion']),
    edge('system.dispute-supersedes',['system.dispute-resolution'],['system.dispute-resolution'],true),
    edge(SYSTEM_PROBLEM_ABOUT,[SYSTEM_PROBLEM],targets,true),
    edge('system.dispute-anchor',['system.dispute-question'],['system.assertion']),
    edge('system.dispute-question-resolution',['system.dispute-question'],['system.dispute-resolution'],true),
    edge('system.resolution-judged',['system.dispute-resolution'],['system.assertion'],true),
    edge('system.snapshot-about',['system.content-snapshot'],targets,true),
    edge('system.operation-unit',['system.operation'],['system.unit']),
    edge('system.operation-author',['system.operation'],['person','plugin','source','agent','agent-session']),
    {...edge('system.unit-parent',['system.unit'],['system.unit'],true),fields:[{name:'sealed_at',type:'bigint'}]},
    edge(AGENT_USAGE_RUN,[AGENT_USAGE],['system.run'],false,true),
    edge(AGENT_USAGE_UNIT,[AGENT_USAGE],['system.unit'],false,true),
    edge('system.unit-run',['system.unit'],['system.run']),
    edge('system.run-inherited-unit',['system.run'],['system.unit'],true),
    edge('system.authored-import-target',['system.authored-import'],targets),
    edge('system.authored-import-source',['system.authored-import'],['source','person','plugin','agent','agent-session']),
    edge('system.authored-import-product',['system.authored-import'],['system.product']),
    edge('system.tracked-read-unit',['system.tracked-read'],['system.unit']),
    edge('system.unread-run',['system.unread'],['system.run']),
    edge('system.run-target-run',['system.run-target'],['system.run']),
    edge('system.unit-cache-version-unit',['system.unit-cache-version'],['system.unit']),
    edge('system.progress-run',['system.progress'],['system.run']),
    edge('system.progress-unit',['system.progress'],['system.unit'],false,true),
    edge('system.run-stage-run',['system.run-stage'],['system.run']),
    edge('system.chain-run',['system.chain'],['system.run'],true,false),
    edge('system.chain-active-run',['system.chain'],['system.run'],false,true),
    edge('system.unit-replacement',['system.unit'],['system.unit'],false,true),
    edge('system.run-selection-run',['system.run-selection'],['system.run'],false,false),
    edge('system.fill-transition-subject',['system.fill-transition'],['system.chain','system.run','system.unit']),
    edge('system.agent-journal-attempt-unit',['system.agent-journal-attempt'],['system.unit']),
    edge('system.agent-journal-operation-attempt',['system.operation'],['system.agent-journal-attempt'],false,true),
    edge('system.agent-journal-entry-attempt',['system.agent-journal-entry'],['system.agent-journal-attempt'],true),
    edge('system.agent-journal-question-attempt',[SYSTEM_QUESTION],['system.agent-journal-attempt'],false,true),
    edge('system.agent-journal-entry-assertion',['system.agent-journal-entry'],['system.assertion'],false,true),
  ];
}

const OPERATIONAL_KINDS = ['question', 'run', 'unit', 'event', 'agent-usage', 'operation', 'problem', 'role', 'setting', 'kind'] as const;
export const [SYSTEM_QUESTION] = OPERATIONAL_KINDS;
const IDENTITY_KINDS = ['source', 'person', 'plugin', 'agent', 'agent-session'] as const;
const IDENTITY_LABEL = { name: 'label', type: 'text', nullable: true } as const;
const IDENTITY_VERSION = { name: 'version', type: 'text', nullable: true } as const;
// The first person installation format used the machine account as its label.
export const PERSON_DISPLAY_LABEL_VERSION = '2';
export const OWNER_DISPLAY_LABEL_VERSION = '3';
export const OWNER_RUSSIAN_GENITIVE = { name: 'russian-genitive', type: 'text', nullable: true } as const;

export function identityDisplayFields(kind: string): { readonly label: FieldContract; readonly version?: FieldContract } | undefined {
  if (!IDENTITY_KINDS.some((identity) => identity === kind)) return undefined;
  if (kind === 'agent-session') return undefined; // Its label names the execution session.
  return { label: IDENTITY_LABEL, ...(kind === 'person' ? { version: IDENTITY_VERSION } : {}) };
}

function identityKind(name: string): VertexContract {
  return { name, table: generatedTableName(name, 'vertex'), capability: 'system', key: [], fields: [
    { name: 'installation', type: 'text' }, IDENTITY_LABEL, IDENTITY_VERSION, { name: 'scope', type: 'text', nullable: true },
    ...(name === 'person' ? [OWNER_RUSSIAN_GENITIVE] : []),
  ] };
}
export const SYSTEM_CONTRACT: GraphContract = {
  vertex: [...OPERATIONAL_KINDS.map((name): VertexContract => ({ name, table: generatedTableName(name, 'vertex'),
    capability: 'system', key: [], fields: name === AGENT_USAGE ? AGENT_USAGE_FIELDS : [{ name: 'label', type: 'text', nullable: true }] })), ...IDENTITY_KINDS.map(identityKind)],
  edge: [
    { name: 'source-principal', table: generatedTableName('source-principal', 'edge'), from: ['source', 'plugin', 'agent'], to: ['person'], cardinality: { from: 'many', to: 'optional' }, labels: { en: { out: 'principal', in: 'source' }, ru: { out: 'автор', in: 'источник' } }, repeats: false, fields: [], capability: 'system' },
    { name: 'session-agent', table: generatedTableName('session-agent', 'edge'), from: ['agent-session'], to: ['agent'], cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'agent', in: 'session' }, ru: { out: 'агент', in: 'сеанс' } }, repeats: false, fields: [], capability: 'system' },
  ], dictionary: [],
};

/**
 * The capability a kind the engine writes about its own work carries: a lock, a run, a unit, an attempt's spend, a
 * journal record. A product's manifest cannot declare it (protected identity, `inheritProtectedContract`), so the
 * capability names the engine's bookkeeping wherever a kind is read.
 */
export const SYSTEM_CAPABILITY = 'system';

/** Every kind of the protected contract that carries the engine's own capability, by name. */
const BOOKKEEPING_KINDS: readonly string[] = [...SYSTEM_CONTRACT.vertex, ...SYSTEM_CONTRACT.edge, ...vertices, ...SYSTEM_EDGE_DEFINITIONS([])]
  .filter(kind => kind.capability === SYSTEM_CAPABILITY).map(kind => kind.name);

/**
 * The kinds an assertion about the engine's own work names, rather than about the product: the protected contract's
 * bookkeeping and any kind this contract takes on a system base, which carries that base's capability.
 *
 * A graph read's revision counts the product's statements alone (`graphReadRevision`): a run's progress or an attempt's
 * journal is not content a page shows, so writing one must not invalidate a reader's next page. A statement of a
 * product kind is content, and it still moves the revision.
 */
export function bookkeepingKindNames(contract?: GraphContract): readonly string[] {
  const declared = [...contract?.vertex ?? [], ...contract?.edge ?? []]
    .filter(kind => kind.capability === SYSTEM_CAPABILITY).map(kind => kind.name);
  return [...new Set([...BOOKKEEPING_KINDS, ...declared])].sort();
}

/** Reserved names cannot be replaced by a product's declaration. */
export function withSystemContract(contract: GraphContract): GraphContract {
  return inheritProtectedContract(contract, SYSTEM_CONTRACT);
}
export function inheritProtectedContract(contract: GraphContract, baseContract: GraphContract): GraphContract {
  function inherit<T extends VertexContract | EdgeContract>(supplied: T | undefined, base: T): T {
    if (supplied === undefined) return base;
    const { fields: _fields, ...identity } = base;
    if ('labels' in identity) delete identity.labels;
    const extension = supplied as unknown as Record<string, unknown>;
    for (const [property, value] of Object.entries(identity)) {
      if ((property in extension || ['table', 'capability', 'key', 'from', 'to', 'cardinality', 'repeats'].includes(property)) && JSON.stringify(extension[property]) !== JSON.stringify(value)) {
        throw new Error(`${import.meta.path}:1: product cannot replace protected system ${'key' in base ? 'vertex' : 'edge'} identity or constraints ${base.name}.${property}`);
      }
    }
    for (const property of Object.keys(extension)) {
      if (!(property in base) && property !== 'fields' && property !== 'labels') {
        throw new Error(`${import.meta.path}:1: product cannot add protected system identity or constraints ${base.name}.${property}`);
      }
    }
    for (const field of supplied.fields) {
      const held = base.fields.find(one => one.name === field.name);
      if (held !== undefined && (['type', 'nullable', 'valueType', 'schema'] as const).some(property => JSON.stringify(held[property]) !== JSON.stringify(field[property]))) {
        throw new Error(`${import.meta.path}:1: product cannot replace protected field ${base.name}.${field.name}`);
      }
      if (held === undefined && field.nullable !== true) {
        throw new Error(`${import.meta.path}:1: inherited system extension ${base.name}.${field.name} must be nullable`);
      }
    }
    return { ...base, fields: [...base.fields, ...supplied.fields.filter(field => !base.fields.some(held => held.name === field.name))] };
  }
  return { ...contract,
    vertex: [...contract.vertex.filter(kind => !baseContract.vertex.some(base => base.name === kind.name)),
      ...baseContract.vertex.map(base => inherit(contract.vertex.find(kind => kind.name === base.name), base))],
    edge: [...contract.edge.filter(kind => !baseContract.edge.some(base => base.name === kind.name)),
      ...baseContract.edge.map(base => inherit(contract.edge.find(kind => kind.name === base.name), base))],
  };
}

/** A product may extend, but never remove or replace these base contracts. */
export function withAssertionContract(contract: GraphContract): GraphContract {
  const inherited = withSystemContract(contract);
  const targets = [...new Set([...inherited.vertex.map(kind => kind.name), ...vertices.map(kind => kind.name)])].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const protectedContract: GraphContract = { vertex: vertices, edge: SYSTEM_EDGE_DEFINITIONS(targets), dictionary: [] };
  return inheritProtectedContract(inherited, protectedContract);
}

/** Foundation identity and declared base fields are not product disagreements. */
export function isDisputableProperty(sort:'vertex'|'edge',kind:string,property:string):boolean {
  const base=sort==='vertex'?[...SYSTEM_CONTRACT.vertex,...vertices,...MANIFEST_CONTRACT.vertex].find(one=>one.name===kind):[...SYSTEM_CONTRACT.edge,...SYSTEM_EDGE_DEFINITIONS([]),...MANIFEST_CONTRACT.edge].find(one=>one.name===kind);
  if(base===undefined || kind==='system.kind-applicability' && property==='state')return true;
  return property!=='$exists'&&!base.fields.some(field=>field.name===property);
}

/** A text literal for a presence probe's kind name, escaped here once rather than at every call site. */
const sqlText=(value:string):string=>"'" + value.replaceAll("'","''") + "'";

/**
 * Whether the store holds any vertex of one kind, as a SQL predicate: one index probe from the kind's own row.
 *
 * Seek to the first node at or above the requested kind. The ordered probe stays bounded when most
 * nodes belong to one kind and the planner estimates that a sequential scan will find a match early.
 */
export const vertexKindPresentSql=(kind:string):string=>
  `EXISTS(SELECT 1 FROM entity present_kind
    CROSS JOIN LATERAL (
      SELECT entity_id FROM node WHERE entity_id>=present_kind.id ORDER BY entity_id LIMIT 1
    ) first_node
    WHERE present_kind.name=${sqlText(kind)} AND first_node.entity_id=present_kind.id)`;

/** The same question for an edge kind, through the index whose first column is each edge's kind. */
export const edgeKindPresentSql=(kind:string):string=>
  `EXISTS(SELECT 1 FROM entity present_kind
    CROSS JOIN LATERAL (
      SELECT entity_id FROM edge WHERE entity_id>=present_kind.id ORDER BY entity_id LIMIT 1
    ) first_edge
    WHERE present_kind.name=${sqlText(kind)} AND first_edge.entity_id=present_kind.id)`;
