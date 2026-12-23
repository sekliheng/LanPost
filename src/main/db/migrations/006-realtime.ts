import type { Migration } from '../migrations.ts';

const http = `{"type":"http"}`;

const addType = (table: string, column: string) => `
UPDATE ${table} SET ${column} =
    json_set(${column}, '$.connection', json('${http}'), '$.messages', json('[]'))
  WHERE ${column} IS NOT NULL AND json_type(${column}, '$.connection') IS NULL;`;

export const migration006: Migration = {
  version: 6,
  name: 'realtime',
  sql: `
-- The type of a request, with the settings only that type has. So far, all were HTTP.
ALTER TABLE requests ADD COLUMN connection TEXT NOT NULL DEFAULT '${http}'
  CHECK (json_valid(connection));
ALTER TABLE requests ADD COLUMN messages TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(messages));
-- Read from the settings, so the two can never disagree.
ALTER TABLE requests ADD COLUMN type TEXT
  GENERATED ALWAYS AS (json_extract(connection, '$.type')) VIRTUAL;
ALTER TABLE history ADD COLUMN type TEXT NOT NULL DEFAULT 'http';
${addType('examples', 'request')}
${addType('tabs', 'draft')}
${addType('tabs', 'draft_base')}
${addType('history', 'request')}
`,
};
