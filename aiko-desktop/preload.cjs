const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aiko", {
  getStatus: () => ipcRenderer.invoke("aiko:get-status"),
  install: () => ipcRenderer.invoke("aiko:install"),
  launch: () => ipcRenderer.invoke("aiko:launch"),
  openDocs: () => ipcRenderer.invoke("aiko:open-docs"),
  onState: callback => ipcRenderer.on("setup-state", (_event, data) => callback(data)),
  onProgress: callback => ipcRenderer.on("setup-progress", (_event, data) => callback(data)),
  onLog: callback => ipcRenderer.on("setup-log", (_event, data) => callback(data))
});

// The bundled renderer uses this narrow bridge for its native Pet Mode.
if (location.origin === "http://127.0.0.1:12393") {
  const subscribers = new Map();
  const events = new Set(["mode-changed", "pre-mode-changed", "window-maximized-change", "window-fullscreen-change"]);
  const windowActions = new Set(["window-minimize", "window-maximize", "window-unfullscreen", "window-close"]);
  const listen = (channel, callback, includeEvent = false) => {
    const listener = (_event, ...args) => includeEvent ? callback(undefined, ...args) : callback(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };

  contextBridge.exposeInMainWorld("electron", {
    process: { platform: process.platform },
    ipcRenderer: {
      on(channel, callback) {
        if (!events.has(channel)) return;
        subscribers.get(channel)?.();
        subscribers.set(channel, listen(channel, callback, true));
      },
      removeListener(channel) {
        subscribers.get(channel)?.();
        subscribers.delete(channel);
      },
      removeAllListeners(channel) {
        subscribers.get(channel)?.();
        subscribers.delete(channel);
      },
      send(channel) {
        if (windowActions.has(channel)) ipcRenderer.send("aiko:window-action", channel);
        if (channel === "mode-change-rendered") ipcRenderer.send("aiko:pet-rendered");
      }
    }
  });

  contextBridge.exposeInMainWorld("api", {
    setMode: mode => ipcRenderer.send("aiko:pet-mode", mode),
    onModeChanged: callback => listen("mode-changed", callback),
    onToggleInputSubtitle: () => () => {},
    updateComponentHover: () => {},
    showContextMenu: () => ipcRenderer.send("aiko:pet-menu")
  });
}
