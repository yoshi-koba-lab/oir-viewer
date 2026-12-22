const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * The only bridge between the UI and Node. Everything else the UI needs comes
 * from the backend over HTTP.
 *
 * File pickers live here because the backend cannot open one. It is frozen by
 * PyInstaller, where `sys.executable` is the app itself, so its old
 * `subprocess.run([sys.executable, "-c", tkinter_code])` launched a second copy
 * of the backend instead of a dialog and then blocked for its full 300 s
 * timeout — the Windows "Opening…" hang. Electron already owns a real native
 * dialog on every platform; this exposes that one.
 *
 * The picker calls take no path from the page: the renderer receives whatever
 * the user chose, nothing more.
 *
 * `pathForFile` answers only for a File the user dropped or picked: Electron
 * resolves it from the object itself, and returns '' for one a script made. It
 * lets a drop open the original in place; without it the only thing a page can
 * do with a dropped file is upload a copy.
 *
 * `onMenuCommand` passes on the menu items that concern the page.
 */
contextBridge.exposeInMainWorld('electronAPI', {
  chooseFiles: () => ipcRenderer.invoke('dialog:chooseFiles'),
  chooseFolder: () => ipcRenderer.invoke('dialog:chooseFolder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onMenuCommand: (run) => {
    const listener = (_event, command) => run(command);
    ipcRenderer.on('menu:command', listener);
    return () => { ipcRenderer.removeListener('menu:command', listener); };
  },
});
