import { join } from 'node:path';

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

export function profileFolder(appDataFolder: string, appName: string, profile: string): string {
  return join(appDataFolder, appName, 'profiles', profile);
}
