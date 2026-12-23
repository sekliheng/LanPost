// Checks what is in a packaged app, that it starts, and that it can connect with each protocol. Run after `npm run package`.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME } from '../src/shared/app.ts';
import { createMqttBroker } from '../tests/servers/mqtt.ts';
import { createSocketIOServer } from '../tests/servers/socketio.ts';
import { createWebSocketServer } from '../tests/servers/websocket.ts';

/** Runs servers on this computer, and gives the app one address for each protocol. */
async function withServers(use) {
  const [web, v4, v2] = [
    createWebSocketServer(),
    createSocketIOServer('v4'),
    createSocketIOServer('v2'),
  ];
  const mqtt = await createMqttBroker();
  const listen = async (server) => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `127.0.0.1:${server.address().port}`;
  };
  const io4 = await listen(v4.server);
  try {
    return await use([
      `websocket=ws://${await listen(web)}/echo`,
      `socketio:v4=http://${io4}`,
      `socketio:v3=http://${io4}`,
      `socketio:v2=http://${await listen(v2.server)}`,
      `mqtt=mqtt://${await listen(mqtt.server)}`,
      `mqtt=ws://${await listen(mqtt.web)}/mqtt`,
    ]);
  } finally {
    v4.io.close();
    v2.io.close();
    web.close();
    web.closeAllConnections();
    await mqtt.close();
  }
}

const resourcesOf = (app) =>
  join(dirname(app), process.platform === 'darwin' ? '../Resources' : 'resources');

/** `app` is the program itself, inside the app on macOS. */
export async function checkApp(app, folder = resourcesOf(app)) {
  // The archive starts with a list of its files as JSON, with the length of that text before it.
  const archive = readFileSync(join(folder, 'app.asar'));
  const { files } = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)));
  const extra = Object.keys(files).filter(
    (name) => !['out', 'node_modules', 'package.json'].includes(name),
  );
  if (extra.length > 0) throw new Error(`The package holds files it should not: ${extra}`);

  const [code, signal] = await withServers((targets) => {
    const args = ['--smoke-test', ...targets.map((target) => `--try=${target}`)];
    return once(spawn(app, args, { stdio: 'inherit', timeout: 400_000 }), 'exit');
  });
  console.log(`${app} exited with ${code ?? signal}`);
  if (code !== 0) throw new Error('The app did not start, or could not connect.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mac = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
  const app =
    process.platform === 'win32'
      ? `dist/win-unpacked/${APP_NAME}.exe`
      : process.platform === 'linux'
        ? 'dist/linux-unpacked/lanpost'
        : `dist/${mac}/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`;
  if (!existsSync(app)) throw new Error('No packaged app in dist/. Run `npm run package` first.');
  await checkApp(app);
}
