# TreePost user guide

Everything you make stays on your computer. TreePost goes online only when you send a request, sign in with OAuth or check for updates, and to people on your local network if you turn sharing on. On Windows and Linux, use Ctrl where this guide says Cmd.

[Install](#install) · [First request](#first-request) · [Variables](#variables) · [Sign-in and cookies](#sign-in-and-cookies) · [Import and export](#import-and-export) · [Scripts and runs](#scripts-and-runs) · [Share](#share-on-your-local-network) · [Problems](#problems) · [Keyboard](#keyboard) · [Your data](#your-data)

## Install

### macOS 13 or later

1. Open the `.dmg` file: `arm64` for Apple Silicon, `x64` for Intel. **About This Mac** in the Apple menu tells which one you have.
2. Drag TreePost to **Applications** and open it from there.

If the build is not signed, macOS says that it could not check the app for malware. Only go on if you trust where the file came from:

1. Close the message.
2. Open **System Settings**, **Privacy & Security**, and scroll down to **Security**.
3. Choose **Open Anyway** next to TreePost, and confirm.

macOS may later ask for access to:

- **The keychain**, when you first save a secret. TreePost keeps the key there that encrypts your secrets. Choose **Always Allow**.
- **Your local network**, when you turn sharing on. Without it, others cannot be found.

After an update of an unsigned build, macOS may ask for both again.

### Windows 10 or 11, 64-bit

Run the `.exe` file. It installs for your own account and needs no administrator.

If the build is not signed, Windows may show **Windows protected your PC**. If you trust where the file came from, choose **More info**, then **Run anyway**. Smart App Control, on some Windows 11 computers, blocks unsigned apps without that choice. You then need a signed build.

When you turn sharing on, the Windows Firewall asks whether TreePost may use your networks. Choose **Allow**, or others cannot connect to you. This can need an administrator. See [Problems](#problems) if you declined.

### Linux, 64-bit

The `.AppImage` file runs on most systems without installing. Make it executable, then start it:

```bash
chmod +x TreePost-*.AppImage
./TreePost-*.AppImage
```

- **Secrets** need GNOME Keyring or KWallet. Without one, TreePost refuses to save passwords and secret variables, and sharing cannot be turned on. If you have GNOME Keyring but another desktop, start the app with `--password-store=gnome-libsecret`.
- **Sandbox:** Chromium's extra sandbox needs a Linux feature that some systems block, among them Ubuntu 24.04 and later. The app then starts without that layer. Only allow it if you trust the servers you send requests to, or give the file an AppArmor profile that allows `userns`.
- **Firewall:** if one is on, allow the TCP port shown under **Network**, and UDP port 5353 for finding devices.

### Updates

Choose **Check for updates** in **Settings**, under **About**. TreePost asks GitHub for the newest version and can open its download page. Install it over the old one; your data stays. Up to version 0.3.0, the app was called LanPost. On a Mac, delete the old LanPost from **Applications** after installing TreePost. On Linux, delete the old file. TreePost never checks by itself.

## First request

1. Enter the name that others will see if you share something. It is not an account.
2. Choose **Create a project**.
3. Press **Cmd+T**, type an address such as `localhost:3000/users`, and press **Cmd+Enter**.
4. Press **Cmd+S** to save the request in your project.

The response shows the status, time and size, with tabs for the body, headers and cookies. **Cmd+J** opens the console, which shows exactly what was sent. If a request fails, TreePost says why and what to try.

- **Path variables:** write `/users/:id`, and `id` appears under **Params**.
- **Tabs:** unsaved changes are marked, and are still there after a restart.
- **Certificates and proxy:** set in **Settings**. Checking a server's certificate can be turned off for one request, under its own **Settings** tab.
- **Order:** drag items in the sidebar, or right-click and choose **Move to…**.

## WebSocket

Choose **WebSocket** from the **+** beside the tabs, or **New WebSocket request** in the menu of a project or folder. Enter an address that starts with `ws://` or `wss://` and press **Connect**.

- **Messages:** write text, JSON or binary data (Base64, hex or a file) and press Cmd/Ctrl+Enter. **Save message…** keeps it with the request, to send again with one click. Variables are filled in when you send.
- **The list** shows what was sent and received, and what happened to the connection. Choose a line to see all of it. "Connected" holds the answer of the server with its headers. You can search, filter, pause, clear and export the list.
- **Limits:** the list keeps the newest 10,000 messages, or up to 200 MB. Change the number in Settings. Messages are gone when you close the tab; the history only keeps the address, time and result.
- **Settings tab:** subprotocols, timeout, largest message, ping, and **Reconnect**, which is off at first.
- **Disconnect** says goodbye with code 1000. The arrow beside it lets you choose a code and reason.

## Socket.IO

Choose **Socket.IO** the same way, and enter the address of the server, such as `http://localhost:3000`. A plain WebSocket request cannot talk to a Socket.IO server.

- **Message:** enter the name of the event. Its arguments can each be text, JSON or binary data. Turn on **Acknowledgement** to see the server's answer; open it and choose **Show the message** to see what it belongs to.
- **Events:** all events are shown at first. Turn that off to show only those you list.
- **Auth payload**, under **Auth**: JSON that the server may ask for. If you type values in it, all of it is encrypted. Others you share with only see its structure, and fill in their own.
- **Settings:** the namespace, handshake path, transports and **Client version**. Version 4 also works with servers of version 3. A server of version 2 needs version 2, and TreePost says so if it notices.

## MQTT

Choose **MQTT** the same way, and enter the address of the broker, such as `mqtt://localhost:1883`. `mqtts://`, `ws://` and `wss://` work too. Without a port, TreePost uses the usual one.

- **Subscriptions:** add the topics you want to see. A `+` stands for one level, and a `#` at the end for everything below it. Each line shows what the broker allowed. Changes apply at once while you are connected. TreePost asks before it subscribes to `#` alone, because a busy broker can send more than your computer can handle.
- **Message:** enter a topic, choose the QoS, and turn on **Retain** if the broker should keep the message for those who subscribe later. An empty message with **Retain** removes the one it keeps. With QoS 1 and 2, the list shows **confirmed** once the broker has it.
- **Properties**, for version 5.0: content type, response topic, correlation data, expiry and your own.
- **Auth:** a user name and password for the broker. The auth of the project is not used here.
- **Last will:** a message that the broker sends to others if your connection is lost.
- **Settings:** version 5.0 or 3.1.1, the client ID, and how the session is kept. Leave the client ID empty unless the broker needs a certain one: a broker disconnects the first client when a second one uses the same ID.

The proxy in the settings is used for `ws://` and `wss://` only.

## Open connections

A connection stays open while you use other tabs. In a shared project, others get the request with its saved messages, events and subscriptions. Each person connects from their own computer, and nobody sees your messages. For files, others only see the name.

The runner, Postman export and **Show as code** are for HTTP requests only.

## Variables

Write `{{name}}` in an address, param, header, body or auth field. Hover over it to see its value. Names that are not defined are flagged.

1. Open **Environments** on the left and add one, such as "Local".
2. Add a variable `base` with the value `http://localhost:3000`.
3. Pick the environment at the top right, and use `{{base}}/users` as the address.

If a name exists in several places, the first of these wins: script, data file, environment, project, global. `{{$guid}}`, `{{$timestamp}}` and `{{$randomInt}}` give a new value each time.

**Secrets:** click the lock next to a variable. Its value is then encrypted, hidden on screen, and never shared.

## Sign-in and cookies

Set **Auth** on a request, or right-click a project or folder to set it for everything inside. TreePost supports Basic, Bearer, API key and OAuth 2.0. OAuth sign-in opens your normal browser.

Cookies from responses are kept and sent back. **Cookies** in the bar at the bottom lists them.

## Import and export

The import button next to **+** reads Postman collections (v2.1) and environments, OpenAPI 3 files and TreePost backups. Before anything is saved, you see what cannot be imported. A cURL command can be pasted into the address field.

Right-click a project for **Export…** and **API docs**. A backup file holds a whole project. Marked secrets are left out unless you ask for them, but a token typed straight into an address, header or body is exported as it is.

**<>** next to **Save** shows a request as code.

## Scripts and runs

Scripts can change a request before it is sent and test the response. See [Scripting](SCRIPTING.md). A script from someone else is shown to you before it first runs. Only allow scripts you understand: they can read your variables, secrets included, and change where a request goes.

Right-click a project or folder and choose **Run…** to send its requests in order, repeatedly if you like, with values from a CSV or JSON file.

## Share on your local network

Everyone needs a version of TreePost that knows the same kinds of requests. If one is too old, both sides are told who has to update.

Both people turn on **Share on the local network** under **Network**.

**With an invite code** (works on most networks):

1. Right-click a project or document and choose **Share on local network…**.
2. Choose a role. A **Viewer** can read and send requests. An **Editor** can also change things.
3. Create an invite code and send it to the other person. It works once, for 10 minutes.
4. They paste it under **Network**. The project appears under **Shared with me**.

**From the list or by address:** the other person picks your device under **Network**, or enters your address. Both of you then see two fingerprints. Compare them, for example by phone, and only go on if they match. You then choose what to share.

Good to know:

- **Saved changes** appear on the other screen within about a second. Before that, others see that you are editing.
- **The same thing changed twice:** you see both versions and choose. Nothing is overwritten silently.
- **The owner is offline:** you keep a copy you can read and duplicate, but not change.
- **Never sent:** secret values, cookies, history, global variables and files. Others see the names of secret variables and enter their own values. TreePost warns about text that looks like a secret, but cannot find every one.
- **Editors need your trust:** they can change where a request goes, and your own secrets go there when you send it.
- **Stop at any time:** right-click and choose **Sharing…** to change a role or remove someone. The project then disappears from their app, except for copies they made.

## Problems

**Others cannot find me.** Many office networks block discovery. Use an invite code, or your address, shown under **Network**.

**Others cannot connect.**

- Both computers must be on the same network. Guest Wi-Fi often keeps devices apart, and a VPN can get in the way.
- **macOS:** turn TreePost on in **System Settings**, **Privacy & Security**, **Local Network**. If the firewall is on, also allow it under **Network**, **Firewall**, **Options**.
- **Windows:** open **Windows Security**, **Firewall & network protection**, **Allow an app through firewall**, choose **Change settings**, and tick **Private** for TreePost. Your network must also be set to **Private**, in its properties under **Settings**, **Network & internet**.
- A managed firewall must allow incoming TCP connections on the port shown under **Network**.

**"The certificate has changed."** The other device has a new identity, or something is pretending to be it. Ask the person. If they reset their device, remove them under **People you trust** and pair again.

**Different versions.** Both people need versions that can talk to each other. Update the older one.

**A connection is refused or closes at once.** The message above the list says why, and the last lines of the list hold the answer of the server.

- **WebSocket:** check the path, the auth and the subprotocols.
- **Socket.IO:** try another **Client version** under **Settings**. The path of the address is the namespace, not the handshake path.
- **MQTT:** check the port, usually 1883 for `mqtt://` and 8883 for `mqtts://`, then the user name and password. If it stops as soon as someone else connects, two clients use the same client ID.

**Secrets cannot be read.** This happens after moving your data to another computer or resetting the keychain. Enter them again.

## Keyboard

| Keys                             | Action                    |
| -------------------------------- | ------------------------- |
| Cmd+K                            | Search everything         |
| Cmd+T, Cmd+W                     | New tab, close tab        |
| Ctrl+Tab, Ctrl+Shift+Tab         | Next tab, previous tab    |
| Cmd+Enter, Cmd+S                 | Send, save                |
| Cmd+J                            | Console                   |
| Cmd+,                            | Settings                  |
| In the sidebar: F2, Shift+F10    | Rename, open the menu     |
| In the sidebar: Alt+Up, Alt+Down | Move among its neighbours |
| On a tab: Delete                 | Close it                  |

## Your data

| System  | Folder                                  |
| ------- | --------------------------------------- |
| macOS   | `~/Library/Application Support/lanpost` |
| Windows | `%APPDATA%\lanpost`                     |
| Linux   | `~/.config/lanpost`                     |

- **Backups:** the `backups` folder inside holds earlier copies of the database. If the database is damaged, TreePost offers to go back to one and keeps the damaged file.
- **To another computer:** export each project as a backup file. Secrets are tied to this computer, so a copied folder would lose them.
- **Removing the app** leaves this folder in place. Delete it yourself to remove everything.
