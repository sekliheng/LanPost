// Checks what is in a packaged app, and that it starts. Run after `npm run package`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME } from '../src/shared/app.ts';

/** `app` is the program itself, inside the app on macOS. */
export function checkApp(app) {
  // The archive starts with a list of its files as JSON, with the length of that text before it.
  const resources = app.endsWith('.exe') ? 'resources' : '../Resources';
  const archive = readFileSync(join(dirname(app), resources, 'app.asar'));
  const { files } = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)));
  const extra = Object.keys(files).filter(
    (name) => !['out', 'node_modules', 'package.json'].includes(name),
  );
  if (extra.length > 0) throw new Error(`The package holds files it should not: ${extra}`);

  const result = spawnSync(app, ['--smoke-test'], { stdio: 'inherit', timeout: 120_000 });
  if (result.error) throw result.error;
  console.log(`${app} exited with ${result.status ?? result.signal}`);
  if (result.status !== 0) throw new Error('The app did not start.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mac = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
  const app =
    process.platform === 'win32'
      ? `dist/win-unpacked/${APP_NAME}.exe`
      : `dist/${mac}/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`;
  if (!existsSync(app)) throw new Error('No packaged app in dist/. Run `npm run package` first.');
  checkApp(app);
}
