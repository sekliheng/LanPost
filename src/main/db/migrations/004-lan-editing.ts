import type { Migration } from '../migrations.ts';

export const migration004: Migration = {
  version: 4,
  name: 'lan-editing',
  sql: `
-- Where a single document from another person appears. Empty for a document in a project.
ALTER TABLE documents ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
CREATE INDEX documents_host ON documents(host_peer_id);

-- What an unsaved edit started from, so that it can be merged with what others change.
ALTER TABLE tabs ADD COLUMN draft_base TEXT CHECK (draft_base IS NULL OR json_valid(draft_base));
-- The same two for the text of a document.
ALTER TABLE tabs ADD COLUMN text TEXT;
ALTER TABLE tabs ADD COLUMN text_base TEXT;
`,
};
