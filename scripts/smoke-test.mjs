// Starts the packaged app from dist/ and checks that it opens. Run after `npm run package`.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { APP_NAME } from '../src/shared/app.ts';

const candidates = [
  `dist/mac-arm64/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`,
  `dist/mac/${APP_NAME}.app/Contents/MacOS/${APP_NAME}`,
  `dist/win-unpacked/${APP_NAME}.exe`,
];
const app = candidates.find((path) => existsSync(path));
if (!app) throw new Error('No packaged app in dist/. Run `npm run package` first.');

// The archive starts with a list of its files as JSON, with the length of that text before it.
const resources = app.endsWith('.exe') ? 'resources' : '../Resources';
const archive = readFileSync(join(dirname(app), resources, 'app.asar'));
const { files } = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)));
const extra = Object.keys(files).filter(
  (name) => !['out', 'node_modules', 'package.json'].includes(name),
);
if (extra.length > 0) throw new Error(`The package holds files it should not: ${extra}`);

const result = spawnSync(app, ['--smoke-test'], { stdio: 'inherit', timeout: 60_000 });
if (result.error) throw result.error;
console.log(`${app} exited with ${result.status ?? result.signal}`);
process.exit(result.status ?? 1);
