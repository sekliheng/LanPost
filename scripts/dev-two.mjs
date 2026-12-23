// Runs two copies of the app side by side, each with its own data, to try LAN sharing.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const extra = process.argv.slice(2);
const children = [];

function stop(code) {
  for (const child of children) child.kill();
  process.exit(code);
}

function run(name, command, args, env, onText) {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (text) => {
      process.stdout.write(text.replace(/^(?=.)/gm, `[${name}] `));
      onText?.(text);
    });
  }
  // Closing either window ends both.
  child.on('exit', (code) => stop(code ?? 0));
  children.push(child);
}

const vite = fileURLToPath(
  new URL('../node_modules/electron-vite/bin/electron-vite.js', import.meta.url),
);
let output = '';
let isSecondRunning = false;
run(
  'A',
  process.execPath,
  [vite, 'dev', '--', '--profile=user-a', ...extra],
  process.env,
  (text) => {
    output += text;
    // eslint-disable-next-line no-control-regex -- Vite colors its output.
    const plain = output.replace(/\u001b\[[\d;]*m/g, '');
    const url = /https?:\/\/localhost:\d+/.exec(plain)?.[0];
    // The second copy uses the code that the first one has just built.
    if (isSecondRunning || !url || !/start(ing)? electron app/i.test(plain)) return;
    isSecondRunning = true;
    const env = { ...process.env, ELECTRON_RENDERER_URL: url, NODE_ENV: 'development' };
    run('B', require('electron'), ['.', '--profile=user-b', ...extra], env);
  },
);

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
