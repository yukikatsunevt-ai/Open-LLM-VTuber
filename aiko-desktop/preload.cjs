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
  function addDesktopControls() {
    const controls = document.createElement("div");
    Object.assign(controls.style, {
      position: "fixed", top: "42px", right: "12px", zIndex: "1000",
      display: "flex", flexWrap: "wrap", justifyContent: "end", gap: "6px"
    });
    const actions = [
      ["Voice Studio", () => ipcRenderer.send("aiko:open-voice-studio")],
      ["Import Model", () => ipcRenderer.send("aiko:avatar", "import")],
      ["Choose Model", () => ipcRenderer.send("aiko:avatar", "choose")],
      ["Screen Snapshot", () => ipcRenderer.invoke("aiko:inspect-screen")]
    ];
    for (const [label, action] of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      Object.assign(button.style, {
        padding: "6px 12px", border: "1px solid #a29ac8", borderRadius: "8px",
        background: "#26213a", color: "#fff", font: "600 13px system-ui", cursor: "pointer"
      });
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await action(); }
        finally { button.disabled = false; }
      });
      controls.appendChild(button);
    }
    ipcRenderer.on("mode-changed", (_event, mode) => {
      controls.style.display = mode === "pet" ? "none" : "flex";
    });
    document.body.appendChild(controls);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addDesktopControls, { once: true });
  } else {
    addDesktopControls();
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
