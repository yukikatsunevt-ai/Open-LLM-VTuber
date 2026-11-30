# Aiko Desktop — first Windows shell

This is the first Windows desktop bootstrap milestone for Aiko. It packages a branded Electron application and downloads the Open-LLM-VTuber v1.2.1 backend on first launch, adds Aiko's character profile, installs the Python dependencies, and starts the local backend.

## Build

Requires Node.js 20+ and Windows for the Windows installer:

```powershell
cd aiko-desktop
npm install
npm run build:win
```

The installer is written to `aiko-desktop/release/`.

## First launch

- The app downloads the upstream English v1.2.1 backend archive and Aiko's character profile.
- It installs `uv` through Astral's official PowerShell installer if it is not already installed.
- It runs `uv sync --no-dev` to install the backend environment.
- It launches the backend and opens its local UI at `127.0.0.1:12393`.

The first setup needs an internet connection and can take a while because the AI backend has substantial Python dependencies. A configured LLM provider and voice services may still be needed before conversations work.

## Current limitations

- This is an early bootstrap wrapper, not a completed production-ready integrated installer.
- The backend is installed into the current user's application data folder, not bundled into the installer.
- Automatic app updates are not enabled yet.
- Twitch, YouTube, gameplay awareness, and a dedicated Aiko Live2D model are not implemented.
- GPU acceleration depends on the selected backend and runtime; AMD acceleration is not assumed.
- The backend download is pinned to upstream v1.2.1. Update this pin deliberately after compatibility testing.

## Data and shutdown

Backend files are stored under Electron's per-user application data folder. The backend is stopped when the desktop app quits.
