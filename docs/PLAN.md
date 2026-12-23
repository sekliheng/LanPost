# TreePost plan

Status: **phases 1 to 3 done, except that CI has not run yet.** Waiting for approval to start phase 4.

Each phase ends with the [phase gate](#phase-gate) and your OK.

## 1. Design choices that shape everything

These are costly to change later, so they are settled before the first migration.

### 1.1 Shared values and local values

Every variable has a **shared value**, stored in the record and synced, and an optional **local value**, stored only on this computer. The local value wins when a request is sent.

- A secret variable has only a local value, encrypted. Peers receive its name and fill in their own.
- Scripts that call `pm.environment.set` write local values, so one person's test run never changes another person's data.
- Tokens and passwords in auth fields, and file paths in request bodies, use the same `local_values` table.

Private data is therefore never inside a synced record, rather than being filtered out each time. The filter in main still exists as a second check, with tests.

### 1.2 Change log

One `change_log` table, written in the same transaction as each change, holds a sequence number, record, new revision, changed fields and author. It serves three needs:

- **Conflicts:** compare the fields changed since the revision an edit was based on.
- **Reconnect:** a peer asks for everything after its last sequence number, or gets a full snapshot if the log has been trimmed that far.
- **Activity list:** who changed what and when.

The log holds field names, never values. When a variable becomes secret, its earlier plain value is removed from peers' cached copies.

### 1.3 What counts as one field in a merge

URL and query params are one field, because they mirror each other. Method, headers, body, auth, settings, each script, name and description are separate fields. Each variable is its own record. A document's body is one field.

### 1.4 When changes are sent

Peers see a change when it is **saved**, not on each keystroke. Until then they see "B is editing". This fits the unsaved-changes marker and avoids sending half-typed work.

### 1.5 One write path

```
Local UI ──IPC──┐
                ├─> service layer ─> SQLite + change_log ─> events ─> windows, peers
LAN peer ──WSS──┘   (role check, merge, revision)
```

Editing a project someone else owns uses the same calls, but the service sends the change to the owner and applies the result that comes back.

### 1.6 Stable internal ID

The display name lives in one constant. The app ID, data folder and keychain entry use a separate fixed ID, so renaming the app does not cut users off from their data or secrets.

## 2. Library check (23 December 2026)

| Library | Version | Notes |
| --- | --- | --- |
| Electron | 45.8.2 | Includes Node 24.24 and Chrome 156 |
| electron-vite / Vite | 6.0.0 / 8.4.5 | Declared compatible |
| electron-builder | 26.18.0 | |
| React | 19.3.1 | |
| TypeScript | **6.0.3** | Latest is 7.1.2, but typescript-eslint 8.77 supports only `<6.1.0` |
| Tailwind CSS / Radix | 4.3.5 / 1.9.1 | |
| Zustand / zod | 5.1.1 / 4.6.7 | |
| better-sqlite3 | 13.2.0 | Ships binaries for Mac (both chips) and Windows inside the package |
| monaco-editor | 0.58.0 | Used directly; the React wrapper loads from a CDN by default |
| undici / ws | 8.14.1 / 8.23.4 | undici needs Node 22.19 or later, which Electron 45 meets |
| bonjour-service | 1.4.4 | Last published July 2026 |
| quickjs-emscripten | 0.32.0 | Last published February 2026 |
| Vitest / Playwright | 5.1.2 / 1.66.1 | |

No library in your list needs replacing. Planned additions, each checked again when installed:

- `react-arborist` for the sidebar tree (drag and drop, keyboard, long lists)
- `react-resizable-panels` for the split view and `cmdk` for the command palette
- `tough-cookie` for cookie rules
- `@peculiar/x509` for creating each device's certificate
- `markdown-it` and `dompurify` for documents
- `yaml` and `papaparse` for OpenAPI and CSV files

## 3. Risks

| Risk | Plan |
| --- | --- |
| Electron 46 removes the sync `safeStorage` API | Use the async API from the start |
| better-sqlite3 loads in Electron without a rebuild on Mac, but is untested on Windows | The packaged launch test in Windows CI |
| Unsigned Mac builds may ask again for keychain or local network permission after each update, because macOS tracks apps by signature | Test in phase 4, by hand: automated tests never use the real keychain; document it; signing fixes it |
| Bonjour is blocked on many office networks | Invite code and manual IP are built in the same phase as discovery |
| GitHub's last Intel Mac runner is reported to end around August 2027 | Build both Mac versions on Apple Silicon; use the Intel runner only for a launch test |
| Monaco needs inline styles, which weakens a strict CSP | Allow inline styles only; scripts stay strict |
| A removed person could keep data they already received | The app deletes its cached copy, but a modified app might not. State this in the user guide |

## 4. Phases

### Phase 1: Foundation

- [x] `git init`, project setup, strict TypeScript, ESLint, Prettier, Vitest, Playwright
- [x] Confirm better-sqlite3 loads in Electron 45
- [x] Secure shell: sandbox, context isolation, strict CSP, blocked navigation and new windows, denied permissions, Electron fuses
- [x] Typed IPC: zod-checked calls and an event channel to every window
- [x] Database: migration runner, backup before migrating, crash-safe settings (WAL), integrity check on start
- [x] First migration: full data model with ID, timestamps, author and revision, plus `change_log` and `local_values`
- [x] Service layer with change events
- [x] `--profile=<name>`; one running copy per profile
- [x] Layout: icon rail, sidebar, tab area, status bar, showing only what works
- [x] Light, dark and system themes; saved window size; original icon
- [x] `docs/DECISIONS.md`
- [ ] CI on macOS and Windows: typecheck, lint, tests, launch test (written, but not run yet: needs a GitHub repository)

**Tests:** migrations, revision and log written together, database intact after the process is killed mid-write, renderer has no Node access.
**Try it:** create and rename a workspace, switch theme, restart, and see both kept.

### Phase 2: Core client

- [x] Projects, nested folders and requests: create, rename, duplicate, drag and drop, delete with undo, search
- [x] Tabs: unsaved marker, restore after restart with unsaved drafts
- [x] URL bar, all methods and custom ones; params synced with the URL; path variables
- [x] Headers with autocomplete, per-row toggle and bulk edit
- [x] Bodies: form-data with files, urlencoded, raw, binary, GraphQL
- [x] HTTP engine: send, cancel, timeout, redirects, TLS check, timing breakdown
- [x] Global settings: proxy, custom CA, client certificates (passphrases encrypted)
- [x] Response: pretty, raw, preview, images, search, headers, cookies, console
- [x] Responses over 5 MB streamed to a temp file with a partial preview; save to file; save as example
- [x] History: grouped by date, search, clear
- [x] Clear errors for DNS, refused, timeout and TLS, each with something to try
- [x] Command palette and shortcuts; split view below or side by side

**Tests:** URL and params sync; redirects, timeouts, uploads, 100 MB response, bad TLS, cancel; e2e create, send, restart.
**Try it:** send requests to a local server, open a very large response, cancel a slow one.

### Phase 3: Variables and auth

- [x] Environments, project and global variables; environment picker
- [x] Resolver with the full priority order, nested variables, loop detection and dynamic values
- [x] Highlighting, value on hover, undefined variables flagged
- [x] Secret variables: masked and encrypted
- [x] Auth: none, inherit, Basic, Bearer, API key
- [x] OAuth 2.0: client credentials, and authorization code with PKCE through the system browser
- [x] Cookie jar with a view to edit and delete cookies
- [x] Secrets hidden in the console and history

**Tests:** priority order, loops, undefined values, auth inheritance, OAuth against a local server, no plain-text secret in the database file.
**Try it:** switch environments and see the same request reach a different address.

### Phase 4: LAN sharing, view only

Shares projects. Single documents follow in phase 5, when documents exist.

- [x] Device identity: name on first launch, key and certificate created and encrypted
- [x] LAN off by default; TLS WebSocket host on a configurable port
- [x] Protocol: version check, zod schemas, size and rate limits, heartbeat
- [x] Discovery by Bonjour, invite code, or IP and port
- [x] Pairing: accept or decline, fingerprint comparison on both screens, pinning, block on change
- [x] Share dialog with a warning for likely secrets in URLs, headers, bodies, scripts and examples; checked again on later saves
- [x] Allow-list serializer; unfilled secrets shown as "add your own value"
- [x] "Shared with me", live updates, who is online and what they have open
- [x] Remove a person or stop sharing, effective immediately
- [x] Sending a shared request from the viewer's own computer
- [x] Network panel with firewall and permission help
- [x] `npm run dev:two`

**Tests:** two real app processes for joining by code and from the list, live updates and removal; two hosts in one process, over real TLS sockets, for the rest: join by each method, live update under one second, viewer edit rejected by the host, access removed, wrong or changed certificate, expired and reused code, oversized and malformed messages. All traffic is recorded and searched for planted secrets.
**Try it:** `npm run dev:two`, pair A and B, edit as A and watch B.

### Phase 5: LAN sharing, editing

- [x] Editor role with host checks on every change; role changes apply immediately
- [x] Merge by field; comparison with keep mine, keep theirs, save mine as copy
- [x] "B is editing" marker
- [x] Offline: read-only cached copy, clear marking, "Duplicate to my projects"
- [x] Unsaved work kept if access is removed or the host goes offline
- [x] Reconnect with backoff, fetching only missed changes; full snapshot when needed
- [x] Sleep and wake, Wi-Fi and IP changes, several network adapters
- [x] Activity list
- [x] Documents: Markdown editor, safe preview, links to requests; share one document
- [x] Sharing both ways at once; three or more people

**Tests:** merge cases, simultaneous edits, host restart, missed changes, edit after deletion, demotion during an edit, unsafe Markdown, three peers.
**Try it:** edit the same field as A and B and resolve the conflict; quit A and watch B go offline and recover.

### Phase 6: Import, export and docs

- [x] Import Postman v2.1 collections and environments, OpenAPI 3.x, cURL paste
- [x] Import report listing everything skipped or changed
- [x] Export Postman v2.1 and full project backup, without secrets by default and with a warning if included
- [x] Restore a project backup
- [x] Code for cURL, fetch, Axios, Python requests, Go and PHP
- [x] Generated API docs, exported as one HTML file

Imported scripts are kept and listed in the report as "not run until scripts are supported" until phase 7.

**Tests:** round trips, broken and very large files, quoting in generated code, no secrets in exports.
**Try it:** import one of your own Postman collections and send its requests.

### Phase 7: Scripts and runner

- [x] QuickJS in a worker with time and memory limits
- [x] `pm` subset, documented in `docs/SCRIPTING.md`; unsupported calls give a clear error
- [x] Pre-request and test scripts on projects, folders and requests; test results tab
- [x] Approval before running a script someone else wrote or changed, showing what changed
- [x] Runner: order, iterations, delay, CSV or JSON data, stop on failure, export results

**Tests:** endless loops, memory abuse, sandbox escape attempts, run order, variable priority, approval reset after a change.
**Try it:** run a folder with a CSV file and export the results.

### Phase 8: Release

- [x] `.dmg` for Apple Silicon and Intel, with local network entries in Info.plist
- [ ] NSIS `.exe` for x64, with firewall guidance _(built on a Mac, never run on Windows)_
- [ ] Installers built in GitHub Actions, each on its own OS, with a launch test _(workflow written, needs a GitHub repository to run)_
- [x] Optional signing and notarization through environment variables _(not tried with real certificates)_
- [x] Performance: startup, a project with 5,000 requests, memory
- [x] Accessibility: keyboard, screen reader, contrast
- [x] User guide, including the warnings shown for unsigned builds
- [ ] Full "Done means" check, including a real Mac and Windows pair
  - [x] A new user creates a project and sends a request with an environment variable
  - [x] A Postman v2.1 collection imports and its requests run _(test files, not a real export)_
  - [ ] A Mac and a Windows computer pair and both edit _(only tested between copies on one Mac)_
  - [x] Data survives a restart, and a crash does not corrupt the database
  - [x] No secret value leaves the computer through LAN sharing
  - [ ] All tests pass and both installers build in CI _(all tests pass on a Mac)_

## 5. Phase gate

1. Typecheck, lint, unit, integration and e2e tests pass.
2. The app is launched and the new features are used by hand.
3. The checklist is ticked and `DECISIONS.md` is updated.
4. Work is committed.
5. You get a summary and steps to try it.

## 6. Defaults I will use unless you object

1. **Invite codes** are made for one item and one role. Because A created the code, B joins without a second prompt and A is notified. Joining from the device list or by IP always asks A.
2. **Saving is explicit** for requests and documents, with drafts kept across restarts.
3. **Workspaces:** several are allowed, with a simple switcher. Sharing is per project or document, never a whole workspace.
4. **Environments** in a shared project are shared with it, without secret values.
5. **`ws` is used for LAN sharing only.** WebSocket requests are not in your feature list, so the client will not have them.
6. **Remote images** in previews and documents are blocked, since loading them would contact the internet without the user sending a request.
7. **Losing access** deletes B's cached copy but keeps B's unsaved edits as a copy.

## 7. What I need from you

- **By phase 1:** a GitHub repository, if you want CI to run. I can write and locally check the workflow without one, but not prove it passes.
- **By phase 4 or 5:** a Windows computer on the same Wi-Fi for real pairing tests. Two profiles on one Mac cannot test firewalls or Wi-Fi changes.
- **By phase 8, optional:** an Apple Developer ID and a Windows signing certificate.
