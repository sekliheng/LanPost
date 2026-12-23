# WebSocket, Socket.IO and MQTT

Status: approved. **Phases 1 and 2 are done.** Phases 3 and 4 follow without a stop in between, as you asked.

**Before the change** (commit `3a5577d`, on a Mac): typecheck and lint pass, 300 unit and integration tests pass with 1 skipped (Windows only), and 38 end-to-end tests pass.

## 1. Where your prompt and the code differ

1. **Sharing is part of every phase, not only phase 4.** The app builds all shared data in one place that must handle every request type. If it did not, a colleague's app would show a WebSocket request as an empty GET request. So phase 1 raises the sharing protocol, and each phase adds its type's fields and secret filtering. Phase 4 adds the full two-person tests and the finishing touches.
2. **Older apps are blocked with a message.** Version 0.1.0 cannot show "Update the app to open this item" for single items. It does refuse a different protocol version cleanly and says which side has to update. Everyone who shares needs the new version, even for projects with only HTTP requests.
3. **The database backup before a migration exists already.** The app copies the database to `backups` before every migration. I will add a test with a real database from version 0.1.0.
4. **Conflicts are found per field, not per row.** If two people change the list of saved messages at the same time, they compare the two lists, as with headers today.
5. **An earlier decision is reversed.** Decision 4 said the client has no WebSocket requests.

## 2. What I tested first

In a scratch folder, against local servers:

| Question                                                                  | Result                                                                                                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Can all protocols use the app's own code for TLS, certificates and proxy? | Yes. `ws`, all three Socket.IO clients and MQTT.js accept a connection that we open                                                                                      |
| Do the three Socket.IO clients work side by side?                         | Yes, with acknowledgements, binary data and "all events". v2 needs `forceNode`, or it silently uses Node's own WebSocket and ignores our certificates, proxy and headers |
| Can a version mismatch be recognized?                                     | Yes. v4 to a v2 server and v2 to a v4 server fail in ways that can be told apart                                                                                         |
| Does Aedes support MQTT 5.0?                                              | Enough. Version 2.2 handles properties, reason codes and expiry. Shared subscriptions are missing                                                                        |
| Do the libraries run bundled in Electron 45?                              | They all load. The bundle grows by about 1.3 MB before minifying                                                                                                         |
| Can MQTT.js keep up?                                                      | Yes. 20,000 messages took 0.2 seconds, without the UI                                                                                                                    |

**Known weakness:** the v2 and v3 clients are no longer maintained. Overrides for `ws` and `socket.io-parser` remove the high-severity findings. A moderate one stays, in `parseuri`: a specially made address can make it slow. It only reads the address of the request, but that can come from a colleague, so the app will limit and check the address first.

npm 10 also crashes in its audit step after `npm install` with these packages. The install itself completes, and `npm ci`, which CI uses, works.

## 3. Design

### Data

`requests` gets four columns. HTTP fields stay as they are, so HTTP code hardly changes.

| Column       | Content                                                                          |
| ------------ | -------------------------------------------------------------------------------- |
| `type`       | `http`, `websocket`, `socketio` or `mqtt`. Cannot change after a request is made |
| `connection` | Settings of that type, checked by its own zod schema. Empty for HTTP             |
| `listeners`  | MQTT subscriptions or named Socket.IO events                                     |
| `messages`   | Saved messages                                                                   |

URL, params, path variables, headers, auth and description are shared by all types. Separate columns mean that one person can add a subscription while another edits a message, without a conflict.

**Migration 006** adds these columns with `http` as the type, does the same for drafts in open tabs and for history, and adds the type to `history`. It only adds columns and fields; nothing is rebuilt or removed. An older app refuses to open the new database and says so, as it does today.

### Connections

```
renderer ── typed IPC ──> ConnectionManager ──> adapter: websocket | socketio | mqtt
         <── batches ───  state, log, retries        └─> openConnection (TLS, CA, client
                                                          certificate, proxy: as for HTTP)
```

- **One connection per tab.** It survives switching tabs. Closing the tab asks first. Quitting closes all, waiting at most 2 seconds.
- **Switching workspace** also asks, then disconnects, because tabs belong to a workspace.
- **Retries belong to the manager**, not to the libraries, so all three behave the same: off by default, waiting 1 to 30 seconds, 10 attempts unless changed. They stop after a refused login, an untrusted certificate or an input error.
- **Variables** are filled in when connecting, for settings, and when sending, for messages. Secrets are masked in the timeline's system events and in history, as in the console today.

### Message log

- The main process keeps the full messages; the window only gets previews, in batches every 50 ms. Opening, copying or saving a message fetches the rest.
- It keeps the newest 10,000 messages (configurable) **and at most 200 MB per connection**, since 10,000 large messages could fill the memory. It says how many were dropped.
- Text search runs in the main process, so it covers whole messages and not only previews.
- The list only draws the rows in view.
- History has one entry per connection: address, time, duration and result. Its copy of the request leaves out saved messages and the last will.

### Auth and secrets

| Field                                                       | On this computer                                                                                              | Sent to others                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| WebSocket and Socket.IO auth                                | The existing auth types, inheritance included                                                                 | As today: never typed passwords                           |
| MQTT user name and password                                 | The existing Basic auth. It does not inherit, so a project's HTTP password never goes to a broker by accident | User name only                                            |
| Socket.IO `auth` payload                                    | Encrypted as a whole if it holds any typed value. Kept as normal text if it only holds `{{variables}}`        | Its structure and variables, with typed values left empty |
| MQTT client ID                                              | Empty means automatic: made from this device and request, and stable                                          | Only an ID that the user typed, after a warning           |
| Headers, params, last will, user properties, saved messages | Normal text, as headers are today                                                                             | Sent, after the existing warning about likely secrets     |
| Message files                                               | The path stays in `local_values`                                                                              | File name only                                            |

### Smaller choices

- **MQTT over `mqtt://` and `mqtts://` connects directly**, without the proxy, because proxies are made for web traffic. `ws://` and `wss://` do use it. The screen says so.
- **`Cmd+T` still makes an HTTP request.** The **+** button gets a menu with the four types, and so does **New request** in the sidebar menu.
- **Backups** get version 2 only if they hold a new type, so other backups still open in 0.1.0.
- **Postman export, code generation and the runner** skip the new types and say so. The runner lists them as skipped.
- **A viewer can connect and send**, as they can send HTTP requests today.

### Changed while building phase 1

- **`type` is read from `connection`** by the database, instead of being stored a second time, so the two can never disagree.
- **`listeners` comes with phase 2**, in a migration of its own, because WebSocket has nothing to put there.
- **The timeline has no list library.** Its rows all have the same height, so drawing only those in view takes a few lines, and removed messages do not move what the user is reading.
- **The handshake timeout and TLS check use the settings that HTTP requests have.**

### Changed while building phase 2

- **The sharing protocol is now version 5**, because phase 1 cannot read Socket.IO requests. Phase 3 raises it again.
- **Params are sent once per name**, and names that Socket.IO uses itself are refused, because its clients keep params as an object.

## 4. Libraries

| Library                                                    | Version                   | Use           |
| ---------------------------------------------------------- | ------------------------- | ------------- |
| `ws`                                                       | 8.23.4, installed already | WebSocket     |
| `socket.io-client`                                         | 4.8.4                     | Socket.IO v4  |
| `socket.io-client-v3`, `socket.io-client-v2` (npm aliases) | 3.1.3, 2.5.0              | Older servers |
| `mqtt`                                                     | 5.18.1                    | MQTT          |
| `socket.io` 4.8.4 and 2.5.1, `aedes` 2.2.0                 | tests only                | Local servers |

Aedes covers the MQTT 5.0 tests everywhere. CI on macOS also runs a short set against Mosquitto, as a check with a second broker. Locally it is skipped, with a message, if Mosquitto is not installed. It is not installed here.

## 5. Files

**New**

- `src/shared/realtime/`: schemas per type, topic filters, close and reason codes, message formats
- `src/main/realtime/`: `manager.ts`, `log.ts`, `websocket.ts`, `socketio.ts`, `mqtt.ts`, `adapter.ts`, `payload.ts`
- `src/main/db/migrations/006-realtime.ts`
- `src/renderer/src/components/realtime/`: tab, timeline, message details, composer, settings per type
- `src/renderer/src/stores/connections.ts`
- `tests/servers/` and `scripts/dev-servers.mjs`, for tests and `npm run dev:servers`
- `tests/fixtures/`: a database made by version 0.1.0

**Changed**

- `src/shared/`: `requests`, `records`, `edits`, `merge`, `history`, `tabs`, `ipc`, `settings`, `findSecrets`, and `transfer/` (backup, Postman export, HTML docs)
- `src/main/services/`: `library`, `history`, `tabs`, `localValues` (which secrets are still used), `sharedProjects` (secret search and IDs)
- `src/main/lan/`: `protocol` (version 4) and `serialize`
- `src/main/http/`: `connect` (always tunnel for WebSocket), `prepare`, `runner`
- `src/main/index.ts`, `src/main/ipc/`, `src/preload/`
- `src/renderer/`: sidebar tree, tabs, history, command palette, dialogs, runner, comparison of conflicts
- `package.json`, the CI workflow, the smoke test, and the docs

## 6. Phases

Each ends with typecheck, lint, all tests, trying the feature in the app, a commit, and steps for you. I then wait for your OK.

### Phase 1: Foundation and WebSocket

- [x] Migration 006, tested on a database made by version 0.1.0
- [x] Request types in the data, sidebar, tabs, search and history, with a menu to choose one
- [x] Sharing protocol 4, with the WebSocket fields in the serializer and in the secret search
- [x] Backup, Postman export, code generation and runner handle or skip the type, and say so
- [x] Connection manager: states, retries, closing a tab, switching workspace, quitting
- [x] Message log: views, search, filters, pause, clear, export, limits
- [x] Composer: text, JSON and binary, files, saved messages
- [x] WebSocket: handshake details, subprotocols, auth, TLS, proxy, ping, close codes, failed handshakes
- [x] 1,000 messages per second for one minute stays smooth
- [x] `npm run dev:servers`

### Phase 2: Socket.IO

- [x] Clients v4, v3 and v2, and a hint when the version looks wrong
- [x] Namespace, path, transports, `auth` payload and its secret rules
- [x] Sending events with several arguments, and acknowledgements linked to their message
- [x] All events by default, plus a list of named events
- [x] Socket ID, transport, upgrades, and clear `connect_error` messages
- [x] Sharing, secret search and backup for its fields

### Phase 3: MQTT

- [ ] Versions 3.1.1 and 5.0 over all four address types
- [ ] Client ID, session, keep alive and last will
- [ ] Subscriptions that change while connected, with the granted QoS and refusals
- [ ] Publishing with QoS and retain, showing confirmation
- [ ] 5.0 properties and reason codes in plain words
- [ ] Warnings for `#` and for a fixed client ID in a shared project
- [ ] Sharing, secret search and backup for its fields

### Phase 4: Integration

- [ ] Two-person tests for each type: sync, viewer refused, conflict, presence, activity, both on one broker
- [ ] A recording of everything sent, to prove that no secret, path or log leaves the computer
- [ ] Backup and restore of all types, and the generated API docs
- [ ] Message rate and memory measured again for all three, and the accessibility check for the new screens
- [ ] User guide and other docs
- [ ] The packaged app connects with all three protocols, in the installer test on each system

## 7. What I cannot check here

- **Windows, and two real computers.** The installer test in GitHub Actions covers Windows, but I cannot see its results, because the repository is private.
- **Mosquitto**, until it is installed here or the workflow runs.
- **Real services** such as AWS IoT or HiveMQ. Tests only use local servers.
