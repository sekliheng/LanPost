import { z } from 'zod';

export const DEFAULT_LAN_PORT = 47_321;

/** Shown to other people. Characters that could disguise a name are not allowed. */
export const deviceNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(50, 'Use 50 characters or fewer.')
  .regex(
    /^[^\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]*$/u,
    'This name contains characters that cannot be shown.',
  );

/** SHA-256 of a device's certificate, in lower-case hex. */
export const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const roleSchema = z.enum(['viewer', 'editor']);
export type Role = z.infer<typeof roleSchema>;

/** What can be shared: a whole project, or one document without its project. */
export const rootTypeSchema = z.enum(['project', 'document']);
export type RootType = z.infer<typeof rootTypeSchema>;

/** What someone has open, for others who can see the same root. */
export const viewingSchema = z.object({
  rootId: z.uuid(),
  id: z.uuid(),
  /** They have changes that are not saved yet. */
  isEditing: z.boolean(),
});
export type Viewing = z.infer<typeof viewingSchema>;

export const personSchema = z.object({
  deviceId: z.uuid(),
  name: deviceNameSchema,
  /** What they have open in this project. */
  itemId: z.uuid().nullable(),
  isEditing: z.boolean(),
});
export type Person = z.infer<typeof personSchema>;

/** Whether the Windows firewall lets others connect to us, as far as we can tell. */
export const firewallStatusSchema = z.enum([
  'unknown',
  'ok',
  'blocked',
  /** There is no rule yet, so Windows has not asked or got no answer. */
  'not_allowed',
  /** Allowed, but not on the kind of network that is in use now. */
  'other_network',
]);
export type FirewallStatus = z.infer<typeof firewallStatusSchema>;

export const lanStateSchema = z.object({
  status: z.enum(['off', 'starting', 'on', 'error']),
  /** Why sharing could not be turned on. */
  error: z.string().nullable(),
  /** The saved identity cannot be read, so a new one is needed. */
  isIdentityLost: z.boolean(),
  /** The system refused to send to the local network. */
  isNetworkBlocked: z.boolean(),
  firewall: firewallStatusSchema,
  /** The port in use, which differs from the setting if that one was taken. */
  port: z.number().int().nullable(),
  addresses: z.array(z.string()),
  device: z.object({
    id: z.uuid(),
    /** Null until the user has chosen one. */
    name: z.string().nullable(),
    suggestedName: z.string(),
    fingerprint: fingerprintSchema.nullable(),
  }),
  nearby: z.array(z.object({ deviceId: z.uuid(), name: z.string(), address: z.string() })),
  /** People asking to join, for this user to answer. */
  requests: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      address: z.string(),
      fingerprint: fingerprintSchema,
    }),
  ),
  /** Our own attempt to join someone. */
  joining: z
    .object({
      address: z.string(),
      name: z.string().nullable(),
      /** Null while connecting. */
      fingerprint: fingerprintSchema.nullable(),
      /** Whether this user has said that the fingerprints match. */
      isConfirmed: z.boolean(),
      isAccepted: z.boolean(),
      /** With an invite code there is nothing to compare. */
      hasCode: z.boolean(),
      error: z.string().nullable(),
    })
    .nullable(),
  peers: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      fingerprint: fingerprintSchema,
      /** Connected to us right now, to see what we share. */
      isOnline: z.boolean(),
      lastSeenAt: z.number().nullable(),
      /** Our connection to them, if we have joined them. */
      link: z
        .object({
          status: z.enum(['connecting', 'connected', 'offline', 'blocked']),
          message: z.string().nullable(),
        })
        .nullable(),
    }),
  ),
  /** Our own projects and documents that are shared. */
  shares: z.array(
    z.object({
      rootId: z.uuid(),
      /** The one chosen last, to suggest for the next person. */
      role: roleSchema,
      people: z.array(z.object({ peerId: z.uuid(), role: roleSchema })),
    }),
  ),
  /** Everyone else who is online, by project. */
  presence: z.array(z.object({ rootId: z.uuid(), people: z.array(personSchema) })),
  /** What others share with us and may do with it. Only while they are connected. */
  access: z.array(z.object({ rootId: z.uuid(), role: roleSchema })),
});
export type LanState = z.infer<typeof lanStateSchema>;
export type LanPeer = LanState['peers'][number];

export const inviteSchema = z.object({ code: z.string(), expiresAt: z.number() });
export type Invite = z.infer<typeof inviteSchema>;

/** Splits a fingerprint into groups, so that people can compare it. */
export const groupFingerprint = (fingerprint: string): string[] =>
  fingerprint.toUpperCase().match(/.{4}/g) ?? [];

/** Reads "192.168.0.5", "192.168.0.5:47321", "name.local" or "[fe80::1]:47321". */
export function parseAddress(text: string): string | undefined {
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/i.exec(
    text.trim(),
  );
  if (!match) return undefined;
  const port = match[2] === undefined ? DEFAULT_LAN_PORT : Number(match[2]);
  return port >= 1 && port <= 65_535 ? `${match[1]}:${port}` : undefined;
}
