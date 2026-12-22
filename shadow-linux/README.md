# Shadow — Linux desktop assistant

A cross-platform desktop assistant built with **Avalonia / .NET 10**, in the Shadow
cockpit look (rebranded from the ITACHI project). The **models are yours**: it speaks the
OpenAI chat format, so it works with OpenAI, Gemini, Claude, OpenRouter, Groq, or a local
server (Ollama / LM Studio) using your own key.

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

The first run creates `~/.config/shadow/config.json`. Put your AI key there:

```json
{ "baseUrl": "https://api.openai.com/v1", "apiKey": "sk-...", "model": "gpt-4o-mini" }
```

For another provider, set `baseUrl` and `model` to theirs (e.g. OpenRouter
`https://openrouter.ai/api/v1`, Groq `https://api.groq.com/openai/v1`, or a local
`http://localhost:11434/v1` which needs no key). You can also just set the environment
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
