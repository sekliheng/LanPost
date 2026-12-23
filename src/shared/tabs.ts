import { z } from 'zod';
import { requestContentSchema } from './requests.ts';

export const tabSchema = z.object({
  id: z.uuid(),
  kind: z.enum([
    'request',
    'example',
    'project',
    'folder',
    'environment',
    'globals',
    'cookies',
    'settings',
    'network',
  ]),
  /** Null for a request that has not been saved yet, and for kinds without a record. */
  recordId: z.uuid().nullable(),
  /** Whose variables and auth an unsaved request uses. */
  projectId: z.uuid().nullable(),
  /** Unsaved edits, or null when there are none. */
  draft: requestContentSchema.nullable(),
  /** The revision the draft started from. */
  draftBaseRevision: z.number().int().nullable(),
});
export type Tab = z.infer<typeof tabSchema>;
export type TabKind = Tab['kind'];

export const savedTabsSchema = z.object({
  tabs: z.array(tabSchema),
  activeTabId: z.uuid().nullable(),
});
export type SavedTabs = z.infer<typeof savedTabsSchema>;
