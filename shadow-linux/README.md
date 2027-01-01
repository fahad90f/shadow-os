# Shadow — Linux desktop assistant

A cross-platform desktop assistant built with **Avalonia / .NET 10**, in the Shadow
cockpit look (rebranded from the ITACHI project). It runs on the **NVIDIA API**
(`integrate.api.nvidia.com`) with your own NVIDIA key — pick any model from NVIDIA's
catalogue. It speaks the OpenAI chat format, so another service can be set in the config
if you ever need to.

This is **Phase 1**: a real, running Shadow window that chats with your chosen AI. It runs
on a Linux desktop (it needs a screen); the Windows ITACHI app it is based on does not run
on Linux, so this is a fresh cross-platform build, not a port of that UI.

## Run it

Needs the .NET 10 SDK. On Ubuntu 24.04:

```bash
sudo apt install -y dotnet-sdk-10.0
```

Then:

```bash
cd shadow-linux
dotnet run -c Release
```

The first run creates `~/.config/shadow/config.json`. Shadow uses the **NVIDIA API** by
default — get a free key at [build.nvidia.com](https://build.nvidia.com) and put it there:

```json
{ "baseUrl": "https://integrate.api.nvidia.com/v1", "apiKey": "nvapi-...", "model": "nvidia/nemotron-3.5-lightning-30b-a3b" }
```

Set `model` to any model from NVIDIA's catalogue. You can also set the environment
variable `SHADOW_API_KEY` (and `SHADOW_BASE_URL`, `SHADOW_MODEL`). Reopen Shadow after
editing.

## Use it

- Drag the window by its header; **Esc** or **✕** closes it.
- Type in the bar at the bottom and press **Enter**.

## Design

Shadow's palette: Ground `#0D0F11`, Ice `#F1F6F9`, Mist `#A9B0B5`, Signal `#80DBED`
(now / live), Amber `#F5B85C` (attention). No cards or bubbles — words sit on the ground.

## Planned next

- The Aperture "thinking" animation, voice in and out (whisper.cpp + piper), memory and
  planner, and Linux PC control (xdotool / AT-SPI) — porting ITACHI's skills to Linux.
