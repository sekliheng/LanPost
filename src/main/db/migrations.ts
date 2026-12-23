import { migration001 } from './migrations/001-initial.ts';
import { migration002 } from './migrations/002-auth-in-requests.ts';
import { migration003 } from './migrations/003-lan-sharing.ts';
import { migration004 } from './migrations/004-lan-editing.ts';
import { migration005 } from './migrations/005-scripts.ts';
import { migration006 } from './migrations/006-realtime.ts';
import { migration007 } from './migrations/007-listeners.ts';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Append only. Never edit a migration that has been released. */
export const migrations: readonly Migration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
];
