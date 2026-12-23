import { z } from 'zod';
import { activitySchema } from '../../shared/activity.ts';
import { editSchema } from '../../shared/edits.ts';
import { errorCodeSchema } from '../../shared/ipc.ts';
import {
  deviceNameSchema,
  personSchema,
  roleSchema,
  rootTypeSchema,
  viewingSchema,
} from '../../shared/lan.ts';
import {
  documentSchema,
  environmentSchema,
  exampleSchema,
  folderSchema,
  projectSchema,
  recordRefSchema,
  requestSchema,
  variableSchema,
  type DocumentRecord,
  type Environment,
  type Example,
  type Folder,
  type RequestRecord,
  type Variable,
} from '../../shared/records.ts';

/** Raise this when an older version could misunderstand a message. */
export const PROTOCOL = 4;

/** Largest messages. Both can hold an example, which is a whole response. */
export const MAX_FROM_PEER = 8 * 1024 * 1024;
export const MAX_FROM_HOST = 32 * 1024 * 1024;
/** Anything larger is left out, and the other person is told. */
export const MAX_ITEM = 24 * 1024 * 1024;

const meta = { deletedAt: true } as const;
const inEnvironmentOrProject = z.enum(['project', 'environment']);

/** Records as they travel. What is not listed in serialize.ts never gets here. */
export const wireItemSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('project'),
    record: projectSchema.omit({ ...meta, workspaceId: true, hostPeerId: true }),
  }),
  z.object({ type: z.literal('folder'), record: folderSchema.omit(meta) }),
  z.object({ type: z.literal('request'), record: requestSchema.omit(meta) }),
  z.object({
    type: z.literal('document'),
    record: documentSchema.omit({ ...meta, workspaceId: true, hostPeerId: true }),
  }),
  z.object({ type: z.literal('environment'), record: environmentSchema.omit(meta) }),
  z.object({
    type: z.literal('variable'),
    record: variableSchema
      .omit(meta)
      .extend({ projectId: z.uuid(), scope: inEnvironmentOrProject }),
  }),
  z.object({
    type: z.literal('example'),
    record: exampleSchema.omit(meta),
    /** Base64. */
    body: z.string().max(MAX_ITEM),
  }),
]);
export type WireItem = z.infer<typeof wireItemSchema>;

/** A record inside main, before it is sent or after it was received. */
export type SharedItem =
  | {
      type: 'project';
      record: Extract<WireItem, { type: 'project' }>['record'] & { deletedAt: number | null };
    }
  | { type: 'folder'; record: Folder }
  | { type: 'request'; record: RequestRecord }
  | { type: 'document'; record: DocumentRecord }
  | { type: 'environment'; record: Environment }
  | { type: 'variable'; record: Variable }
  | { type: 'example'; record: Example; body: Uint8Array };

/** Read before anything else, so that versions can be compared. */
export const greetingSchema = z.object({
  type: z.literal('hello'),
  protocol: z.number().int().positive(),
});

export const helloSchema = greetingSchema.extend({
  deviceId: z.uuid(),
  name: deviceNameSchema,
  join: z.discriminatedUnion('how', [
    /** With an invite code. */
    z.object({ how: z.literal('code'), token: z.string().length(22) }),
    /** The host is asked to accept. */
    z.object({ how: z.literal('ask') }),
    /** Paired before. */
    z.object({ how: z.literal('member') }),
  ]),
});
export type Hello = z.infer<typeof helloSchema>;

/** What a peer can send once it has been accepted. */
export const fromPeerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    rootId: z.uuid(),
    /** What it has already, so only differences are sent. */
    known: z
      .array(z.tuple([recordRefSchema.shape.type, z.uuid(), z.string().max(40)]))
      .max(100_000),
  }),
  z.object({ type: z.literal('viewing'), item: viewingSchema.nullable() }),
  z.object({ type: z.literal('leave'), rootId: z.uuid() }),
  z.object({
    type: z.literal('edit'),
    editId: z.uuid(),
    rootId: z.uuid(),
    edit: editSchema,
  }),
  z.object({ type: z.literal('activity'), askId: z.uuid(), rootId: z.uuid() }),
]);
export type FromPeer = z.infer<typeof fromPeerSchema>;

export const refusalSchema = z.enum([
  'version',
  'self',
  'certificate_changed',
  'code_invalid',
  'code_expired',
  'code_used',
  'declined',
  'busy',
  'not_paired',
  'bad_message',
]);
export type Refusal = z.infer<typeof refusalSchema>;

const deviceFields = { deviceId: z.uuid(), name: deviceNameSchema };

export const fromHostSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('refused'), reason: refusalSchema, protocol: z.number().int() }),
  /** Waiting for the host's user. */
  z.object({ type: z.literal('pending'), ...deviceFields }),
  z.object({ type: z.literal('welcome'), ...deviceFields }),
  /** The complete list, sent again whenever it changes. */
  z.object({
    type: z.literal('shares'),
    roots: z.array(z.object({ id: z.uuid(), type: rootTypeSchema, role: roleSchema })).max(1_000),
    /** Documents that were shared alone, and now come with their project. */
    covered: z.array(z.uuid()).max(1_000),
  }),
  z.object({
    type: z.literal('changes'),
    rootId: z.uuid(),
    items: z.array(wireItemSchema),
    removed: z.array(recordRefSchema),
  }),
  /** Too large to send. */
  z.object({ type: z.literal('omitted'), name: z.string().max(300) }),
  z.object({
    type: z.literal('presence'),
    rootId: z.uuid(),
    people: z.array(personSchema).max(200),
  }),
  /** An edit was applied. What it changed was sent before this. */
  z.object({
    type: z.literal('done'),
    editId: z.uuid(),
    result: z.array(recordRefSchema).max(100_000),
  }),
  z.object({
    type: z.literal('rejected'),
    editId: z.uuid(),
    code: errorCodeSchema,
    message: z.string().max(1_000),
  }),
  z.object({ type: z.literal('activity'), askId: z.uuid(), entries: activitySchema }),
]);
export type FromHost = z.infer<typeof fromHostSchema>;

/** Text of a message if it can be read as JSON. */
export function readJson(data: unknown, isBinary: boolean): unknown {
  if (isBinary || !Buffer.isBuffer(data)) return undefined;
  try {
    return JSON.parse(data.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Allows bursts, but not a constant flood. */
export class RateLimit {
  readonly #burst: number;
  readonly #perSecond: number;
  #left: number;
  #at = performance.now();

  constructor(burst: number, perSecond: number) {
    this.#burst = burst;
    this.#perSecond = perSecond;
    this.#left = burst;
  }

  take(): boolean {
    const now = performance.now();
    this.#left = Math.min(this.#burst, this.#left + ((now - this.#at) / 1000) * this.#perSecond);
    this.#at = now;
    if (this.#left < 1) return false;
    this.#left -= 1;
    return true;
  }
}
