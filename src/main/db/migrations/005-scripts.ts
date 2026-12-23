import type { Migration } from '../migrations.ts';

const addScripts = (table: string, column: string) => `
UPDATE ${table} SET ${column} =
    json_set(${column}, '$.preRequestScript', '', '$.testScript', '')
  WHERE ${column} IS NOT NULL AND json_extract(${column}, '$.testScript') IS NULL;`;

const known = ['projects', 'folders', 'requests']
  .flatMap((table) => [
    `SELECT pre_request_script AS source FROM ${table}`,
    `SELECT test_script FROM ${table}`,
  ])
  .join('\n  UNION ');

export const migration005: Migration = {
  version: 5,
  name: 'scripts',
  sql: `
-- Whether a script may run without asking, by its SHA-256. The first origin counts.
CREATE TABLE script_trust (
  hash TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('own', 'foreign', 'approved')),
  -- The device that wrote it. Empty if it came from a file.
  author TEXT,
  created_at INTEGER NOT NULL
) STRICT;
-- What ran here last, to show what someone changed.
CREATE TABLE script_runs (
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('preRequest', 'test')),
  source TEXT NOT NULL,
  PRIMARY KEY (item_id, kind)
) STRICT;
-- So far, scripts only came from imported files.
INSERT INTO script_trust (hash, status, author, created_at)
  SELECT sha256(source), 'foreign', NULL, unixepoch() * 1000 FROM (
  ${known}
  ) WHERE source <> '';
${addScripts('tabs', 'draft')}
${addScripts('tabs', 'draft_base')}
${addScripts('history', 'request')}
`,
};
