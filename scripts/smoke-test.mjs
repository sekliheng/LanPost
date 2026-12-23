// Starts the packaged app from dist/ and checks that it opens. Run after `npm run package`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { APP_NAME } from '../src/shared/app.ts';

const candidates = [
  `dist/mac-arm64/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`,
  `dist/mac/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`,
  `dist/win-unpacked/${APP_NAME}.exe`,
];
const app = candidates.find((path) => existsSync(path));
if (!app) throw new Error('No packaged app in dist/. Run `npm run package` first.');

const result = spawnSync(app, ['--smoke-test'], { stdio: 'inherit', timeout: 60_000 });
if (result.error) throw result.error;
console.log(`${app} exited with ${result.status ?? result.signal}`);
process.exit(result.status ?? 1);
