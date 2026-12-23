# Building and signing installers

`npm run dist` builds the installers for the system it runs on, in `dist/`:

| System  | Files                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------- |
| macOS   | `TreePost-<version>-mac-arm64.dmg` (Apple Silicon) and `TreePost-<version>-mac-x64.dmg` (Intel) |
| Windows | `TreePost-<version>-win-x64.exe`                                                                |

On Linux it makes `TreePost-<version>-linux-x86_64.AppImage`. This file can also be built on a Mac, but not started there: `npx electron-builder --config electron-builder.config.mjs --linux --publish never` after `npm run build`.

Then `npm run test:installer` installs from there into a temporary folder, starts the app, lets it connect to local WebSocket, Socket.IO and MQTT servers, and removes it. On a Mac, `npm run test:installer -- x64` tests the Intel version. Under Rosetta the first start can take over a minute.

Quit a running TreePost before testing the Windows installer: it installs over an existing copy for the same user, and the test removes it afterwards.

## On GitHub

The **Installers** workflow runs when a tag such as `v1.0.0` is pushed, or by hand from the Actions page. It builds on macOS, Windows and Linux, then installs, starts and connects with the result on Apple Silicon, Intel, Windows and Linux. The installers are attached to the run for 30 days. For a tag, they are also put on a GitHub release, but only if all of those tests pass. Anyone who can see the repository can download them there.

## New version

1. Change `version` in `package.json` with `npm version <version> --no-git-tag-version`, and commit.
2. Tag that commit `v<version>` and push the tag.
3. When the workflow is done, the installers are on the **Releases** page of the repository.

People who share with each other need versions with the same sharing protocol (`PROTOCOL` in `src/main/lan/protocol.ts`). If it changed, say in the release notes that everyone has to update.

## Signing

Without certificates the installers work, but people see the warnings described in the [user guide](USER_GUIDE.md#install). Signing is turned on by environment variables alone:

| Variable                                                   | Purpose                                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `CSC_LINK`                                                 | The certificate: a path to a `.p12` or `.pfx` file, or its content in base64     |
| `CSC_KEY_PASSWORD`                                         | Its password                                                                     |
| `CSC_NAME`                                                 | macOS only, instead of the two above: the name of a certificate in your keychain |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | macOS only: also have Apple notarize the app                                     |

macOS needs a **Developer ID Application** certificate. Notarization can also use `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.

On GitHub, add these as repository secrets: `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. Any that are missing are skipped.

Signing has not been tried yet, because it needs paid certificates. Check the first signed build with:

```bash
spctl --assess --type execute --verbose /Applications/TreePost.app
```

Going from unsigned to signed builds changes the identity of the app. macOS then asks again for access to the keychain and the local network.
