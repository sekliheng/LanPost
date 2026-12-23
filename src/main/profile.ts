import { join } from 'node:path';
import { INTERNAL_NAME } from '../shared/app.ts';

export const DEFAULT_PROFILE = 'default';

/** Reads `--profile=<name>`. The name becomes a folder, so only safe characters are allowed. */
export function readProfile(argv: readonly string[]): string {
  const argument = argv.findLast((arg) => arg.startsWith('--profile='));
  if (argument === undefined) return DEFAULT_PROFILE;
  const name = argument.slice('--profile='.length).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) {
    throw new Error(
      'The profile name can use letters, numbers, "-" and "_", up to 32 characters. Example: --profile=user-a',
    );
  }
  return name;
}

export function profileFolder(appDataFolder: string, profile: string): string {
  return join(appDataFolder, INTERNAL_NAME, 'profiles', profile);
}
