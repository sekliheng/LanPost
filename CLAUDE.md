# TreePost

Local-first desktop API client (macOS, Windows, Linux) with direct computer-to-computer sharing on the local network. No cloud, account, login or telemetry. It was called LanPost until 0.3.0; the repository, app ID and data folder still are.

- Phases and progress: `docs/PLAN.md`
- Choices and reasons: `docs/DECISIONS.md`
- WebSocket, Socket.IO and MQTT: `docs/PLAN-REALTIME.md`
- What scripts can do: `docs/SCRIPTING.md`
- For users: `docs/USER_GUIDE.md` (keep it true when features change)
- Installers and signing: `docs/RELEASING.md`

## How we work

- One phase at a time, in the order of `docs/PLAN.md`. Do not start the next phase until the user says OK.
- End of a phase: typecheck, lint and tests pass; launch the app and confirm it works; tick the checklist; commit; give a short summary and steps to try it.
- Finish features fully. No fake data, dead buttons or TODO handlers. Work for a later phase stays out of the UI until then.
- Before adding a main library, check its current stable version and docs. Do not rely on memory.
- Unclear and expensive to change later: ask. Otherwise take the simplest option and record it in `docs/DECISIONS.md`.
- Use an original look, name and icon. Never copy Postman's logo, brand assets or text.

## Stack

Electron, electron-vite, electron-builder · React, TypeScript (strict), Tailwind CSS, Radix, Zustand · better-sqlite3 · Monaco (bundled) · undici, ws, bonjour-service · quickjs-emscripten, chai · zod · yaml · Vitest, Playwright

Pinned for a reason:

- **TypeScript 6.0.x, not 7.** typescript-eslint supports `<6.1.0`. Recheck before upgrading.
- **Monaco is used directly, not through `@monaco-editor/react`.** That wrapper's loader fetches Monaco from a CDN by default.

## Commands

Keep this list true as scripts change.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the app with hot reload |
| `npm run dev -- -- --profile=<name>` | Run with a separate data folder |
| `npm run dev:two` | Run users A and B side by side |
| `npm run dev:servers` | Local servers to try WebSocket, Socket.IO and MQTT requests against |
| `npm run typecheck` | Type-check main, preload, renderer and shared |
| `npm run lint` | ESLint and Prettier check |
| `npm test` | Vitest unit and integration tests |
| `npm run test:e2e` | Playwright against the built app |
| `npm run build` | Production bundles |
| `npm run package` then `npm run test:package` | Unpacked app, then a check of its files, and that it starts and connects |
| `npm run dist` then `npm run test:installer` | Installers for the current OS, then a check that they install, start and connect |

## Layout

```
src/main/       Electron main: db/, services/, http/, realtime/, lan/, transfer/, scripts/, ipc/
src/preload/    The typed bridge, nothing else
src/renderer/   React UI
src/shared/     Types, zod schemas, pure logic, app constants
tests/          integration/, e2e/, servers/, fixtures/ (unit tests sit beside their source)
docs/
```

## Architecture rules

**Process boundaries**
- Main owns the database, HTTP, LAN networking and file access. API requests never run in the renderer.
- Renderer is UI only: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP. It reaches main only through the preload API.
- Never expose `ipcRenderer` or a generic `invoke(channel)` to the renderer. Each IPC call has a named method and zod schemas for input and output.
- `src/shared` imports nothing from Electron, Node or React.

**Data**
- Every data change goes through the service layer in `src/main/services`, for both the local UI and LAN peers. IPC and LAN handlers never write SQL.
- A service call checks permission, applies the change, bumps `revision`, writes the change log in the same transaction, then emits a change event. Windows and peers update only from those events.
- Every record has `id` (UUID), `createdAt`, `updatedAt`, `updatedBy`, `revision`.
- Migrations are numbered and append-only. Never edit one that has been released.
- better-sqlite3 transactions are synchronous. Do async work, such as encryption, before opening one.

**Private data**
- Secret values, tokens, passwords and local file paths live only in the `local_values` table, never in the record itself. Records hold a reference. This keeps them out of anything that is synced, exported or logged.
- Encrypt secrets with the **async** `safeStorage` API; the sync one is removed in Electron 46. If encryption is unavailable, refuse to save and say so. Never fall back to plain text.
- Outgoing LAN data is built by one allow-list serializer in main. Adding a field to a record does not send it to peers until it is added there, with a test.
- Never write secret values to logs, error messages or the change log.

**LAN**
- The owner's computer is the source of truth. Enforce roles there, in the service layer. UI checks are only for convenience.
- Treat all peer data as hostile: validate with zod, cap size and rate, sanitize rendered Markdown and HTML.
- Both sides authenticate with pinned certificates. Never accept a changed certificate automatically.
- Never lose an edit silently: every rejected or conflicting edit reaches the user.

**Network and untrusted content**
- The app makes no internet connection except requests the user sends, and the update check when the user clicks it. No CDN, remote fonts or automatic update checks.
- HTML previews and Markdown must not load remote content, images included.
- User scripts run only in QuickJS, in a worker, with time and memory limits. Never `eval`, `new Function` or Node's `vm`.

## Conventions

- Strict TypeScript. No `any`; use `unknown` and parse with zod at boundaries. Derive types from schemas with `z.infer`.
- Zustand holds UI state only. Persisted data comes from main.
- Names shown to users come from `APP_NAME` in `src/shared/app.ts`. The internal app ID, data folder and keychain name are separate constants that must not change when the name does, or users lose access to their data.
- Errors shown to users say what went wrong and what to try.
- Every control works by keyboard and has an accessible name.
- Tests use local servers and temporary folders, never the internet, the real data folder or the real keychain (`--use-mock-keychain`).
- A bug fix comes with a test that fails without it.
