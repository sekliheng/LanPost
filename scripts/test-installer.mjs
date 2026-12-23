// Installs from dist/ into a temporary folder, checks that the app starts, and removes it again.
// Run after `npm run dist`. On a Mac, `x64` as argument tests the Intel version.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { APP_NAME } from '../src/shared/app.ts';
import { checkApp } from './smoke-test.mjs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const isWindows = process.platform === 'win32';
const arch = isWindows ? 'x64' : (process.argv[2] ?? process.arch);
const name = `${APP_NAME}-${version}-${isWindows ? 'win' : 'mac'}-${arch}`;
const installer = resolve('dist', `${name}.${isWindows ? 'exe' : 'dmg'}`);
if (!existsSync(installer)) throw new Error(`${installer} is missing. Run \`npm run dist\` first.`);

const folder = mkdtempSync(join(tmpdir(), 'lanpost-installer-'));
const run = (program, args) => execFileSync(program, args, { stdio: 'inherit' });
try {
  if (isWindows) testWindows();
  else testMac();
  console.log(`${name} works`);
} finally {
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}

function testMac() {
  const disk = join(folder, 'disk');
  run('hdiutil', ['attach', installer, '-nobrowse', '-readonly', '-quiet', '-mountpoint', disk]);
  const app = join(folder, `${APP_NAME}.app`);
  try {
    if (!existsSync(join(disk, 'Applications'))) throw new Error('No link to Applications.');
    cpSync(join(disk, `${APP_NAME}.app`), app, { recursive: true, verbatimSymlinks: true });
  } finally {
    run('hdiutil', ['detach', disk, '-quiet', '-force']);
  }
  run('codesign', ['--verify', '--deep', '--strict', app]);
  const plist = join(app, 'Contents', 'Info.plist');
  for (const key of ['NSLocalNetworkUsageDescription', 'NSBonjourServices']) {
    run('plutil', ['-extract', key, 'xml1', '-o', '/dev/null', plist]);
  }
  checkApp(join(app, 'Contents', 'MacOS', APP_NAME));
}

function testWindows() {
  const target = join(folder, 'app');
  // The installer wants the folder last and without quotes.
  run(installer, ['/S', `/D=${target}`]);
  checkApp(join(target, `${APP_NAME}.exe`));
  run(join(target, `Uninstall ${APP_NAME}.exe`), ['/S', `_?=${target}`]);
  if (existsSync(join(target, `${APP_NAME}.exe`))) throw new Error('The app was not removed.');
}
