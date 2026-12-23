# Decisions

Newest last. Each entry says what was chosen and why.

## Agreed with the plan (23 December 2026)

1. **Shared and local values.** A variable has a shared value and an optional local one. Secrets, script writes and file paths are always local, in `local_values`. This keeps private data out of synced records.
2. **Changes are sent when saved**, not on each keystroke.
3. **Invite codes** cover one item and one role and join without a second prompt. Joining from the device list or by IP always asks the owner.
4. **`ws` is for LAN sharing only.** The client has no WebSocket requests.
5. **Environments** in a shared project are shared with it, without secret values.
6. **Remote images** in previews and documents are blocked.
7. **Losing access** deletes the cached copy but keeps unsaved edits.

## Phase 1

8. **TypeScript 6.0.3, not 7.** typescript-eslint supports only versions below 6.1.
9. **better-sqlite3 is not rebuilt for Electron.** Version 13 ships binaries that do not depend on the Electron version. The same install also works in Node, so tests need no second copy.
10. **The UI is served from `lanpost-ui://app`, not `file://`.** This gives it a real origin, lets the CSP be a response header, and lets us turn off Electron's extra `file://` privileges.
11. **The renderer's network is blocked at the session level** as well as by CSP, so a mistake in the UI cannot contact the internet. Spell checking is off because Chromium downloads dictionaries on Windows.
12. **Main sets the theme through `nativeTheme`.** The UI only uses `prefers-color-scheme`, so there is no flash of the wrong theme.
13. **Deleting marks a record** with `deletedAt`. Undo needs it, and later peers need to be told about deletions.
14. **The change log stores field names, never values.** Old values cannot leak from it, so it needs no clean-up when a variable becomes secret.
15. **`synchronous = FULL`.** Slightly slower saves, but the last saved change also survives a power cut.
16. **Damaged data is moved aside, never deleted.** The app then offers the latest backup or an empty start. Backups are made before migrations; the newest five are kept.
17. **Each profile runs once.** Opening it again focuses the existing window. Profile names ignore case because macOS and Windows folders do.
18. **Imports include the `.ts` extension**, so Node can run source files directly in tests that need a separate process.
19. **Packaged e2e tests are not possible** because the packaged app disables the debugging flag Playwright uses. E2e tests run the production bundles unpackaged; CI also launches the packaged app with `--smoke-test`.
20. **Mac builds without a certificate are signed ad hoc.** Setting Electron's fuses breaks its original signature, and Apple Silicon then refuses to start the app. Setting `CSC_LINK` or `CSC_NAME` switches to real signing.
