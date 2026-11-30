const { app, BrowserWindow, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const APP_VERSION = app.getVersion();
const BACKEND_DIR = path.join(app.getPath("userData"), "backend");
const BACKEND_ZIP = path.join(app.getPath("userData"), "backend-v1.2.1.zip");
const BACKEND_URL = "https://github.com/Open-LLM-VTuber/Open-LLM-VTuber/releases/download/v1.2.1/v1.2.1_Open-LLM-VTuber-v1.2.1-en.zip";
const AIKO_PROFILE_URL = "https://raw.githubusercontent.com/yukikatsunevt-ai/Open-LLM-VTuber/aiko/initial-customization/characters/aiko.yaml";
const BACKEND_PORT = 12393;

let mainWindow;
let backendProcess;
let setupRunning = false;
let shuttingDown = false;

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function powershell(script, onData) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true
    });
    child.stdout.on("data", data => onData?.(data.toString()));
    child.stderr.on("data", data => onData?.(data.toString()));
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error("PowerShell exited with code " + code)));
  });
}

function download(url, destination, label) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const file = fs.createWriteStream(destination);
    const request = https.get(url, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        file.close();
        fs.rmSync(destination, { force: true });
        return download(response.headers.location, destination, label).then(resolve, reject);
      }
      if (response.statusCode !== 200) {
        file.close();
        fs.rmSync(destination, { force: true });
        return reject(new Error(label + " download failed (HTTP " + response.statusCode + ")"));
      }
      const total = Number(response.headers["content-length"] || 0);
      let received = 0;
      response.on("data", chunk => {
        received += chunk.length;
        if (total) send("setup-progress", { label, percent: Math.min(99, Math.round(received / total * 100)) });
      });
      response.pipe(file);
      file.on("finish", () => file.close(() => resolve()));
    });
    request.on("error", error => {
      file.close();
      fs.rmSync(destination, { force: true });
      reject(error);
    });
  });
}

async function findUv() {
  const candidates = [
    path.join(process.env.USERPROFILE || "", ".local", "bin", "uv.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "uv", "uv.exe")
  ];
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  return null;
}

async function ensureUv() {
  let uv = await findUv();
  if (uv) return uv;
  send("setup-progress", { label: "Installing the Python environment manager", percent: 0 });
  await powershell("irm https://astral.sh/uv/install.ps1 | iex", output => {
    send("setup-log", output.trim());
  });
  uv = await findUv();
  if (!uv) throw new Error("The uv installer completed, but uv.exe could not be located.");
  return uv;
}

async function installBackend() {
  if (setupRunning) return;
  setupRunning = true;
  try {
    send("setup-state", { state: "installing", message: "Preparing Aiko's AI engine…" });
    if (!fs.existsSync(path.join(BACKEND_DIR, "run_server.py"))) {
      send("setup-progress", { label: "Downloading Aiko's AI engine", percent: 0 });
      await download(BACKEND_URL, BACKEND_ZIP, "Downloading the AI engine");
      fs.rmSync(BACKEND_DIR, { recursive: true, force: true });
      fs.mkdirSync(BACKEND_DIR, { recursive: true });
      send("setup-progress", { label: "Extracting application files", percent: 0 });
      await powershell('Expand-Archive -LiteralPath "' + BACKEND_ZIP.replace(/"/g, '`"') + '" -DestinationPath "' + BACKEND_DIR.replace(/"/g, '`"') + '" -Force');
      const entries = fs.readdirSync(BACKEND_DIR);
      if (entries.length === 1 && fs.statSync(path.join(BACKEND_DIR, entries[0])).isDirectory()) {
        const nested = path.join(BACKEND_DIR, entries[0]);
        for (const entry of fs.readdirSync(nested)) fs.renameSync(path.join(nested, entry), path.join(BACKEND_DIR, entry));
        fs.rmSync(nested, { recursive: true, force: true });
      }
    }

    const profilePath = path.join(BACKEND_DIR, "characters", "aiko.yaml");
    fs.mkdirSync(path.dirname(profilePath), { recursive: true });
    await download(AIKO_PROFILE_URL, profilePath, "Downloading Aiko's personality");
    const baseConfig = path.join(BACKEND_DIR, "config_templates", "conf.default.yaml");
    const activeConfig = path.join(BACKEND_DIR, "conf.yaml");
    let config = fs.readFileSync(baseConfig, "utf8");
    config = config
      .replace("conf_name: 'mao_pro'", "conf_name: 'aiko'")
      .replace("conf_uid: 'mao_pro_001'", "conf_uid: 'aiko_streaming_cohost_001'")
      .replace("character_name: 'Mao'", "character_name: 'Aiko'")
      .replace("avatar: 'mao.png'", "avatar: ''");
    fs.writeFileSync(activeConfig, config, "utf8");

    const uv = await ensureUv();
    send("setup-progress", { label: "Installing Aiko's Python components (this may take a while)", percent: 0 });
    await new Promise((resolve, reject) => {
      const child = spawn(uv, ["sync", "--no-dev"], { cwd: BACKEND_DIR, windowsHide: true });
      child.stdout.on("data", data => send("setup-log", data.toString()));
      child.stderr.on("data", data => send("setup-log", data.toString()));
      child.on("error", reject);
      child.on("close", code => code === 0 ? resolve() : reject(new Error("AI engine dependency setup failed (exit " + code + ")")));
    });

    fs.writeFileSync(path.join(app.getPath("userData"), "setup-complete"), "1");
    send("setup-state", { state: "ready", message: "Aiko is ready to launch." });
    await startBackend();
  } catch (error) {
    send("setup-state", { state: "error", message: error.message });
  } finally {
    setupRunning = false;
  }
}

async function waitForBackend(timeoutMs = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch("http://127.0.0.1:" + BACKEND_PORT + "/");
      if (response.ok || response.status < 500) return true;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("Aiko's local AI server did not respond in time. Check the setup log.");
}

async function startBackend() {
  if (backendProcess && !backendProcess.killed) return;
  const uv = await findUv();
  if (!uv) throw new Error("uv is missing. Please run setup again.");
  send("setup-state", { state: "starting", message: "Starting Aiko…" });
  backendProcess = spawn(uv, ["run", "run_server.py"], { cwd: BACKEND_DIR, windowsHide: true });
  backendProcess.stdout.on("data", data => send("setup-log", data.toString()));
  backendProcess.stderr.on("data", data => send("setup-log", data.toString()));
  backendProcess.on("close", code => {
    backendProcess = null;
    if (!shuttingDown) send("setup-state", { state: "stopped", message: "Aiko's AI engine stopped (code " + code + ")." });
  });
  await waitForBackend();
  send("setup-state", { state: "connected", message: "Aiko is online." });
  if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL("http://127.0.0.1:" + BACKEND_PORT);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 920,
    height: 700,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: "#11101b",
    title: "Aiko",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, "index.html"));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
}

ipcMain.handle("aiko:get-status", () => ({
  installed: fs.existsSync(path.join(BACKEND_DIR, "run_server.py")),
  appVersion: APP_VERSION
}));
ipcMain.handle("aiko:install", () => installBackend());
ipcMain.handle("aiko:launch", () => startBackend());
ipcMain.handle("aiko:open-docs", () => shell.openExternal("https://open-llm-vtuber.github.io/docs/quick-start"));

app.whenReady().then(async () => {
  createWindow();
  const installed = fs.existsSync(path.join(BACKEND_DIR, "run_server.py"));
  if (installed) {
    try { await startBackend(); }
    catch (error) { send("setup-state", { state: "error", message: error.message }); }
  } else {
    send("setup-state", { state: "welcome", message: "Your Aiko setup is ready to begin." });
  }
});
app.on("before-quit", () => {
  shuttingDown = true;
  if (backendProcess && !backendProcess.killed) backendProcess.kill();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
