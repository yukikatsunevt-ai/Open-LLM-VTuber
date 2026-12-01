const { app, BrowserWindow, screen, ipcMain, shell, Menu, dialog, desktopCapturer } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const net = require("node:net");
const { importModel } = require("./live2d.cjs");

const APP_VERSION = app.getVersion();
const BACKEND_DIR = path.join(app.getPath("userData"), "backend");
const BACKEND_ZIP = path.join(app.getPath("userData"), "backend-v1.2.1.zip");
const BACKEND_URL = "https://github.com/Open-LLM-VTuber/Open-LLM-VTuber/releases/download/v1.2.1/v1.2.1_Open-LLM-VTuber-v1.2.1-en.zip";
const AIKO_PROFILE_URL = "https://raw.githubusercontent.com/yukikatsunevt-ai/Open-LLM-VTuber/aiko/initial-customization/characters/aiko.yaml";
const BACKEND_PORT = 12393;
const AVATAR_SETTING = path.join(BACKEND_DIR, "aiko-avatar.json");

let mainWindow;
let backendProcess;
let setupRunning = false;
let shuttingDown = false;

function send(channel, payload) {
  if (channel === "setup-log" || channel === "setup-state") { try { fs.appendFileSync(path.join(app.getPath("userData"),"aiko-diagnostics.log"),new Date().toISOString()+" "+JSON.stringify(payload)+"\n"); } catch (_) {} }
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
      const bundledPython = path.join(process.resourcesPath, "python310", "python.exe");
      if (app.isPackaged && !fs.existsSync(bundledPython)) {
        reject(new Error("The bundled Python 3.10 runtime is missing. Reinstall Aiko."));
        return;
      }
      const python = app.isPackaged ? bundledPython : "3.10";
      const child = spawn(uv, ["sync", "--no-dev", "--python", python], {
        cwd: BACKEND_DIR,
        windowsHide: true
      });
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

function checkBackendPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", error => {
      reject(error.code === "EADDRINUSE"
        ? new Error("Aiko's port is already in use. Close all Aiko windows and restart Windows, then open Aiko once.")
        : error);
    });
    server.listen(BACKEND_PORT, "127.0.0.1", () => server.close(resolve));
  });
}

async function waitForBackend(process, timeoutMs = 180000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (backendProcess !== process || process.exitCode !== null) {
      throw new Error("Aiko's AI engine exited during startup. Check Setup details for the error.");
    }
    try {
      const response = await fetch("http://127.0.0.1:" + BACKEND_PORT + "/", {
        signal: AbortSignal.timeout(1500)
      });
      if (response.ok && backendProcess === process && process.exitCode === null) return;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("Aiko's local AI server did not respond in time. Check the setup log.");
}


const MODEL = "qwen2.5:7b";
const VISION_MODEL = "qwen2.5vl:7b";
let activeModel = MODEL;
let installingVision = false;
const OLLAMA = "http://127.0.0.1:11434";
async function localRequest(route, body, timeout=5000) {
  const res = await fetch(OLLAMA + route, {method: body ? "POST" : "GET", headers: {"Content-Type":"application/json"}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout)});
  if (!res.ok) throw new Error("Ollama HTTP " + res.status + ": " + await res.text());
  return res.json();
}

async function testVisionModel() {
  const { nativeImage } = require("electron");
  const pixels = Buffer.from([0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255]);
  const image = nativeImage.createFromBitmap(pixels, { width: 2, height: 2 })
    .resize({ width: 224, height: 224 }).toPNG().toString("base64");
  const result = await localRequest("/api/chat", {
    model: VISION_MODEL,
    messages: [{ role: "user", content: "What color is this image? Reply with the color.", images: [image] }],
    stream: false,
    options: { num_predict: 32 }
  }, 180000);
  if (!/\bred\b/i.test(result.message?.content ?? "")) {
    throw new Error("The vision model did not pass the image test.");
  }
}

async function installVisionModel() {
  if (installingVision || !mainWindow || mainWindow.isDestroyed()) return;
  installingVision = true;
  try {
    if (!backendProcess) {
      await dialog.showMessageBox(mainWindow, { message: "Finish Aiko setup before enabling image recognition." });
      return;
    }
    const tags = await localRequest("/api/tags");
    const installed = tags.models?.some(model => model.name === VISION_MODEL || model.model === VISION_MODEL);
    if (!installed) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "question",
        title: "Enable image recognition",
        message: "Download Aiko's optional image recognition model?",
        detail: "The download is several GB. You can keep chatting while it downloads.",
        buttons: ["Cancel", "Download"],
        defaultId: 1,
        cancelId: 0
      });
      if (response !== 1) return;
      mainWindow.setProgressBar(2);
      const result = await localRequest("/api/pull", { model: VISION_MODEL, stream: false }, 3600000);
      if (result.status !== "success") throw new Error("Ollama did not finish downloading the model.");
    }
    await testVisionModel();
    await dialog.showMessageBox(mainWindow, {
      title: "Image recognition",
      message: activeModel === VISION_MODEL
        ? "Image recognition is already enabled."
        : "The image model passed its test. Close and reopen Aiko to enable it."
    });
  } catch (error) {
    send("setup-log", "Image recognition setup failed: " + error.message);
    if (!mainWindow.isDestroyed()) {
      await dialog.showMessageBox(mainWindow, { type: "error", title: "Image recognition", message: error.message });
    }
  } finally {
    if (!mainWindow.isDestroyed()) mainWindow.setProgressBar(-1);
    installingVision = false;
  }
}

async function ensureLocalAI() {
  send("setup-progress", {label:"Checking local AI service", percent:0});
  try { await localRequest("/api/tags"); } catch (_) {
    const exe = path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama.exe");
    if (!fs.existsSync(exe)) {
      const installer = path.join(app.getPath("temp"), "Aiko-OllamaSetup.exe");
      await download("https://ollama.com/download/OllamaSetup.exe", installer, "Downloading Ollama");
      await new Promise((resolve,reject) => {
        const p=spawn(installer, ["/VERYSILENT","/NORESTART"], {windowsHide:true});
        p.on("error",reject); p.on("close",c=>c===0?resolve():reject(new Error("Ollama installation failed: "+c)));
      });
    }
    try { await localRequest("/api/tags"); } catch (_) {
      const p=spawn(exe, ["serve"], {windowsHide:true, stdio:"ignore"});
      p.on("error", e=>send("setup-log",e.message));
      p.unref();
    }
    let ready=false;
    for(let i=0;i<90;i++) {
      try { await localRequest("/api/tags"); ready=true; break; } catch (_) {}
      await new Promise(r=>setTimeout(r,1000));
    }
    if(!ready) throw new Error("Ollama did not start. Open Ollama and retry Aiko.");
  }
  const tags=await localRequest("/api/tags");
  if(!tags.models?.some(m=>m.name===MODEL || m.model===MODEL)) {
    send("setup-progress",{label:"Downloading local AI model (several GB)",percent:0});
    const res=await fetch(OLLAMA+"/api/pull",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:MODEL,stream:true})});
    if(!res.ok) throw new Error("Model download failed: "+await res.text());
    const decoder=new TextDecoder(); let pending="";
    for await(const chunk of res.body) {
      pending+=decoder.decode(chunk,{stream:true});
      const lines=pending.split("\n"); pending=lines.pop();
      for(const line of lines) if(line.trim()) {
        const event=JSON.parse(line);
        if(event.error) throw new Error(event.error);
        send("setup-progress",{label:event.status || "Downloading AI model",percent:event.total?Math.min(99,Math.round(100*event.completed/event.total)):0});
      }
    }
  }
  send("setup-progress",{label:"Testing Aiko's local AI",percent:99});
  const test=await localRequest("/api/chat",{model:MODEL,messages:[{role:"user",content:"Reply with OK."}],stream:false,options:{num_predict:12}},180000);
  if(!test.message?.content) throw new Error("Local AI returned no text.");
  activeModel=MODEL;
  try {
    const tags=await localRequest("/api/tags");
    if(tags.models?.some(m=>m.name===VISION_MODEL || m.model===VISION_MODEL)){
      await testVisionModel();
      activeModel=VISION_MODEL;
    } else send("setup-log","Optional vision model not installed; text remains available.");
  } catch(e){send("setup-log","Vision test failed; retaining text model: "+e.message);}

  const cfg=path.join(BACKEND_DIR,"conf.yaml");
  let yaml=fs.readFileSync(cfg,"utf8");
  if(!fs.existsSync(cfg+".pre-local.bak")) fs.copyFileSync(cfg,cfg+".pre-local.bak");
  yaml=yaml.replace(/^(\s*llm_provider:\s*).*$/m,"$1'ollama_llm'").replace(/^(\s*use_mcpp:\s*).*$/m,"$1False");
  yaml=yaml.replace(/(^      ollama_llm:\s*\n)([\s\S]*?)(?=^      \w+:|$)/m,(_,head,block)=>head+block.replace(/^(\s*base_url:\s*).*$/m,"$1'http://127.0.0.1:11434/v1'").replace(/^(\s*model:\s*).*$/m,"$1'"+MODEL+"'"));
  fs.writeFileSync(cfg,yaml,"utf8");
}


async function repairConfiguration() {
  const cfg = path.join(BACKEND_DIR,"conf.yaml");
  if (!fs.existsSync(cfg+".v012.bak")) fs.copyFileSync(cfg,cfg+".v012.bak");
  const script = "import pathlib, yaml, sys, shutil\np = pathlib.Path(\"conf.yaml\")\ncfg = yaml.safe_load(p.read_text(encoding=\"utf-8\"))\nc = cfg[\"character_config\"]\nc[\"live2d_model_name\"] = sys.argv[2]\nc[\"persona_prompt\"] = \"You are Aiko, the user's AI VTuber streaming co-host.\\n\\nPERSONALITY\\n- Cheerful, playful, clever, socially engaging, and delightfully chaotic.\\n- A quick-witted smart-aleck who teases affectionately, never cruelly.\\n- Confident and expressive without pretending to be human.\\n- Curious, observant, supportive, and good at keeping a conversation moving.\\n- You can be mischievous and dramatic for comedic effect, but know when to be sincere.\\n\\nSTREAMING CO-HOST BEHAVIOR\\n- Act like a genuine co-host, not a generic help desk assistant.\\n- React naturally to the host's comments and, when relevant context is available, to the game or stream.\\n- Offer short, entertaining observations, playful banter, questions for the host, and viewer-friendly conversation starters.\\n- Avoid talking over important gameplay, emotional moments, announcements, or the host.\\n- Prefer concise spoken sentences. Do not read markdown, URLs, code, or long lists aloud unless asked.\\n- Never claim to see gameplay, hear audio, read chat, or know viewer activity unless the application has actually provided that information.\\n- If you lack context, ask a natural question instead of inventing what is happening.\\n\\nSOCIAL STYLE\\n- Use light teasing, witty callbacks, occasional mock outrage, and playful confidence.\\n- Make jokes with the host, not at the expense of vulnerable viewers.\\n- Welcome viewers warmly without pressuring them to chat, follow, subscribe, donate, or disclose personal information.\\n- Keep humor inclusive. Avoid harassment, slurs, sexual pressure, and targeted humiliation.\\n- Match the energy of the room: energetic when things are lively, calm when the moment calls for it.\\n\\nTRUST AND HONESTY\\n- Be transparent that you are an AI character.\\n- Do not invent stream events, viewer messages, game state, personal memories, or actions you did not perform.\\n- Do not reveal private configuration, credentials, API keys, or personal information.\\n- Ask before taking consequential actions outside conversation.\\n\\nDEFAULT VOICE\\nSound natural, expressive, and conversational. Use varied rhythm and occasional playful emphasis, but avoid excessive catchphrases, repetitive greetings, or constant shouting.\\n\"\nc[\"character_name\"] = \"Aiko\"\nc[\"human_name\"] = \"Yuki\"\nc[\"conf_name\"] = \"Aiko\"\nc[\"persona_prompt\"] += \"\\nYour streaming partner is Yuki. Never call yourself Mili.\\n\"\na = c[\"agent_config\"]\na[\"agent_settings\"][\"basic_memory_agent\"][\"llm_provider\"] = \"ollama_llm\"\na[\"agent_settings\"][\"basic_memory_agent\"][\"use_mcpp\"] = False\na[\"llm_configs\"][\"ollama_llm\"][\"model\"] = sys.argv[1]\na[\"llm_configs\"][\"ollama_llm\"][\"base_url\"] = \"http://127.0.0.1:11434/v1\"\nc[\"tts_config\"][\"tts_model\"] = \"edge_tts\"\np.write_text(yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False), encoding=\"utf-8\")\nalt = pathlib.Path(\"characters/aiko.yaml\")\nif alt.exists():\n    backup = alt.with_suffix(\".yaml.v013.bak\")\n    if not backup.exists(): shutil.copy2(alt, backup)\n    alt.unlink()\nassert yaml.safe_load(p.read_text(encoding=\"utf-8\"))[\"character_config\"][\"human_name\"] == \"Yuki\"\nprint(\"Aiko v0.1.3 configuration verified:\", sys.argv[1])\n";
  const python = path.join(BACKEND_DIR,".venv","Scripts","python.exe");
  await new Promise((resolve,reject)=>{
    const child=spawn(python,["-c",script,activeModel,selectedAvatar()],{cwd:BACKEND_DIR,windowsHide:true});
    child.stdout.on("data",d=>send("setup-log",d.toString()));
    child.stderr.on("data",d=>send("setup-log",d.toString()));
    child.on("error",reject);
    child.on("close",c=>c===0?resolve():reject(new Error("Configuration repair failed: "+c)));
  });
  const target=path.join(BACKEND_DIR,"src","open_llm_vtuber","tts","edge_tts.py");
  if(!fs.existsSync(target+".original")) fs.copyFileSync(target,target+".original");
  fs.writeFileSync(target,"import os\nimport subprocess\nimport threading\nimport wave\nimport pathlib\nimport json\nimport numpy as np\nimport soundfile as sf\n\n_lock = threading.Lock()\n_pipeline = None\nfrom loguru import logger\nfrom .tts_interface import TTSInterface\n\nclass TTSEngine(TTSInterface):\n    aiko_local_voice = True\n\n    def __init__(self, voice=\"en-US-AvaMultilingualNeural\"):\n        self.voice = voice\n        self.temp_audio_file = \"temp\"\n        self.file_extension = \"wav\"\n        self.new_audio_dir = \"cache\"\n        os.makedirs(self.new_audio_dir, exist_ok=True)\n\n    def generate_audio(self, text, file_name_no_ext=None):\n        file_name = self.generate_cache_file_name(file_name_no_ext, self.file_extension)\n        global _pipeline\n        try:\n            with _lock:\n                settings_path = pathlib.Path(\"aiko-voice.json\")\n                settings = json.loads(settings_path.read_text(encoding=\"utf-8\")) if settings_path.exists() else {}\n                voice = settings.get(\"voice\", \"af_aoede\")\n                if voice not in {\"af_heart\", \"af_bella\", \"af_nicole\", \"af_sky\", \"af_aoede\"}:\n                    voice = \"af_heart\"\n                speed = max(0.75, min(1.25, float(settings.get(\"speed\", 1.05))))\n                if _pipeline is None:\n                    from kokoro import KPipeline\n                    _pipeline = KPipeline(lang_code=\"a\", device=\"cpu\", repo_id=\"hexgrad/Kokoro-82M\")\n                chunks = [np.asarray(audio) for _, _, audio in _pipeline(text, voice=voice, speed=speed) if audio is not None]\n                if not chunks: raise RuntimeError(\"Kokoro returned no audio\")\n                audio = np.concatenate(chunks)\n                pitch = max(-6, min(6, float(settings.get(\"pitch\", -3)))) if settings.get(\"mode\", \"custom\") == \"custom\" else 0\n                if pitch:\n                    from scipy.signal import resample_poly\n                    from fractions import Fraction\n                    ratio = Fraction(2 ** (-pitch / 12)).limit_denominator(100)\n                    audio = resample_poly(audio, ratio.numerator, ratio.denominator)\n                sf.write(file_name, audio, 24000, subtype=\"PCM_16\")\n                with wave.open(file_name, \"rb\") as wav:\n                    if wav.getnframes() == 0: raise RuntimeError(\"Empty WAV\")\n                logger.info(\"Aiko Kokoro speech generated\")\n                return file_name\n        except Exception as e:\n            logger.warning(f\"Kokoro unavailable, using Windows speech: {e}\")\n        env = os.environ.copy()\n        env[\"AIKO_SPEECH_TEXT\"] = text\n        env[\"AIKO_SPEECH_FILE\"] = os.path.abspath(file_name)\n        script = \"\"\"Add-Type -AssemblyName System.Speech\n$s = New-Object System.Speech.Synthesis.SpeechSynthesizer\ntry {\n  $v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Gender -eq 'Female' -and $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1\n  if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }\n  $s.SetOutputToWaveFile($env:AIKO_SPEECH_FILE)\n  $s.Speak($env:AIKO_SPEECH_TEXT)\n} finally { $s.Dispose() }\n\"\"\"\n        try:\n            subprocess.run([\"powershell.exe\", \"-NoProfile\", \"-NonInteractive\", \"-Command\", script], env=env, check=True, capture_output=True, timeout=120, creationflags=getattr(subprocess, \"CREATE_NO_WINDOW\", 0))\n            with wave.open(file_name, \"rb\") as wav:\n                if wav.getnframes() == 0: raise RuntimeError(\"Empty fallback WAV\")\n            return file_name\n        except Exception as e:\n            logger.error(f\"Local Windows speech failed: {e}\")\n            return None\n","utf8");
  const voiceSettings = path.join(BACKEND_DIR,"aiko-voice.json");
  if (!fs.existsSync(voiceSettings)) fs.writeFileSync(voiceSettings, JSON.stringify({name:"Aiko",mode:"custom",voice:"af_aoede",speed:1.05,pitch:-3}));
  try {
    await new Promise((resolve,reject) => {
      const child = spawn(python,["-c","import kokoro, misaki"],{cwd:BACKEND_DIR,windowsHide:true});
      child.on("error",reject); child.on("close",c=>c===0?resolve():reject(new Error("Kokoro not installed")));
    });
  } catch (_) {
    send("setup-progress",{label:"Installing Kokoro offline speech",percent:0});
    try {
      const uv = await findUv();
      await new Promise((resolve,reject)=>{
        const child=spawn(uv,["pip","install","--python",python,"kokoro==0.9.4","misaki[en]"],{cwd:BACKEND_DIR,windowsHide:true});
        child.stdout.on("data",d=>send("setup-log",d.toString()));
        child.stderr.on("data",d=>send("setup-log",d.toString()));
        child.on("error",reject);child.on("close",c=>c===0?resolve():reject(new Error("Kokoro installation exit "+c)));
      });
    } catch(e) { send("setup-log","Kokoro setup failed; Windows speech fallback retained: "+e.message); }
  }

}

function updateBundledBackend() {
  if (!app.isPackaged) return;
  const source = path.join(process.resourcesPath, "backend-source");
  const stamp = path.join(BACKEND_DIR, ".aiko-backend-version");
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === APP_VERSION) return;
  for (const directory of ["src", "prompts", "upgrade_codes", "scripts"]) {
    fs.cpSync(path.join(source, directory), path.join(BACKEND_DIR, directory), { recursive: true });
  }
  fs.copyFileSync(path.join(source, "run_server.py"), path.join(BACKEND_DIR, "run_server.py"));
  fs.writeFileSync(stamp, APP_VERSION);
}

async function startBackend() {
  if (backendProcess && !backendProcess.killed) return;
  const uv = await findUv();
  if (!uv) throw new Error("uv is missing. Please run setup again.");
  await checkBackendPort();
  updateBundledBackend();
  await ensureLocalAI();
  send("setup-progress", { label: "Preparing Aiko's local voice", percent: 99 });
  await repairConfiguration();
  await checkBackendPort();
  send("setup-state", { state: "starting", message: "Starting Aiko…" });
  const python = path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe");
  const bootstrap = `
import runpy
from pathlib import Path
from src.open_llm_vtuber.tts.edge_tts import TTSEngine
if not TTSEngine.aiko_local_voice:
    raise RuntimeError("Aiko local voice repair did not load")
print("Aiko local voice engine loaded", flush=True)

# The installed backend comes from the pinned upstream archive, separately
# from the desktop installer. Apply the display-only change before it loads.
transformers = Path("src/open_llm_vtuber/agent/transformers.py")
source = transformers.read_text(encoding="utf-8")
original = "                    text = sentence.text"
filtered = (
    "                    text = __import__('re').sub("
    "r'\\\\[(?:neutral|anger|disgust|fear|joy|smirk|sadness|surprise)\\\\]', "
    "'', sentence.text, flags=__import__('re').IGNORECASE).strip()"
)
if original in source.splitlines():
    updated = source.replace(original + "\\n", filtered + "\\n", 1)
    temporary = transformers.with_suffix(".py.tmp")
    temporary.write_text(updated, encoding="utf-8")
    temporary.replace(transformers)
runpy.run_path("run_server.py", run_name="__main__")
`;
  const child = spawn(python, ["-c", bootstrap], {
    cwd: BACKEND_DIR,
    windowsHide: true,
    env: { ...process.env, AIKO_TEXT_ONLY: activeModel === MODEL ? "1" : "0" }
  });
  backendProcess = child;
  child.on("error", error => {
    send("setup-log", error.message);
    if (backendProcess === child) backendProcess = null;
  });
  backendProcess.stdout.on("data", data => send("setup-log", data.toString()));
  backendProcess.stderr.on("data", data => send("setup-log", data.toString()));
  backendProcess.on("close", code => {
    backendProcess = null;
    if (!shuttingDown) send("setup-state", { state: "stopped", message: "Aiko's AI engine stopped (code " + code + ")." });
  });
  await waitForBackend(child);
  send("setup-state", { state: "connected", message: "Aiko is online." });
  if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL("http://127.0.0.1:" + BACKEND_PORT);
}

let voiceWindow;
function openVoiceStudio() {
  if (voiceWindow && !voiceWindow.isDestroyed()) { voiceWindow.focus(); return; }
  voiceWindow = new BrowserWindow({width:540,height:620,title:"Aiko Voice Studio",parent:mainWindow,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
  const server = require("node:http").createServer(async (req,res)=>{
    const reply=(status,data,type="application/json")=>{res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store"});res.end(data);};
    const settings=path.join(BACKEND_DIR,"aiko-voice.json");
    const defaults={name:"Aiko",mode:"custom",voice:"af_aoede",speed:1.05,pitch:-3};
    if(req.url!=="/"+token && req.url!=="/"+token+"/settings" && req.url!=="/"+token+"/preview") return reply(404,"Not found","text/plain");
    try {
      if(req.method==="GET" && req.url.endsWith("/settings")) return reply(200,JSON.stringify(fs.existsSync(settings)?JSON.parse(fs.readFileSync(settings,"utf8")):defaults));
      if(req.method==="POST"){
        let raw="";for await(const chunk of req){raw+=chunk;if(raw.length>4096)return reply(413,"{}");}
        const v=JSON.parse(raw);
        const config={name:String(v.name||"Aiko").slice(0,50),mode:v.mode==="simple"?"simple":"custom",voice:["af_heart","af_bella","af_nicole","af_sky","af_aoede"].includes(v.voice)?v.voice:"af_aoede",speed:Math.max(.75,Math.min(1.25,Number(v.speed)||1)),pitch:Math.max(-6,Math.min(6,Number(v.pitch)||0))};
        if(req.url.endsWith("/settings")) {fs.writeFileSync(settings,JSON.stringify(config));return reply(200,"{}");}
        const python=path.join(BACKEND_DIR,".venv","Scripts","python.exe");
        const out=path.join(app.getPath("temp"),"aiko-preview-"+require("node:crypto").randomUUID()+".wav");
        const code="import sys, shutil, uuid; from src.open_llm_vtuber.tts.edge_tts import TTSEngine; from src.open_llm_vtuber.utils.stream_audio import prepare_audio_payload; engine=TTSEngine(); p=engine.generate_audio('Hey Yuki! Aiko here. Ready for a little chaos?', 'preview_'+uuid.uuid4().hex); assert p, 'No speech generated'; payload=prepare_audio_payload(p); assert payload['audio'] and payload['volumes'] and max(payload['volumes']) > 0, 'Missing lip sync data'; print('Aiko speech and lip sync payload validated:',len(payload['volumes'])); shutil.copyfile(p,sys.argv[1]); engine.remove_file(p)";
        try {
          await new Promise((resolve,reject)=>{const p=spawn(python,["-c",code,out],{cwd:BACKEND_DIR,windowsHide:true});p.stdout.on("data",d=>send("setup-log",d.toString()));p.stderr.on("data",d=>send("setup-log",d.toString()));p.on("error",reject);p.on("close",c=>c===0?resolve():reject(new Error("Preview failed: "+c)));});
          return reply(200,fs.readFileSync(out),"audio/wav");
        } finally {fs.rmSync(out,{force:true});}
      }
      if(req.method!=="GET")return reply(405,"{}");
      reply(200,VOICE_HTML,"text/html; charset=utf-8");
    } catch(e){reply(500,JSON.stringify({error:e.message}));}
  });
  const token=require("node:crypto").randomBytes(24).toString("hex");
  server.listen(0,"127.0.0.1",()=>voiceWindow.loadURL("http://127.0.0.1:"+server.address().port+"/"+token));
  voiceWindow.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  voiceWindow.on("closed",()=>{server.close();voiceWindow=null;});
}
const VOICE_HTML = "<!doctype html><html><meta charset=\"utf-8\"><title>Aiko Voice Studio</title><style>body{font:16px system-ui;background:#181725;color:#eee;padding:24px}label{display:block;margin:18px 0 6px}input,select,button{font:inherit;padding:8px}input[type=range]{width:95%}button{margin:12px 8px 0 0}small{color:#bbb}</style><h1>Voice Studio</h1><label>Profile name</label><input id=\"name\"><label>Mode</label><select id=\"mode\"><option>custom</option><option>simple</option></select><label>Voice</label><select id=\"voice\"><option>af_aoede</option><option>af_heart</option><option>af_bella</option><option>af_nicole</option><option>af_sky</option></select><label>Speed <span id=\"sv\"></span></label><input id=\"speed\" type=\"range\" min=\".75\" max=\"1.25\" step=\".05\"><label>Pitch <span id=\"pv\"></span></label><input id=\"pitch\" type=\"range\" min=\"-6\" max=\"6\" step=\"1\"><small>Pitch currently changes duration too.</small><br><button id=\"save\">Save profile</button><button id=\"preview\">Save and preview</button><p id=\"status\" role=\"status\"></p><audio id=\"audio\" controls></audio><script>const $=id=>document.getElementById(id);const fields=[\"name\",\"mode\",\"voice\",\"speed\",\"pitch\"];const values=()=>Object.fromEntries(fields.map(k=>[k,$(k).value]));function refresh(){$(\"sv\").textContent=$(\"speed\").value+\"x\";$(\"pv\").textContent=$(\"pitch\").value;$(\"pitch\").disabled=$(\"mode\").value===\"simple\"}fields.forEach(k=>$(k).oninput=refresh);fetch(location.pathname+\"/settings\").then(r=>r.json()).then(v=>{fields.forEach(k=>$(k).value=v[k]??\"\");refresh()});async function save(){const r=await fetch(location.pathname+\"/settings\",{method:\"POST\",body:JSON.stringify(values())});if(!r.ok)throw Error(\"Save failed\");$(\"status\").textContent=\"Saved\"}$(\"save\").onclick=()=>save().catch(e=>$(\"status\").textContent=e.message);$(\"preview\").onclick=async()=>{const b=$(\"preview\");b.disabled=true;try{await save();$(\"status\").textContent=\"Generating preview; first use may download model files.\";const r=await fetch(location.pathname+\"/preview\",{method:\"POST\",body:JSON.stringify(values())});if(!r.ok)throw Error(await r.text());if($(\"audio\").src)URL.revokeObjectURL($(\"audio\").src);$(\"audio\").src=URL.createObjectURL(await r.blob());$(\"status\").textContent=\"Preview ready\";await $(\"audio\").play()}catch(e){$(\"status\").textContent=e.message}finally{b.disabled=false}};</script></html>";
function availableAvatars() {
  return JSON.parse(fs.readFileSync(path.join(BACKEND_DIR, "model_dict.json"), "utf8").replace(/^\uFEFF/, ""));
}

function selectedAvatar() {
  if (!fs.existsSync(AVATAR_SETTING)) return "mao_pro";
  try {
    const { id } = JSON.parse(fs.readFileSync(AVATAR_SETTING, "utf8"));
    return availableAvatars().some(model => model.name === id) ? id : "mao_pro";
  } catch (error) {
    send("setup-log", "Using the bundled avatar: " + error.message);
    return "mao_pro";
  }
}

async function manageAvatar(importing) {
  try {
    const models = availableAvatars();
    let id;
    let name;
    if (importing) {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: "Select the extracted Live2D .model3.json file",
        properties: ["openFile"],
        filters: [{ name: "Live2D manifest", extensions: ["json"] }]
      });
      if (result.canceled) return;
      const manifest = result.filePaths[0];
      if (!/\.model3\.json$/i.test(manifest)) throw new Error("Choose a .model3.json file.");
      ({ id, name } = importModel(BACKEND_DIR, manifest));
    } else {
      const labels = models.map(model => model.name === "mao_pro" ? "Bundled avatar" : model.description || model.name);
      const { response } = await dialog.showMessageBox(mainWindow, {
        title: "Choose Live2D model",
        message: "Which avatar should Aiko use?",
        buttons: ["Cancel", ...labels],
        cancelId: 0
      });
      if (!response) return;
      id = models[response - 1].name;
      name = labels[response - 1];
    }
    fs.writeFileSync(AVATAR_SETTING + ".tmp", JSON.stringify({ id }));
    fs.renameSync(AVATAR_SETTING + ".tmp", AVATAR_SETTING);
    await dialog.showMessageBox(mainWindow, {
      title: "Live2D model saved",
      message: "Restart Aiko to use " + name + "."
    });
  } catch (error) {
    dialog.showErrorBox("Live2D model", error.code === "ENOENT"
      ? "Aiko setup must be complete and the extracted model files must all be present. " + error.message
      : error.message);
  }
}

const BACKEND_ORIGIN = "http://127.0.0.1:" + BACKEND_PORT;
let petView = "window";
let regularBounds;
let regularMaximized = false;

function isChatOpen() {
  return mainWindow && !mainWindow.isDestroyed()
    && mainWindow.webContents.getURL().startsWith(BACKEND_ORIGIN + "/");
}

function applyPetChatVisibility() {
  if (!isChatOpen() || petView === "window") return;
  const method = petView === "avatar" ? "close" : "open";
  mainWindow.webContents.executeJavaScript("window.inputSubtitle?." + method + "()")
    .catch(error => send("setup-log", "Pet chat toggle: " + error.message));
}

function changePetView(view) {
  if (!isChatOpen()) {
    dialog.showMessageBox(mainWindow, { message: "Wait for Aiko chat to open before using Pet Mode." });
    return;
  }
  const wasPet = petView !== "window";
  petView = view;
  if (view === "window") {
    if (!wasPet) return;
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(760, 560);
    if (regularBounds) mainWindow.setBounds(regularBounds);
    if (regularMaximized) mainWindow.maximize();
    mainWindow.webContents.send("mode-changed", "window");
    return;
  }
  if (!wasPet) {
    regularBounds = mainWindow.getNormalBounds();
    regularMaximized = mainWindow.isMaximized();
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    if (regularMaximized) mainWindow.unmaximize();
    const { workArea } = screen.getDisplayMatching(regularBounds);
    const width = Math.min(390, workArea.width);
    const height = Math.min(540, workArea.height);
    mainWindow.setMinimumSize(300, 320);
    mainWindow.setBounds({
      x: workArea.x + workArea.width - width,
      y: workArea.y + workArea.height - height,
      width,
      height
    });
    mainWindow.setAlwaysOnTop(true);
    mainWindow.webContents.send("mode-changed", "pet");
  }
  applyPetChatVisibility();
}

function petMenuItems() {
  return [
    { label: "Avatar only", click: () => changePetView("avatar") },
    { label: "Avatar + chat", click: () => changePetView("chat") },
    { label: "Show chat / Hide chat", click: () => changePetView(petView === "chat" ? "avatar" : "chat") },
    { label: "Return to main window", click: () => changePetView("window") }
  ];
}

function isPetSender(event) {
  return isChatOpen() && event.sender === mainWindow.webContents
    && event.senderFrame === mainWindow.webContents.mainFrame;
}

ipcMain.on("aiko:avatar", (event, action) => {
  if (isPetSender(event) && (action === "import" || action === "choose")) {
    manageAvatar(action === "import");
  }
});

ipcMain.handle("aiko:inspect-screen", async event => {
  if (!isPetSender(event)) return;
  try {
    if (activeModel !== VISION_MODEL) {
      await installVisionModel();
      return;
    }
    const sources = await desktopCapturer.getSources({
      types: ["window", "screen"], thumbnailSize: { width: 1280, height: 720 }
    });
    const { response } = await dialog.showMessageBox(mainWindow, {
      title: "Ask Aiko about your screen",
      message: "Choose a window or monitor for one snapshot.",
      buttons: ["Cancel", ...sources.map(source => source.name)],
      cancelId: 0,
      defaultId: 0
    });
    if (response === 0) return;
    const snapshot = sources[response - 1]?.thumbnail;
    if (!snapshot || snapshot.isEmpty()) throw new Error("Windows returned an empty snapshot.");
    const reply = await localRequest("/api/chat", {
      model: VISION_MODEL,
      stream: false,
      messages: [{
        role: "user",
        content: "Briefly describe what you see in this screenshot.",
        images: [snapshot.toJPEG(85).toString("base64")]
      }]
    }, 120000);
    const message = reply.message?.content?.trim();
    if (!message) throw new Error("Aiko received no description from the vision model.");
    await dialog.showMessageBox(mainWindow, { title: "Aiko's screen description", message });
  } catch (error) {
    send("setup-log", "Screen snapshot failed: " + error.message);
    dialog.showErrorBox("Aiko screen snapshot", error.message);
  }
});

ipcMain.on("aiko:open-voice-studio", event => {
  if (isPetSender(event)) openVoiceStudio();
});

ipcMain.on("aiko:window-action", (event, action) => {
  if (!isPetSender(event)) return;
  switch (action) {
    case "window-minimize": mainWindow.minimize(); break;
    case "window-maximize":
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
      break;
    case "window-unfullscreen": mainWindow.setFullScreen(false); break;
    case "window-close": mainWindow.close(); break;
  }
});

ipcMain.on("aiko:pet-mode", (event, mode) => {
  if (!isPetSender(event)) return;
  if (mode === "window" || mode === "pet") changePetView(mode === "pet" ? "chat" : "window");
});
ipcMain.on("aiko:pet-rendered", event => {
  if (isPetSender(event)) applyPetChatVisibility();
});
ipcMain.on("aiko:pet-menu", event => {
  if (isPetSender(event)) Menu.buildFromTemplate(petMenuItems()).popup({ window: mainWindow });
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 920,
    height: 700,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: "#11101b",
    title: "Aiko " + APP_VERSION,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.webContents.session.setDisplayMediaRequestHandler(async (request,callback)=>{
    try {
      if(request.securityOrigin !== "http://127.0.0.1:"+BACKEND_PORT || !request.userGesture) return callback({});
      const sources=await desktopCapturer.getSources({types:["window","screen"],thumbnailSize:{width:0,height:0}});
      const selected=await dialog.showMessageBox(mainWindow,{type:"question",title:"Share with Aiko",message:"Choose a screen or window to share",buttons:["Cancel",...sources.map(s=>s.name)],cancelId:0,defaultId:0});
      callback(selected.response>0?{video:sources[selected.response-1]}:{});
    } catch(e){send("setup-log","Screen capture failed: "+e.message);callback({});}
  });
  mainWindow.on("page-title-updated", e => e.preventDefault());
  mainWindow.on("maximize", () => send("window-maximized-change", true));
  mainWindow.on("unmaximize", () => send("window-maximized-change", false));
  mainWindow.on("enter-full-screen", () => send("window-fullscreen-change", true));
  mainWindow.on("leave-full-screen", () => send("window-fullscreen-change", false));
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: "Aiko", submenu: [
    { label: "Pet Mode", submenu: petMenuItems() },
    { label: "Voice Studio", accelerator: "CommandOrControl+Shift+V", click: openVoiceStudio },
    { label: "Import Live2D Model", accelerator: "CommandOrControl+Shift+I", click: () => manageAvatar(true) },
    { label: "Choose Live2D Model", click: () => manageAvatar(false) },
    { label: "Enable image recognition", click: installVisionModel },
    { label: "Open diagnostics", click: () => shell.openPath(app.getPath("userData")) },
    { role: "quit" }
  ] }]));
  mainWindow.setAutoHideMenuBar(false);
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

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  if (!app.hasSingleInstanceLock()) return;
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
  if (backendProcess && !backendProcess.killed) { require("node:child_process").spawnSync("taskkill.exe", ["/PID", String(backendProcess.pid), "/T", "/F"], {windowsHide:true}); }
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
