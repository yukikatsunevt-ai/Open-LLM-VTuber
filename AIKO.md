# Aiko — Streaming Co-host

Aiko is a customized character profile built on top of Open-LLM-VTuber. This repository is the development base for the Aiko application.

## Current milestone

This initial customization adds Aiko as a selectable character profile. It does **not** yet constitute a standalone Aiko installer or a completed streaming integration.

### Included
- Aiko's character profile and co-host persona.
- A separate setup guide so the upstream default configuration remains untouched.
- A roadmap that distinguishes planned integrations from working features.

### Not yet implemented
- Aiko-branded Windows installer and automatic updater.
- First-run setup wizard and bundled backend runtime.
- Native Twitch and YouTube chat connections.
- Gameplay capture/vision and stream-state awareness.
- Aiko-specific Live2D art/model and expression mapping.
- A tested AMD GPU/local-model optimization profile.

## Getting started with the character profile

1. Set up the upstream application using its official Windows release and follow its current Quick Start documentation.
2. Copy `characters/aiko.yaml` into the `characters` folder of the installed application.
3. Start the backend and desktop client as described in the upstream documentation.
4. Select **Aiko** from the character selector.
5. Configure an LLM provider and speech recognition / text-to-speech providers in the main configuration. The character profile intentionally does not hard-code API credentials or provider choices.

Aiko's profile only overrides character identity and persona. It inherits the rest of the application's configuration, so existing model, microphone, voice, and provider settings remain controlled by the user's main configuration.

## Hardware notes

The intended development target is Windows 11 with an AMD Ryzen 7 9850X3D, 32 GB DDR5 memory, and Radeon RX 9070 XT. Open-LLM-VTuber supports multiple provider and inference paths, but GPU acceleration depends on the selected model runtime and its Windows/AMD support. Do not assume NVIDIA CUDA support or promise that every local model will run accelerated on this hardware. Cloud APIs and CPU-compatible options should remain available as fallbacks.

## Product direction

Aiko is intended to become a standalone Windows desktop application independent of OBS, with modular integrations for Twitch, YouTube, Live2D, gameplay awareness, viewer chat, and basic offline operation. Each integration must be separately implemented and tested before it is described as available.

## Upstream and licensing

Aiko is based on Open-LLM-VTuber. Review the upstream project license and all bundled asset licenses before distributing builds. The upstream desktop frontend has a separate repository/submodule and its own license terms. Do not sell or commercially redistribute a rebranded/repackaged build without obtaining any required permissions or licenses from the respective rights holders.

## Development status

This branch is the first Aiko customization milestone. It is a source change, not a compiled or tested Windows installer.
