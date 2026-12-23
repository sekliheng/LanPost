import type { Migration } from '../migrations.ts';

/** Columns shared by every record. */
const meta = `
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  deleted_at INTEGER`;

export const migration001: Migration = {
  version: 1,
  name: 'initial',
  sql: `
CREATE TABLE workspaces (${meta},
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position REAL NOT NULL
) STRICT;

-- host_peer_id is set on cached copies of items another person shares with us.
CREATE TABLE projects (${meta},
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  host_peer_id TEXT REFERENCES peers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position REAL NOT NULL,
  auth TEXT NOT NULL DEFAULT '{"type":"none"}' CHECK (json_valid(auth)),
  pre_request_script TEXT NOT NULL DEFAULT '',
  test_script TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX projects_workspace ON projects(workspace_id);

CREATE TABLE folders (${meta},
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position REAL NOT NULL,
  auth TEXT NOT NULL DEFAULT '{"type":"inherit"}' CHECK (json_valid(auth)),
  pre_request_script TEXT NOT NULL DEFAULT '',
  test_script TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX folders_project ON folders(project_id);
CREATE INDEX folders_parent ON folders(parent_id);

CREATE TABLE requests (${meta},
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  url TEXT NOT NULL DEFAULT '',
  params TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(params)),
  path_variables TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(path_variables)),
  headers TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(headers)),
  body TEXT NOT NULL DEFAULT '{"type":"none"}' CHECK (json_valid(body)),
  auth TEXT NOT NULL DEFAULT '{"type":"inherit"}' CHECK (json_valid(auth)),
  settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)),
  pre_request_script TEXT NOT NULL DEFAULT '',
  test_script TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX requests_project ON requests(project_id);
CREATE INDEX requests_folder ON requests(folder_id);

CREATE TABLE examples (${meta},
  request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position REAL NOT NULL,
  request TEXT NOT NULL CHECK (json_valid(request)),
  status INTEGER NOT NULL,
  status_text TEXT NOT NULL DEFAULT '',
  headers TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(headers)),
  body BLOB NOT NULL DEFAULT x''
) STRICT;
CREATE INDEX examples_request ON examples(request_id);

-- project_id is empty only for a single document cached from another person.
CREATE TABLE documents (${meta},
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  host_peer_id TEXT REFERENCES peers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  position REAL NOT NULL,
  CHECK (project_id IS NOT NULL OR host_peer_id IS NOT NULL)
) STRICT;
CREATE INDEX documents_project ON documents(project_id);

CREATE TABLE environments (${meta},
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position REAL NOT NULL
) STRICT;
CREATE INDEX environments_project ON environments(project_id);

-- value is the shared value. A secret has none: its value lives in local_values.
CREATE TABLE variables (${meta},
  scope TEXT NOT NULL CHECK (scope IN ('global', 'project', 'environment')),
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  environment_id TEXT REFERENCES environments(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  is_secret INTEGER NOT NULL DEFAULT 0 CHECK (is_secret IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  position REAL NOT NULL,
  CHECK (is_secret = 0 OR value = ''),
  CHECK (
    (scope = 'global' AND project_id IS NULL AND environment_id IS NULL) OR
    (scope = 'project' AND project_id IS NOT NULL AND environment_id IS NULL) OR
    (scope = 'environment' AND environment_id IS NOT NULL)
  )
) STRICT;
CREATE INDEX variables_project ON variables(project_id);
CREATE INDEX variables_environment ON variables(environment_id);

-- Private to this computer. Never synced, exported by default, or logged.
CREATE TABLE local_values (
  record_id TEXT NOT NULL,
  field TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('secret', 'variable', 'file_path')),
  plain TEXT,
  encrypted BLOB,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (record_id, field),
  CHECK (
    (kind = 'secret' AND plain IS NULL AND encrypted IS NOT NULL) OR
    (kind <> 'secret' AND plain IS NOT NULL AND encrypted IS NULL)
  )
) STRICT, WITHOUT ROWID;

-- Names of changed fields only, never their values.
CREATE TABLE change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  project_id TEXT,
  operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete', 'restore')),
  revision INTEGER NOT NULL,
  changed_fields TEXT NOT NULL CHECK (json_valid(changed_fields)),
  changed_by TEXT NOT NULL,
  changed_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX change_log_record ON change_log(record_id, revision);
CREATE INDEX change_log_project ON change_log(project_id, seq);

CREATE TABLE history (${meta},
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  request_id TEXT,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER,
  error TEXT,
  duration_ms REAL,
  size_bytes INTEGER,
  request TEXT NOT NULL CHECK (json_valid(request))
) STRICT;
CREATE INDEX history_recent ON history(workspace_id, created_at DESC);

CREATE TABLE cookies (${meta},
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  encrypted_value BLOB NOT NULL,
  attributes TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attributes)),
  expires_at INTEGER,
  UNIQUE (workspace_id, domain, path, name)
) STRICT;

CREATE TABLE tabs (${meta},
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  record_id TEXT,
  position REAL NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  draft TEXT CHECK (draft IS NULL OR json_valid(draft)),
  draft_base_revision INTEGER
) STRICT;
CREATE INDEX tabs_workspace ON tabs(workspace_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- Exactly one row: this computer.
CREATE TABLE device (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  id TEXT NOT NULL,
  display_name TEXT,
  certificate TEXT,
  encrypted_private_key BLOB,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE peers (${meta},
  display_name TEXT NOT NULL,
  certificate_fingerprint TEXT NOT NULL UNIQUE,
  last_address TEXT,
  last_seen_at INTEGER
) STRICT;

CREATE TABLE shares (${meta},
  item_type TEXT NOT NULL CHECK (item_type IN ('project', 'document')),
  item_id TEXT NOT NULL,
  peer_id TEXT NOT NULL REFERENCES peers(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  UNIQUE (item_type, item_id, peer_id)
) STRICT;
`,
};
