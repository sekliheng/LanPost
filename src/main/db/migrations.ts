import { migration001 } from './migrations/001-initial.ts';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Append only. Never edit a migration that has been released. */
export const migrations: readonly Migration[] = [migration001];
