/** The name people see. Safe to change at any time. */
export const APP_NAME = 'TreePost';

/**
 * Internal identity: data folder, keychain entry and bundle ID. From when the app was called LanPost.
 * These must not change with APP_NAME, or people lose access to their data and secrets.
 */
export const INTERNAL_NAME = 'lanpost';

/**
 * Development runs use their own folder and keychain entry. macOS ties keychain entries to
 * the program that made them, so sharing one would bring up a password prompt.
 */
export const DEVELOPMENT_NAME = `${INTERNAL_NAME}-dev`;

/** Scheme that serves the UI in the built app, so it does not run from file://. */
export const UI_SCHEME = 'lanpost-ui';
export const UI_ORIGIN = `${UI_SCHEME}://app`;

/** Marks a project backup file. Older files must stay readable, so it never changes. */
export const BACKUP_FORMAT = 'lanpost-project-backup';

/** Where releases are published. Only contacted when someone checks for updates. */
export const REPOSITORY = 'sekliheng/TreePost';
