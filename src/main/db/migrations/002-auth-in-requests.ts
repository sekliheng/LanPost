import type { Migration } from '../migrations.ts';

const addAuth = (table: string, column: string) => `
UPDATE ${table} SET ${column} = json_set(${column}, '$.auth', json('{"type":"inherit"}'))
  WHERE ${column} IS NOT NULL AND json_extract(${column}, '$.auth') IS NULL;`;

export const migration002: Migration = {
  version: 2,
  name: 'auth-in-requests',
  sql: `
-- Whose variables and auth a request uses while it is not saved.
ALTER TABLE tabs ADD COLUMN project_id TEXT;
-- Copies of requests made before requests had auth.
${addAuth('tabs', 'draft')}
${addAuth('history', 'request')}
${addAuth('examples', 'request')}
`,
};
