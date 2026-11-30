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
  function addVoiceStudioButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Voice Studio";
    button.title = "Open Aiko's voice settings and preview";
    Object.assign(button.style, {
      position: "fixed", top: "42px", right: "12px", zIndex: "1000",
      padding: "6px 12px", border: "1px solid #a29ac8", borderRadius: "8px",
      background: "#26213a", color: "#fff", font: "600 13px system-ui", cursor: "pointer"
    });
    button.addEventListener("click", () => ipcRenderer.send("aiko:open-voice-studio"));
    ipcRenderer.on("mode-changed", (_event, mode) => { button.hidden = mode === "pet"; });
    document.body.appendChild(button);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addVoiceStudioButton, { once: true });
  } else {
    addVoiceStudioButton();
  }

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
