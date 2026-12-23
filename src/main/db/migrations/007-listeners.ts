import type { Migration } from '../migrations.ts';

const addListeners = (table: string, column: string) => `
UPDATE ${table} SET ${column} = json_set(${column}, '$.listeners', json('[]'))
  WHERE ${column} IS NOT NULL AND json_type(${column}, '$.listeners') IS NULL;`;

export const migration007: Migration = {
  version: 7,
  name: 'listeners',
  sql: `
-- The events of a Socket.IO request that the user listens to.
ALTER TABLE requests ADD COLUMN listeners TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(listeners));
${addListeners('examples', 'request')}
${addListeners('tabs', 'draft')}
${addListeners('tabs', 'draft_base')}
${addListeners('history', 'request')}
`,
};
