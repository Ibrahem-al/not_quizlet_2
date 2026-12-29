import { app, BrowserWindow, net, protocol, shell } from 'electron';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isDev = !app.isPackaged;

const DEV_ORIGIN = 'http://localhost:5173';
const DIST_DIR = path.join(__dirname, '../dist');

// The built app uses absolute paths (/assets/...) and real URLs for its pages.
// Neither works from file://, so production serves dist/ from its own origin.
const APP_SCHEME = 'app';
const APP_ORIGIN = `${APP_SCHEME}://studyflow`;
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

function serveApp() {
  protocol.handle(APP_SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(DIST_DIR, decodeURIComponent(pathname)));
    const isFile = file.startsWith(DIST_DIR + path.sep) && path.extname(file) !== '';
    // Anything that is not a file is a page inside the app.
    const response = await net.fetch(
      pathToFileURL(isFile ? file : path.join(DIST_DIR, 'index.html')).toString(),
    );
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', buildCsp());
    return new Response(response.body, { status: response.status, headers });
  });
}

/** Allow exactly the inline scripts in index.html (saved theme and text size). */
function inlineScriptHashes() {
  const html = readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`)
    .join(' ');
}

/** Links on cards can come from strangers: never hand file: or app links to the system. */
function openExternal(url) {
  if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
}

// Restrictive Content-Security-Policy for renderer content. In dev, Vite's HMR
// needs inline/eval scripts and a websocket connection to the dev server.
function buildCsp() {
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : `script-src 'self' 'wasm-unsafe-eval' ${inlineScriptHashes()}`;
  const connectSrc = isDev
    ? `connect-src 'self' ${DEV_ORIGIN} ws://localhost:5173 https: wss:`
    : "connect-src 'self' https: wss:";

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    connectSrc,
    "media-src 'self' blob: data:",
    "worker-src 'self' blob:",
  ].join('; ');
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // In production serveApp() sets the CSP; the dev server needs it injected.
  if (isDev) {
    mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [buildCsp()],
        },
      });
    });
  }

  mainWindow.loadURL(isDev ? DEV_ORIGIN : `${APP_ORIGIN}/`);

  // Open new-window requests (window.open, target="_blank") in the system
  // browser instead of spawning an in-app privileged BrowserWindow.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  // Block navigation away from the app origin; send off-origin links to the
  // system browser rather than navigating the privileged renderer to them.
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    let allowed = false;
    try {
      const parsed = new URL(navigationUrl);
      allowed = isDev
        ? parsed.origin === DEV_ORIGIN
        : parsed.protocol === `${APP_SCHEME}:` && parsed.host === 'studyflow';
    } catch {
      allowed = false;
    }
    if (!allowed) {
      event.preventDefault();
      openExternal(navigationUrl);
    }
  });

  // Clear the reference when the window is closed so the macOS `activate`
  // guard (`if (mainWindow === null)`) can recreate it.
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (isDev) {
    mainWindow.webContents.openDevTools();
  }
}

app.on('ready', () => {
  if (!isDev) serveApp();
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});
