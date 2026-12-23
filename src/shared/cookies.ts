import { z } from 'zod';

const cookieKey = {
  domain: z.string().trim().min(1, 'Enter a domain.').max(253),
  path: z.string().startsWith('/', 'The path must start with "/".').max(1024),
  name: z
    .string()
    .trim()
    .regex(/^[^\s;=,\p{Cc}]{1,256}$/u, 'The name cannot have spaces, "=", "," or ";".'),
};
export const cookieKeySchema = z.object(cookieKey);
export type CookieKey = z.infer<typeof cookieKeySchema>;

export const cookieSchema = z.object({
  ...cookieKey,
  value: z
    .string()
    .max(4096)
    .regex(/^[^;\p{Cc}]*$/u, 'The value cannot have ";" or line breaks.'),
  /** Null for a session cookie. */
  expiresAt: z.number().nullable(),
  httpOnly: z.boolean(),
  secure: z.boolean(),
  sameSite: z.enum(['', 'strict', 'lax', 'none']),
  /** Sent to this exact host only, not to names below it. */
  hostOnly: z.boolean(),
});
export type Cookie = z.infer<typeof cookieSchema>;
