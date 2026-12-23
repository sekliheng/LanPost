import type { Migration } from '../migrations.ts';

export const migration003: Migration = {
  version: 3,
  name: 'lan-sharing',
  sql: `
-- Set for people whose shared projects we have joined.
ALTER TABLE peers ADD COLUMN is_host INTEGER NOT NULL DEFAULT 0 CHECK (is_host IN (0, 1));
-- Where projects from this person appear. Not a reference: that workspace can be deleted.
ALTER TABLE peers ADD COLUMN workspace_id TEXT;

-- Items offered on the network, to suggest when someone asks to join.
CREATE TABLE offers (
  item_type TEXT NOT NULL CHECK (item_type IN ('project', 'document')),
  item_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (item_type, item_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX projects_host ON projects(host_peer_id);
`,
};
