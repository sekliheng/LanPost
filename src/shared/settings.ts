import { z } from 'zod';
import { DEFAULT_LAN_PORT } from './lan.ts';
import { fileRefSchema } from './requests.ts';

export const themeSchema = z.enum(['system', 'light', 'dark']);
export type Theme = z.infer<typeof themeSchema>;

export const proxySchema = z.object({
  mode: z.enum(['system', 'none', 'manual']),
  host: z.string(),
  port: z.number().int().min(1).max(65_535),
  username: z.string(),
  /** The password itself is encrypted in local_values. */
  hasPassword: z.boolean(),
  /** Hosts reached directly, separated by commas. */
  bypass: z.string(),
});
export type ProxySettings = z.infer<typeof proxySchema>;

export const clientCertificateSchema = z.object({
  id: z.uuid(),
  /** A host name, with an optional "*." in front and ":port" at the end. */
  host: z.string().trim().min(1, 'Enter the host this certificate is for.'),
  format: z.enum(['pem', 'pfx']),
  certificate: fileRefSchema.nullable(),
  key: fileRefSchema.nullable(),
  hasPassphrase: z.boolean(),
});
export type ClientCertificate = z.infer<typeof clientCertificateSchema>;

export const MESSAGE_LIMITS = [100, 100_000] as const;

export const settingsSchema = z.object({
  theme: themeSchema,
  activeWorkspaceId: z.uuid().nullable(),
  /** The chosen environment of each project. */
  activeEnvironments: z.record(z.uuid(), z.uuid()),
  /** Where the response goes relative to the request. */
  responsePosition: z.enum(['below', 'beside']),
  /** Panel sizes in percent. */
  sidebarSize: z.number().min(5).max(80),
  requestSize: z.number().min(5).max(95),
  proxy: proxySchema,
  caCertificates: z.array(fileRefSchema),
  clientCertificates: z.array(clientCertificateSchema),
  /** How many messages of a connection are kept. */
  messageLimit: z
    .number()
    .int()
    .min(MESSAGE_LIMITS[0], 'Keep at least 100 messages.')
    .max(MESSAGE_LIMITS[1], 'Keep at most 100,000 messages.'),
  lanEnabled: z.boolean(),
  lanPort: z.number().int().min(1024, 'Use a port from 1024 to 65535.').max(65_535),
});
export type Settings = z.infer<typeof settingsSchema>;

export const defaultSettings: Settings = {
  theme: 'system',
  activeWorkspaceId: null,
  activeEnvironments: {},
  responsePosition: 'below',
  sidebarSize: 20,
  requestSize: 45,
  proxy: {
    mode: 'system',
    host: '',
    port: 8080,
    username: '',
    hasPassword: false,
    bypass: 'localhost, 127.0.0.1, ::1',
  },
  caCertificates: [],
  clientCertificates: [],
  messageLimit: 10_000,
  lanEnabled: false,
  lanPort: DEFAULT_LAN_PORT,
};
