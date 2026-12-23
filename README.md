# LanPost

An API client for HTTP, WebSocket, Socket.IO and MQTT, for macOS, Windows and Linux, that keeps everything on your computer. No account, no cloud, no telemetry. People on the same local network can share projects directly, from computer to computer, and see each other's changes live.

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
