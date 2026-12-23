import { z } from 'zod';
import { isOnlyReferences } from '../auth.ts';
import { variablePattern } from '../variables.ts';

/** Whether a text is JSON, where a variable stands for a value that is not known yet. */
function isJsonWithVariables(text: string): boolean {
  try {
    JSON.parse(text.replace(variablePattern, '0'));
    return true;
  } catch {
    return false;
  }
}

/** Strings with the colon of a key, variables, punctuation, `null`, and whatever is left. */
const parts = /"(?:[^"\\]|\\.)*"(\s*:)?|\{\{[^{}]+\}\}|[{}[\],:\s]|null\b|[^{}[\],:\s"]+|"/g;

/**
 * The structure of a JSON text: its keys and variables, without the values someone typed. Text
 * that is not JSON is left out whole, because there is no telling what it holds.
 */
export function blankValues(text: string): string {
  if (!isJsonWithVariables(text)) return '';
  return text.replace(parts, (part, colon: string | undefined) => {
    if (part.startsWith('"')) {
      const isKept = colon !== undefined || isOnlyReferences(part.slice(1, -1));
      return isKept ? part : '""';
    }
    return part === 'null' || /^[{}[\],:\s]/.test(part) ? part : 'null';
  });
}

/** True if a payload holds nothing that has to stay on this computer. */
export const hasNoValues = (text: string): boolean => text === '' || blankValues(text) === text;

/**
 * What a Socket.IO client sends to say who it is, as JSON. If it holds any typed value, all of
 * it is encrypted in local_values under `secretId`, and `text` only has its structure.
 */
export const authPayloadSchema = z.object({
  text: z.string().refine(hasNoValues, 'A secret cannot be stored here.'),
  secretId: z.uuid().nullable(),
});
export type AuthPayload = z.infer<typeof authPayloadSchema>;

export const emptyAuthPayload: AuthPayload = { text: '', secretId: null };
