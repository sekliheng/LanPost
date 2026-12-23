import { z } from 'zod';
import { headerListSchema } from './records.ts';
import { scriptReportSchema } from './scripts.ts';

/** Bodies up to this size are shown whole. Larger ones go to a temporary file. */
export const MAX_SHOWN_BODY = 5 * 1000 * 1000;
/** How much of a larger body is shown. */
export const PARTIAL_BODY = 500 * 1000;

export const timingSchema = z.object({
  /** Null for steps that did not happen, such as TLS on plain HTTP. */
  dns: z.number().nullable(),
  connect: z.number().nullable(),
  tls: z.number().nullable(),
  /** From sending the request until the first response byte. */
  wait: z.number().nullable(),
  download: z.number().nullable(),
  total: z.number(),
});
export type Timing = z.infer<typeof timingSchema>;

/** One request on the wire. A redirect makes another. */
export const exchangeSchema = z.object({
  method: z.string(),
  url: z.string(),
  via: z.string().nullable(),
  requestHeaders: headerListSchema,
  /** Readable start of the body, or a description of it. */
  requestBody: z.string(),
  status: z.number().int().nullable(),
  statusText: z.string(),
  responseHeaders: headerListSchema,
  timing: timingSchema,
});
export type Exchange = z.infer<typeof exchangeSchema>;

export const failureSchema = z.object({
  kind: z.enum([
    'cancelled',
    'input',
    'script',
    'file',
    'dns',
    'refused',
    'timeout',
    'tls',
    'network',
  ]),
  title: z.string(),
  detail: z.string(),
  /** What to try next. */
  hints: z.array(z.string()),
});
export type Failure = z.infer<typeof failureSchema>;

export const responseSchema = z.object({
  id: z.uuid(),
  status: z.number().int(),
  statusText: z.string(),
  headers: headerListSchema,
  /** Decompressed size. */
  bodySize: z.number().int(),
  /** Bytes received for the body, before decompressing. */
  transferSize: z.number().int(),
  /** The whole body, or its start when `isPartial`. */
  body: z.instanceof(Uint8Array),
  isPartial: z.boolean(),
});
export type ResponseView = z.infer<typeof responseSchema>;

export const sendResultSchema = z.object({
  sentAt: z.number().int(),
  timing: timingSchema,
  exchanges: z.array(exchangeSchema),
  report: scriptReportSchema,
  outcome: z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), response: responseSchema }),
    z.object({ ok: z.literal(false), failure: failureSchema }),
  ]),
});
export type SendResult = z.infer<typeof sendResultSchema>;
