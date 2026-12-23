# Decisions

Newest last. Each entry says what was chosen and why.

## Agreed with the plan (23 December 2026)

1. **Shared and local values.** A variable has a shared value and an optional local one. Secrets, script writes and file paths are always local, in `local_values`. This keeps private data out of synced records.
2. **Changes are sent when saved**, not on each keystroke.
3. **Invite codes** cover one item and one role and join without a second prompt. Joining from the device list or by IP always asks the owner.
4. **`ws` is for LAN sharing only.** The client has no WebSocket requests. _Changed later: see 101._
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

## Phase 2

21. **Every request opens a new connection.** Timings are then complete and comparable, at the cost of a little speed.
22. **The timeout is the longest silence, not the total time**, so large downloads are not cut off.
23. **An empty path variable stops the send** with a message, because the resulting address would be a different one.
24. **JSON is indented without parsing it**, so large numbers, duplicate keys and key order stay as the server sent them. HTML is only coloured, not reformatted.
25. **File bodies hold a file ID and name.** The path is in `local_values`. A copy on another computer shows the file as not found until one is chosen there.
26. **The system's proxy is used by default.** SOCKS proxies are not supported.
27. **History keeps the newest 5,000 requests per workspace** and lists 500; search covers all of them. It stores requests, not response bodies.
28. **Examples hold up to 5 MB.** Larger responses can be saved to a file.
29. **Undo restores exactly what one delete removed.** Deleted records are not purged yet.
30. **Folders and requests share one order**, so they can be mixed freely.
31. **Development runs use their own data folder and keychain entry** (`lanpost-dev`), so they cannot touch the data of an installed copy.
32. **All Monaco features are loaded at start.** Its JSON support loads them later anyway, and features added after the first editor fail.
33. **Test windows open without taking the focus.** Otherwise anything typed on the computer during a test run ends up in the test.
34. **The tree also works by keyboard:** F2 renames, Shift+F10 opens the menu, Alt+Up and Alt+Down change the order. Moving into another folder needs the mouse for now.

## Phase 3

35. **Auth fields store either variable references or an ID, never typed text.** The schema rejects anything else. The typed secret is encrypted in `local_values` under that ID.
36. **Editing a saved password creates a new ID**, so the saved request keeps its old password until the edit is saved. IDs that nothing uses are removed when the app starts.
37. **An undefined variable stops the send**, except in the body, where `{{…}}` may be meant for the server and is sent as it is. The editor still marks it.
38. **Making a variable secret takes its value out of the record; making it public again keeps the value on this computer.** Only the user can put it back in the shared value. Backups made before a migration can still hold the old plain value.
39. **`secure_delete` is on**, so SQLite overwrites removed values instead of leaving them in the file.
40. **Secrets are masked in main**, before the console and history see them, also in their encoded forms. Response bodies are not masked: they show what the server sent.
41. **A header typed by the user wins over the auth settings**, and a typed Cookie header replaces saved cookies.
42. **Auth headers and cookies are not sent on when a redirect leads to another server.** The other server only gets its own cookies.
43. **Cookies belong to a workspace** and follow browser rules (`tough-cookie`). Session cookies stay until deleted, because the app has no browser session to end.
44. **OAuth tokens are kept per server, client and scope**, so requests with the same settings share one and each environment can have its own. They are not in the record.
45. **OAuth sign-in returns to a fixed address on this computer** (`http://127.0.0.1:53210/callback` by default), because most servers want it registered. The app listens there only during the sign-in and checks `state`.
46. **An unsaved request uses the project in view**, or the only project. The environment menu can change this.
47. **Variables, and the auth of projects and folders, save as you type.** Requests still save on request.

## Phase 4

48. **Shared projects are stored in the same tables as our own**, marked with the host's device ID. `RecordStore` refuses every local write to them, so no feature can change one by accident.
49. **Host and peer compare revision and change time per item**, not a log. A reconnecting peer gets only what differs, also if the owner went back to a backup.
50. **IDs of secrets and files are remapped per sender.** Otherwise someone could send a request that names one of our own secrets or files and have us send it. OAuth tokens are kept apart for the same reason.
51. **A peer may only name projects that are new or came from them**, so they cannot write into our own project or someone else's.
52. **Global variables apply to shared requests**, because the person sending sees the request. They are never sent to peers. Someone who shares a request can still refer to a global name, so the value reaches the server in that request's URL.
53. **`Set-Cookie` values in examples are blanked** before sharing.
54. **An invite code holds IPv4 addresses, port, fingerprint and a one-time token** for one project. Tokens are kept in memory as hashes, so restarting the app cancels open codes.
55. **Default port 47321.** If it is taken, one of the next nine is used and shown.
56. **Joining also needs LAN sharing to be on.** One switch decides whether the app uses the local network at all.
57. **The whole fingerprint is shown for comparison**, not a shortened one that could be forged more easily.
58. **A changed certificate blocks the connection until the user removes the device and pairs again.** Nothing is sent to the other device before its certificate is checked.
59. **A request to join appears as a card that never takes the focus**, so nobody is let in by a key press meant for something else.
60. **Shared projects appear in the workspace that was open when joining.** A workspace that holds some cannot be deleted before leaving them.
61. **Values that look secret are held back in shared projects** until the user decides. The check knows common names and token formats, so it can miss a secret. Scripts are checked from phase 7, when they exist.
62. **In development, discovery also runs on 127.0.0.1**, so two profiles on one computer find each other. Installed copies use the normal network only.
63. **Unsigned macOS builds:** macOS ties local-network and keychain permission to the app's signature, so it may ask again after an update. This has to be checked by hand, because tests never use the real keychain.

## Phase 5

64. **Every change inside a project is one of a fixed set of edits** (`src/shared/edits.ts`). The local window and people on the network use the same ones, and the owner's computer checks the role again for each edit.
65. **An edit names the revision it started from.** The change log shows which fields others changed since. Different fields merge; the same field is refused and the user compares both versions. URL, params and path variables count as one field. Nobody is in conflict with their own earlier edit.
66. **Unsaved edits take in what others save**, part by part, while the tab is open or when it is opened again. Conflicts are worked out from the saved edits and their base, so they survive a restart.
67. **A document's text is one field.** Two people who change the same document get a comparison, not a merge line by line.
68. **Conflicts in variables, names and auth have to be answered**, because these fields save as you type and have no draft to go back to. In requests and documents the answer can wait.
69. **A document can be shared without its project.** If its project is shared with the same person too, the project's role counts. Links to requests do not work for someone who only has the document.
70. **Editors can change where a request goes.** If the owner then sends it, the owner's secrets go to that address. The share dialog says so. Editors never receive the secrets themselves.
71. **Only the owner can delete, move or share what they share.** Editors can rename it and change everything inside.
72. **While the owner is offline, their project is read-only.** Edits already typed stay in their tab and can be saved later or as a copy. Edits are never queued, so nobody believes something is saved when it is not.
73. **The activity list is read from the change log**, and shows people only what happened since the item was shared with them. It names fields, never values.
74. **Network changes are noticed by comparing addresses every 3 seconds** and on wake. Discovery then restarts on every adapter, and connections that no longer answer are replaced.
75. **Markdown is made safe twice:** `markdown-it` runs without HTML, and DOMPurify only lets plain formatting through. Images are never loaded. Web links show their full address and ask before the browser opens.

## Phase 6

76. **Every import and export goes through one project tree** (`src/shared/transfer/tree.ts`). A format only has to be turned into that tree or made from it. The converters are our own, so everything they cannot keep goes in the report. Only YAML uses a library, `yaml`.
77. **Files are read in a worker**, with limits on size (100 MB), time and memory. Nothing is saved until the user has seen the report and confirms. An import is then saved whole or not at all.
78. **Secrets travel beside the tree, never in it.** An export has none unless the user ticks the box, and never has file paths. Restoring always makes a new project, with new IDs for everything.
79. **Imported scripts are stored but not in the records**, so they are not shared over the network. They are kept when a project is duplicated or exported. Nothing runs them until phase 7. _Changed in phase 7: see 87._
80. **A Postman environment goes in a project the user chooses.** Postman globals become global variables; a name that is already in use is added turned off.
81. **cURL: redirects are followed even without `-L`**, as in every new request here. A command without a password or token gets "No auth", so it does not inherit one. Pasting in the URL field fills an empty tab, and otherwise opens a new one.
82. **Generated code has variables filled in, but secrets by name** (`{{token}}`), unless the user asks for them.
83. **API docs are one HTML file without scripts** that loads nothing. They never contain secrets. In the app, the frame may be reached by the app (`allow-same-origin`) so that links in the page work; scripts and forms in it stay blocked.
84. **The package holds only the built app.** `npm run test:package` fails if anything else gets in. Until phase 6, source code and docs were packed by mistake.

## Phase 7

85. **Each script gets a fresh QuickJS engine, in a worker** that lasts for one send or run. Only JSON text goes in and out, and what comes out is checked with zod. An engine that had to be stopped is thrown away whole, because it cannot always tidy up.
86. **Assertions are Chai's `expect`**, loaded inside the sandbox. Everything else in `pm` is our own. Unknown names give an error rather than `undefined`, so an imported script never passes by accident.
87. **Scripts are normal fields of projects, folders and requests.** They are shared, merged and logged like other fields. The LAN protocol is now version 3, so both computers need this version.
88. **Approval is for the exact text of a script, on this computer.** Text typed here is trusted; text from a file or another person is not, and stays so after a local edit until it is approved. The import dialog can trust a whole file.
89. **What scripts save stays local.** An existing variable gets a value on this computer. A new name is kept beside the project, not in it, and encrypted if it looks secret. Global variables are local already, so scripts create real ones.
90. **Pre-request scripts see the request before variables are filled in**, and not the auth headers. Test scripts see what was sent.
91. **Project and folder scripts save as you type.** In a shared project, one that seems to hold a secret waits until the user agrees.
92. **A run belongs to its tab.** Closing the tab, or changing workspace, stops it and forgets the results. Runs are not in the history, and response bodies are not kept.
93. **A run reads its requests and scripts once, at the start**, so edits made meanwhile do not change it halfway. The limit is 50,000 requests.

## Phase 8

94. **Both Mac versions are built on Apple Silicon.** The database library ships ready-made files for each system, so nothing has to be compiled. CI starts the Intel one on an Intel Mac.
95. **The Windows installer is for one user**, so it needs no administrator. Removing the app keeps the data.
96. **A version tag puts the installers on a GitHub release**, once they have been installed and started in CI. Runs without a tag only attach them to the run. The app itself never looks for updates. Signing and notarization turn on when their variables are set. Neither has been tried, as that needs paid certificates.
97. **On Windows, the app reads the firewall rules** through PowerShell, a few seconds after sharing is turned on, and explains what to change. It never changes them itself. If they cannot be read, only the general help is shown.
98. **The code editor loads when it is first shown.** On an M-series Mac with 8 GB this cut the start from 0.8 to 0.6 seconds, and from 1.3 to 0.8 seconds with 5,000 requests.
99. **The time limit of a script starts when the script does**, not while the engine loads, or slow computers would stop scripts that did nothing wrong.
100.  **Accessibility is checked by axe-core** on the main screens in both themes, against WCAG 2.2 AA. "Move to…" does by keyboard what dragging does. The close buttons on tabs are for the mouse only, as a tab list may hold nothing but tabs; Delete does the same.

## WebSocket, Socket.IO and MQTT, phase 1

The plan is in `docs/PLAN-REALTIME.md`.

101. **A request has a type, which never changes.** `connection` holds the type and its settings. The `type` column is worked out from it by the database, so they cannot disagree.
102. **Connections belong to tabs and live in main.** Closing the tab ends them, after a question. So does changing workspace. They go on while the window is loaded again.
103. **The app opens the socket itself**, with the same code as for HTTP, and hands it to the library. So certificates, proxies and error messages are the same. Behind a proxy, `ws://` always uses a tunnel, as browsers do.
104. **Trying again is done by the app, not by a library.** It is off at first, waits from 1 to 30 seconds, and stops after a refused login, an untrusted certificate or a mistake in the settings. The count starts again once a connection has lasted 10 seconds.
105. **The message log is only in memory**, with 10,000 messages or 200 MB per connection. Main has the messages and the window has one-line previews, sent every 50 ms. Sent messages that used a secret variable are stored with the secret hidden. Received messages are shown as they came.
106. **LAN protocol 4.** An app that does not know the new types is refused and told to update, because it would show them as empty GET requests.
107. **A backup only says version 2 if it holds a new type**, so all others still open in 0.1.0.
108. **JSON messages are checked after variables are filled in**, and not sent if they are wrong. Text sends anything.

## WebSocket, Socket.IO and MQTT, phase 2

109. **Socket.IO clients get an HTTP agent of ours.** It opens connections with the same code as for HTTP, keeps cookies during the handshake, and remembers the real error and the server's answer, which the clients do not pass on.
110. **The client is version 4 at first.** Versions 3 and 2 are no longer maintained and load only when chosen. A moderate finding stays in `parseuri`, so the origin of the address may have 300 characters at most.
111. **The path of the address is the namespace**, as in Socket.IO itself, unless the settings name one. Naming two different ones is an error.
112. **Any typed value makes the whole `auth` payload a secret.** It is encrypted in `local_values`; the record, peers and files only get keys and variables.
113. **A list of events filters what is shown.** The server sends everything anyway. The choice applies at once.
114. **The app never answers a request for an acknowledgement**, and marks such events with "asks for a reply".
115. **A refusal by the server is final**, also with **Reconnect** on. So is a server that disconnects the client, as in Socket.IO itself.
116. **A single empty JSON argument means no data.** With several, an empty one is an error.

## WebSocket, Socket.IO and MQTT, phase 3

117. **MQTT.js gets a line that is already open**, from the same code as for HTTP. Reconnecting, timeouts and subscribing again are done by the app, as for the other types.
118. **`mqtt://` and `mqtts://` never use the proxy**, and the settings say so. Proxies are made for web traffic. `ws://` and `wss://` use it.
119. **The automatic client ID comes from the device and the request.** It stays the same, so sessions can go on, is 20 characters long, and is neither stored nor shared.
120. **MQTT never uses the auth of its project**, so that an HTTP password does not go to a broker. Only a user name and password can be chosen.
121. **Each subscription is sent on its own**, so that one refusal says which topic it is about. Another QoS means unsubscribing first. A topic applies when the field is left or Enter is pressed, not with each letter.
122. **A subscription to everything stays off until the user agrees**, once for each until the app is closed. A `#` that comes from a variable is not noticed.
123. **An empty MQTT message is allowed**, also as JSON, because it is how a retained message is removed.
124. **A message shows "confirmed" in its own line.** Changed lines are sent to the window again under the same number.
125. **When another client takes over the ID, the app does not reconnect**, or the two would push each other out forever. Version 3.1.1 does not tell the reason, so there the attempts end at the chosen limit.
126. **The last will is left out of the history**, like messages.
127. **Tests use Aedes, also for 5.0.** CI on macOS runs the shared part against Mosquitto too. Without Mosquitto installed those tests are skipped with a message.

## WebSocket, Socket.IO and MQTT, phase 4

128. **The packaged app is tested by connecting.** With `--smoke-test`, `--try=` names test servers, and the app sends a message to each and waits for it to come back. The libraries load only when used, so starting the app alone would not notice a missing one. `--try` does nothing without `--smoke-test`.
129. **The wire test records every message between two copies of the app**, for each type, while both are connected and have sent messages. No secret, path, client ID or message content may be in it.

## Linux

130. **Linux gets an AppImage for x64**, with runtime 1.0.3 of electron-builder. It needs no FUSE 2 library, which new systems no longer have. The builder calls it a beta, but its default always turns off Chromium's sandbox. With 1.0.3, that only happens where the system blocks user namespaces, such as Ubuntu 24.04. The user guide says so.
131. **Without a keyring, Linux counts as having no encryption.** Chromium would use a fixed key that is the same everywhere, so secrets are refused instead.
132. **The screen tests do not run on Linux.** CI runs the unit and integration tests there, and starts the AppImage and lets it connect.

## Updates

133. **The app looks for updates only when someone clicks Check for updates.** It asks GitHub for the newest release of `REPOSITORY`, with the user's proxy and certificates, and sends only its name and version. It never checks by itself.
134. **It opens the download page instead of installing the update.** Installing by itself needs signed builds on macOS, and a downloaded program would have to be verified.

## Tests on GitHub

135. **`test:e2e` loads Electron once before the tests.** Electron downloads its program when it is first used. Two tests that start together would both do that, and one would find it half unpacked.
136. **Quitting always ends in `app.exit`**, even if saying goodbye or cleaning up fails. Otherwise the app would go on running without a window. In the screen tests, an app that does not quit within 15 seconds fails its test. On macOS, what it was doing is then kept with the results.
137. **Tests use windows that are never shown**, so they do not disturb whoever uses the computer. Chromium still draws them, so pictures and speed measurements work. On Windows it draws hidden ones too slowly for tests, so there they are shown, without taking the focus.

## Name and look

138. **The app is called TreePost, and was LanPost until 0.3.0.** Only what people see changed. The app ID, data folder, keychain entry, network service, backup format and generated MQTT client IDs keep the old name, so data, permissions, broker sessions and sharing with 0.2.0 and 0.3.0 go on working. The repository was renamed too. GitHub forwards its old address, which older versions use to look for updates, so no other repository may take that name.
139. **The logo files are in `src/shared/assets`,** because both the window and the exported docs use them. The window shows them only through `Logo.tsx`. App icons are in `build`. The icon rail has no logo, since it would move the buttons.
140. **Colors have one list, `src/shared/colors.ts`,** because the editors, the window background, the exported docs and the sign-in page cannot read the window's CSS. `index.css` holds the same values, and a test compares the two, checks contrast and finds raw colors elsewhere. Tailwind's own colors are switched off.
141. **Errors and the brand share a red, so an error always has an icon and words.** Variables are marked in blue for the same reason. Teal marks all three real-time types; their letters tell them apart.
142. **Only a confirmation has a solid red delete button,** which names what is deleted, and Cancel has the focus there. Deletes that can be undone still happen at once.
