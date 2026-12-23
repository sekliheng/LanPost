import { migration001 } from './migrations/001-initial.ts';
import { migration002 } from './migrations/002-auth-in-requests.ts';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Append only. Never edit a migration that has been released. */
export const migrations: readonly Migration[] = [migration001, migration002];
