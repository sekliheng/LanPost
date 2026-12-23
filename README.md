<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/shared/assets/logo-dark-background.svg" />
    <img src="src/shared/assets/logo-light-background.svg" alt="TreePost" width="360" />
  </picture>
</h1>

An API client for HTTP, WebSocket, Socket.IO and MQTT, for macOS, Windows and Linux, that keeps everything on your computer. No account, no cloud, no telemetry. People on the same local network can share projects directly, from computer to computer, and see each other's changes live.

TreePost was called LanPost before. The address of this page still is.

- [Download](https://github.com/sekliheng/LanPost/releases/latest) for macOS, Windows or Linux
- [User guide](docs/USER_GUIDE.md): installing, first request, sharing, problems
- [Scripting](docs/SCRIPTING.md): what scripts and tests can do
- [Building and signing installers](docs/RELEASING.md)

## Development

Needs Node 22.19 or later.

```bash
npm ci
npm run dev
```

`npm run dev:two` starts two separate users side by side, for trying out sharing. `npm run dev:servers` starts local servers for WebSocket, Socket.IO and MQTT. All commands and rules are in [CLAUDE.md](CLAUDE.md), and technical choices in [docs/DECISIONS.md](docs/DECISIONS.md).

## Contributors

- [Sek Liheng](https://github.com/sekliheng): creator and maintainer

Found a bug or have an idea? [Open an issue](https://github.com/sekliheng/LanPost/issues). Pull requests are welcome: `npm run typecheck`, `npm run lint`, `npm test` and `npm run test:e2e` should pass.
