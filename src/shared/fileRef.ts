import { z } from 'zod';

/** Points to a file on this computer. The path itself stays in main, in local_values. */
export const fileRefSchema = z.object({ fileId: z.uuid(), fileName: z.string() });
export type FileRef = z.infer<typeof fileRefSchema>;
