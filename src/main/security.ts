import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { app, protocol, session } from 'electron';
import { UI_ORIGIN, UI_SCHEME } from '../shared/app.ts';

/** Set by electron-vite during development only. */
export const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const uiOrigin = devServerUrl ? new URL(devServerUrl).origin : UI_ORIGIN;

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  // Radix and Monaco set inline styles. Scripts stay strict.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  // Previewed responses are srcdoc frames, which need no source of their own.
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Must run before the app is ready. */
export function registerUiScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: UI_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** Resolves a UI address to a file in `root`, or undefined if it points anywhere else. */
export function resolveUiFile(root: string, url: string): string | undefined {
  let path: string;
  try {
    const parsed = new URL(url);
    if (parsed.host !== new URL(UI_ORIGIN).host) return undefined;
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return undefined;
  }
  const file = normalize(join(root, path === '/' ? 'index.html' : path));
  return file.startsWith(root + sep) ? file : undefined;
}

export function serveUi(root: string): void {
  protocol.handle(UI_SCHEME, async (request) => {
    const file = resolveUiFile(root, request.url);
    const type = file && contentTypes[extname(file)];
    if (!file || !type) return new Response('Not found', { status: 404 });
    try {
      return new Response(new Uint8Array(await readFile(file)), {
        headers: {
          'Content-Type': type,
          'Content-Security-Policy': contentSecurityPolicy,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

export function isUiUrl(url: string): boolean {
  try {
    const { protocol: scheme, host } = new URL(url);
    return `${scheme}//${host}` === uiOrigin;
  } catch {
    return false;
  }
}

/** Keeps the UI away from the internet, other pages, and device features. */
export function lockDownWebContents(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);

  const devSocket = devServerUrl && uiOrigin.replace(/^http/, 'ws');
  ses.webRequest.onBeforeRequest(({ url }, callback) => {
    const allowed =
      isUiUrl(url) ||
      /^(data|blob|devtools):/.test(url) ||
      Boolean(devSocket && url.startsWith(`${devSocket}/`));
    callback({ cancel: !allowed });
  });

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => {
      // A page reloading itself also counts as navigation.
      if (!isUiUrl(event.url) || event.url !== contents.getURL()) event.preventDefault();
    });
    // Links and forms in a previewed response must not leave the preview.
    contents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame) event.preventDefault();
    });
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}
