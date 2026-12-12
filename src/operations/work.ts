import { z } from 'zod';
import type { WorkCommand } from '../graph/work-commands.js';
import { parseBeadsExport } from '../product/beads-export.js';
import { operation, type OperationContext } from './contract.js';
import { productAnswer, productErrors } from './product-errors.js';

const published = ['published'] as const;
const word = z.string().min(1);
const options = {
  kind: { name: 'kind', type: 'string', help: 'Work kind' },
  parent: { name: 'parent', type: 'string', help: 'Parent work ID' },
  priority: { name: 'priority', type: 'string', help: 'Declared priority' },
  status: { name: 'status', type: 'string', help: 'Declared status' },
} as const;
const id = { name: 'id', type: 'string', required: true, help: 'Full UID or short ID' } as const;
const summary = z.strictObject({
  id: word, uid: word, kind: word, title: z.string(), parent: word.nullable(), ready: z.boolean(),
  status: z.string().nullable(), effectivePriority: z.string().nullable(), queuePosition: z.number().nullable(),
});
const fields = z.record(z.string(), z.json());
const externalReferences = z.array(z.strictObject({ system: word, externalId: word })).optional();
const comment = z.strictObject({
  uid: word, text: z.string(), at: word, author: word.nullable(), externalAuthor: z.string().optional(), externalReferences,
});
const listRow = summary.extend({
  labels: z.json().optional(), body: z.string().optional(), externalReferences, values: fields.optional(),
  blockedBy: z.array(word).optional(), createdAt: word.optional(), updatedAt: word.optional(),
  holder: word.nullable().optional(), reservationId: word.nullable().optional(), comments: z.array(comment).optional(),
});
const personRequest = z.strictObject({
  text: z.string(), digest: word, byteLength: z.int().nonnegative(), author: word, at: word, operation: word,
});
const workDetail = summary.extend({
  values: fields, request: personRequest.nullable(), clarifications: z.array(personRequest),
  parentItem: summary.nullable(), blockedBy: z.array(summary), blocks: z.array(summary),
  comments: z.array(comment.extend({ authorName: z.string().nullable() })), canComment: z.boolean(), transitions: z.array(word),
  reservation: z.strictObject({ id: word, holder: word, holderName: word.nullable(), root: word }).nullable(),
});
const count = z.strictObject({
  inFile: z.int().nonnegative(), inStore: z.int().nonnegative(), skipped: z.int().nonnegative(), unmapped: z.int().nonnegative(),
  created: z.int().nonnegative(), updated: z.int().nonnegative(),
});
const importReport = z.strictObject({
  ok: z.boolean(), file: word, tasks: count, comments: count, links: count,
  relations: z.record(z.string(), count), diagnostics: z.array(z.string()),
});
export type WorkImportReport = z.output<typeof importReport>;

const written = z.strictObject({
  id: word, uid: word, kind: word.optional(), revision: word, values: fields, assertions: z.array(fields),
});
const metadata = { permission: 'work', audiences: published, errors: productErrors } as const;

function change(context: OperationContext, command: WorkCommand) {
  return productAnswer(() => context.product!.changeWork(command));
}

export const workOperations = [
  operation({
    ...metadata, id: 'work.list', cli: { command: ['work', 'list'], options: [...Object.values(options),
      { name: 'ready', type: 'boolean', help: 'Only work ready to claim' }, { name: 'details', type: 'boolean', help: 'Include backlog fields and records' }] }, http: { method: 'GET', path: '/api/work', query: { kind: 'string', parent: 'string', priority: 'string', status: 'string', ready: 'boolean', details: 'boolean' } },
    help: 'List work in queue order with optional filters', example: 'madarch work list --ready --json',
    input: z.strictObject({ kind: word.optional(), parent: word.optional(), priority: word.optional(), status: word.optional(), ready: z.boolean().optional(), details: z.boolean().optional() }),
    output: z.array(listRow), run: (context, filters) => productAnswer(() => context.product!.listWork(filters)),
  }),
  operation({
    ...metadata, id: 'work.show', cli: { command: ['work', 'show'], argument: id }, http: { method: 'GET', path: '/api/work/:id' },
    help: 'Show one item with its work history and relations', example: 'madarch work show <id> --json',
    input: z.strictObject({ id: word }), output: workDetail,
    run: (context, { id }) => productAnswer(async () => (await context.product!.workView(id, { publishedOnly: true })).item),
  }),
  operation({
    ...metadata, id: 'work.create', cli: { command: ['work', 'create'], options: [options.kind, options.parent, options.priority, { name: 'title', type: 'string', help: 'Work title (defaults to the first nonempty line)' },
        { name: 'blockedBy', type: 'strings', path: ['blockers'], help: 'Prerequisite work ID (repeatable)', repeat: true },
        { name: 'field', type: 'assignments', path: ['fields'], help: 'Additional declared name=value (repeatable)', repeat: true }],
      stdinText: 'words' }, http: { method: 'POST', path: '/api/work', successStatus: 201 },
    help: 'Create a work item and keep the original request from stdin', example: 'printf "Outline the change" | madarch work create --title "Outline the change"',
    input: z.strictObject({ kind: word.optional(), parent: word.optional(), priority: word.optional(), title: word.optional(),
      words: z.string(), blockers: z.array(word).optional(), fields: z.record(z.string(), z.json()).optional() }), output: written,
    run: (context, input) => {
      const title = input.title ?? input.words.split('\n').find(line => line.trim() !== '')?.trim() ?? '';
      return change(context, { ...input, title, words: input.words || title, action: 'create' });
    },
  }),
  operation({
    ...metadata, id: 'work.claim', cli: { command: ['work', 'claim'], argument: id, options: [{ name: 'override', type: 'string', help: 'Reason for overriding priority' },
        { name: 'allowBlocker', type: 'strings', path: ['allowBlockers'], help: 'Verified prerequisite to allow (repeatable)', repeat: true }] }, http: { method: 'POST', path: '/api/work/:id/reservations', successStatus: 201 },
    help: 'Reserve work and its subtree', example: 'madarch work claim <id>',
    input: z.strictObject({ id: word, override: word.optional(), allowBlockers: z.array(word).optional() }),
    output: z.strictObject({ reservationId: word, members: z.array(word), override: z.strictObject({ holder: word, root: word, reason: word }).optional() }),
    run: (context, input) => change(context, { ...input, action: 'claim' }),
  }),
  operation({
    ...metadata, id: 'work.comment', cli: { command: ['work', 'comment'], argument: id, stdinText: 'text' }, http: { method: 'POST', path: '/api/work/:id/comments', successStatus: 201 },
    help: 'Attach the text read verbatim from stdin', example: 'printf "Checked the result" | madarch work comment <id>',
    input: z.strictObject({ id: word, text: word }), output: written,
    run: (context, input) => change(context, { ...input, action: 'add-comment' }),
  }),
  operation({
    ...metadata, id: 'work.status', cli: { command: ['work', 'status'], argument: id, trailingArgument: { ...options.status, required: true } }, http: { method: 'PATCH', path: '/api/work/:id/status' },
    help: 'Change work status through a declared transition', example: 'madarch work status <id> closed',
    input: z.strictObject({ id: word, status: word }), output: written,
    run: (context, input) => change(context, { ...input, action: 'status' }),
  }),
  operation({
    ...metadata, id: 'work.release', cli: { command: ['work', 'release'], argument: id }, http: { method: 'DELETE', path: '/api/work-reservations/:id' },
    help: 'Release a reservation held by the current author', example: 'madarch work release <reservation-id>',
    input: z.strictObject({ id: word }), output: z.strictObject({ released: z.array(word) }),
    run: (context, input) => change(context, { ...input, action: 'release-hold' }),
  }),
  operation({
    ...metadata, id: 'work.import-beads', cli: { command: ['work', 'import-beads'], argument: { name: 'file', type: 'string', required: true, help: 'Local JSONL export to upload' }, fileArgument: 'file' }, http: { method: 'POST', path: '/api/work/imports/beads' },
    help: 'Import and reconcile a beads JSONL export', example: 'madarch work import-beads .beads/issues.jsonl',
    input: z.strictObject({ file: word, content: z.string() }), output: importReport,
    run: (context, { file, content }) => productAnswer(() => context.product!.importBeads(file, parseBeadsExport(Buffer.from(content)))),
  }),
];
