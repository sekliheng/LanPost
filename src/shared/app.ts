/** The name people see. Safe to change at any time. */
export const APP_NAME = 'LanPost';

/**
 * Internal identity: data folder, keychain entry and bundle ID.
 * These must not change with APP_NAME, or people lose access to their data and secrets.
 */
export const INTERNAL_NAME = 'lanpost';

/** Scheme that serves the UI in the built app, so it does not run from file://. */
export const UI_SCHEME = 'lanpost-ui';
export const UI_ORIGIN = `${UI_SCHEME}://app`;
