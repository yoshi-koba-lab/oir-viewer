'use strict';
/**
 * Electron shell for OIR Viewer.
 *
 * The Python backend already serves the built frontend and picks its own free
 * port, so the shell's whole job is: start that process, learn which port it
 * chose, point a window at it, and make sure it dies when the app does.
 *
 * Port discovery is by parsing the backend's startup line rather than guessing,
 * because the port is chosen at runtime (8765 is often taken on this machine).
 */
const { app, BrowserWindow, shell, dialog, ipcMain, Menu } = require('electron');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { findCopies, trashCopies } = require('./managedCopies');

const isDev = !app.isPackaged;
/** Give the JVM + Bio-Formats a generous window on a cold start. */
const BACKEND_TIMEOUT_MS = 120_000;
/**
 * Chromium may retain index.html after the packaged backend exits, then serve
 * that stale document when a newer app happens to reuse the same loopback
 * port.  Keep the origin stable (so localStorage/view settings survive) while
 * giving every desktop launch a distinct HTTP cache key.
 */
const FRONTEND_LAUNCH_NONCE = randomUUID();

let backend = null;
let backendPort = 0;
let mainWindow = null;
let backendLog = '';
let logStream = null;

/**
 * Where the backend's output goes. A packaged GUI app on Windows has no console
 * attached, so writing to process.stdout put every Python traceback nowhere —
 * the app could fail and leave no evidence at all. One file per launch, the last
 * ten kept, reachable from the Help menu.
 */
function openLogFile() {
  try {
    const dir = path.join(app.getPath('home'), '.oir-viewer', 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('backend-')).sort();
    for (const old of files.slice(0, Math.max(0, files.length - 9))) {
      try { fs.rmSync(path.join(dir, old)); } catch { /* a locked old log is not worth failing over */ }
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(dir, `backend-${stamp}.log`);
    logStream = fs.createWriteStream(file, { flags: 'a' });
    logStream.write(`OIR Viewer ${app.getVersion()} on ${process.platform} ${process.arch}\n`);
    logStream.write(`started ${new Date().toISOString()}\n\n`);
    return file;
  } catch {
    // Logging must never be the reason the app fails to start.
    return null;
  }
}

function logDir() {
  return path.join(app.getPath('home'), '.oir-viewer', 'logs');
}

/** Where the packaged Python backend lives, or how to run it from source. */
function backendCommand() {
  if (isDev) {
    const script = path.join(__dirname, '..', 'backend', 'main.py');
    return { cmd: process.env.OIR_PYTHON || 'python3', args: [script, '--no-webview'], cwd: path.dirname(script) };
  }
  const exe = process.platform === 'win32' ? 'oir-viewer-backend.exe' : 'oir-viewer-backend';
  const dir = path.join(process.resourcesPath, 'backend');
  return { cmd: path.join(dir, exe), args: [], cwd: dir };
}

function startBackend() {
  return new Promise((resolve, reject) => {
    openLogFile();
    const { cmd, args, cwd } = backendCommand();
    if (!isDev && !fs.existsSync(cmd)) {
      reject(new Error(`Backend executable not found:\n${cmd}`));
      return;
    }

    backend = spawn(cmd, args, {
      cwd,
      // A packaged build must never fall back to a system Java or a download.
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Backend did not report a port within ${BACKEND_TIMEOUT_MS / 1000}s.\n\n${backendLog.slice(-2000)}`));
    }, BACKEND_TIMEOUT_MS);

    const scan = (chunk) => {
      const text = chunk.toString('utf8');
      backendLog += text;
      // A packaged Windows app has no console behind process.stdout, and a
      // write to a closed pipe there throws rather than being dropped.
      try { process.stdout.write(`[backend] ${text}`); } catch { /* no console */ }
      if (logStream) logStream.write(text);
      // Match the accumulated output, not this chunk: a pipe can split the
      // startup line, and then the port is never seen and the app waits out
      // its whole timeout with a backend that is up and serving.
      const m = backendLog.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    backend.stdout.on('data', scan);
    backend.stderr.on('data', scan); // uvicorn logs to stderr

    backend.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    backend.on('exit', (code, signal) => {
      const asked = backend === null; // stopBackend() lets go of it first
      backend = null;
      if (settled) {
        if (!asked) void offerRestart(signal || `code ${code}`);
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Backend exited with code ${code}.\n\n${backendLog.slice(-2000)}`));
    });
  });
}

/** The backend is gone, and with it every open image. The window alone can do nothing. */
async function offerRestart(reason) {
  if (!mainWindow) return;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'error',
    message: '画像を読み込む内部プログラムが停止しました',
    detail: '再起動すると、もう一度画像を開けます。表示の設定は残っています。\n'
      + '保存の途中だった場合は、もう一度保存してください。\n\n'
      + `原因の記録は、再起動後に「ヘルプ → ログフォルダを開く」で見られます（${reason}）。`,
    buttons: ['再起動', '終了'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) app.relaunch();
  app.quit();
}

function stopBackend() {
  if (!backend) return;
  const proc = backend;
  backend = null;
  try {
    if (process.platform === 'win32') {
      // SIGTERM does not reliably reach a Windows child; ask the OS to end the tree.
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* already gone */ } }, 3000);
    }
  } catch { /* nothing useful to do while quitting */ }
}

/**
 * Wait until the server actually answers on `port`.
 *
 * The backend prints its port before uvicorn binds the socket, so loading the
 * URL the moment that line appears races the listener and lands on
 * ERR_CONNECTION_REFUSED. Probe instead of trusting log order.
 */
function waitForServer(port, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(
        { host: '127.0.0.1', port, path: '/api/images', timeout: 2000 },
        (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) resolve();
          else retry();
        },
      );
      req.on('error', retry);
      req.on('timeout', () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() > deadline) reject(new Error(`Server on port ${port} never became ready.`));
      else setTimeout(attempt, 250);
    };
    attempt();
  });
}

/**
 * Extensions the viewer can open. No leading dot: that is the shape Electron's
 * dialog filters take on every platform.
 *
 * The last filter matters as much as the first. Large .oir datasets can be split
 * into `<name>.oir` plus companions literally named `<name>_00001`,
 * `_00002` — no extension at all. A user who needs to see one of those (to
 * confirm it is there, or to pick a file in a folder full of them) cannot with
 * an extension filter applied, so "すべてのファイル" has to be reachable.
 */
const IMAGE_EXTENSIONS = ['oir', 'oib', 'oif', 'tif', 'tiff', 'nd2', 'lif', 'czi'];

/**
 * The picker is the main process's job: the packaged backend has no way to show
 * one (see preload.js), and Electron's is the real native dialog.
 *
 * Passing the window makes it a sheet on macOS and, on Windows, keeps it from
 * opening behind the app — a modeless dialog there can end up behind its own
 * parent or on another monitor.
 */
function registerDialogHandlers() {
  ipcMain.handle('dialog:chooseFiles', async () => {
    const parent = BrowserWindow.getFocusedWindow() || mainWindow;
    if (!parent || parent.isDestroyed()) return { paths: [], cancelled: true };
    const r = await dialog.showOpenDialog(parent, {
      title: '画像ファイルを選択',
      // openFile and openDirectory together do not work on Windows, so this
      // stays files-only; the folder picker below is a separate call.
      properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
      filters: [
        { name: '画像ファイル', extensions: IMAGE_EXTENSIONS },
        { name: 'すべてのファイル', extensions: ['*'] },
      ],
    });
    return { paths: r.canceled ? [] : r.filePaths, cancelled: r.canceled };
  });

  ipcMain.handle('dialog:chooseFolder', async () => {
    const parent = BrowserWindow.getFocusedWindow() || mainWindow;
    if (!parent || parent.isDestroyed()) return { path: null, cancelled: true };
    const r = await dialog.showOpenDialog(parent, {
      title: '保存先フォルダを選択',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    });
    return {
      path: r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0],
      cancelled: r.canceled,
    };
  });
}

/** Ask the page to carry out a menu item. */
function tellPage(command) {
  if (mainWindow) mainWindow.webContents.send('menu:command', command);
}

/** Where the images open right now are stored. */
function openImagePaths() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: backendPort, path: '/api/images', timeout: 5000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body).map((image) => image.source_path));
        } catch (error) { reject(error); }
      });
    }).on('error', reject).on('timeout', function abort() { this.destroy(new Error('timeout')); });
  });
}

/** Help menu: move the copies earlier versions made of dropped images to the trash. */
async function tidyCopies() {
  const root = path.join(app.getPath('home'), '.oir-viewer', 'uploads');
  const say = (type, message, detail) => dialog.showMessageBox(mainWindow, { type, message, detail });
  try {
    const { copies, bytes, others } = await findCopies(root, await openImagePaths());
    const kept = others > 0
      ? `同じ場所にある保存画像や、いま開いている画像など ${others} 個は残します。` : '';
    if (copies.length === 0) {
      await say('info', '片付ける複製はありません', kept);
      return;
    }
    const size = bytes < 1e9 ? `${Math.ceil(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      message: `ドロップした画像の複製が ${copies.length} 個、${size} あります`,
      detail: '以前の版は、画像をドロップするたびに複製を保存して開いていました。'
        + 'いまの版は元のファイルを直接開くので、この複製は使いません。\n\n'
        + 'ゴミ箱に移すだけなので、空にするまでは戻せます。'
        + `元のファイルを消した画像があれば、先にフォルダから取り出してください。\n\n${kept}`.trimEnd(),
      buttons: ['ゴミ箱に移す', 'フォルダを開く', 'キャンセル'],
      defaultId: 2,
      cancelId: 2,
    });
    if (response === 1) shell.openPath(root);
    if (response !== 0) return;
    const failed = await trashCopies(root, copies, (file) => shell.trashItem(file));
    const moved = `${copies.length - failed.length} 個をゴミ箱に移しました`;
    if (failed.length === 0) await say('info', moved, 'ゴミ箱を空にすると、ディスクの空きが増えます。');
    else await say('warning', `${moved}。${failed.length} 個は移せませんでした`, failed.slice(0, 10).join('\n'));
  } catch (error) {
    await say('error', '複製を片付けられませんでした', String(error && error.message ? error.message : error));
  }
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: '#0a0a0a',
    title: 'OIR Viewer',
    show: false,
    webPreferences: {
      // The UI is our own bundle served over loopback; it needs no Node access
      // beyond the two file pickers preload.js exposes.
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  const frontendUrl = new URL(`http://127.0.0.1:${port}/`);
  frontendUrl.searchParams.set('desktop-version', app.getVersion());
  frontendUrl.searchParams.set('launch', FRONTEND_LAUNCH_NONCE);
  mainWindow.loadURL(frontendUrl.toString());

  // Keep external links in the user's browser, not in the app frame.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// One instance only: a second backend would fight over the app data directory.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // Registered before the window exists: the renderer can call as soon as it
    // loads, and an unhandled invoke would reject rather than wait.
    registerDialogHandlers();

    const isMac = process.platform === 'darwin';
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      {
        label: 'ファイル',
        submenu: [
          { label: '開く…', accelerator: 'CmdOrCtrl+O', click: () => tellPage('open') },
          { label: '画像を閉じる', accelerator: 'CmdOrCtrl+W', click: () => tellPage('close-image') },
          { type: 'separator' },
          isMac
            ? { label: 'ウィンドウを閉じる', accelerator: 'Cmd+Shift+W', role: 'close' }
            : { label: '終了', role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      {
        // Not the ready-made windowMenu: on Windows its Close takes Ctrl+W.
        label: 'Window',
        role: 'window',
        submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(isMac ? [{ role: 'front' }] : [])],
      },
      {
        label: 'ヘルプ',
        submenu: [
          {
            label: 'ログフォルダを開く',
            click: () => {
              try { fs.mkdirSync(logDir(), { recursive: true }); } catch { /* shell.openPath reports it */ }
              shell.openPath(logDir());
            },
          },
          { label: 'ドロップした画像の複製を片付ける…', click: () => { void tidyCopies(); } },
        ],
      },
    ]));

    try {
      backendPort = await startBackend();
      await waitForServer(backendPort);
      createWindow(backendPort);
    } catch (err) {
      dialog.showErrorBox('OIR Viewer が起動できませんでした', String(err && err.message ? err.message : err));
      app.quit();
    }
  });

  // On macOS too. The backend holds the images and ends with the window, so an
  // app that stayed in the Dock had nothing to show when it was clicked again.
  app.on('window-all-closed', () => {
    stopBackend();
    app.quit();
  });

  app.on('before-quit', stopBackend);
  process.on('exit', stopBackend);
}
