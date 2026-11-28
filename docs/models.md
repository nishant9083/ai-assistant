---
title: Models
---

# Models

## Providers

| Provider          | Setting value       | Notes                                                                  |
| ----------------- | ------------------- | ---------------------------------------------------------------------- |
| Ollama            | `ollama` (default)  | Full support: capability detection, GPU/CPU detection, model downloads |
| OpenAI-compatible | `openai-compatible` | LM Studio, llama.cpp, vLLM, Jan, LocalAI or a hosted API               |

Set the provider with `ai-assistant.providers.active` and its URL with `ai-assistant.providers.ollama.baseUrl` or
`ai-assistant.providers.openaiCompatible.baseUrl`. **CodePilot: Refresh Models** reconnects and reloads the model list.

## Choosing a model

Use the model picker under the chat input, the status bar item, or **CodePilot: Select Model** (**Ctrl+Alt+S** in an
editor). For each model the picker shows:

- **size** (parameters) and **context window**;
- **abilities**: tools, vision, thinking, fill-in-the-middle;
- **where it runs**: GPU, partly offloaded, CPU or remote, and its measured speed (tokens/second) once used;
- which **modes** it supports.

When no model is configured, CodePilot picks one automatically, preferring local models with tool support.

| Setting                          | Used for                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ai-assistant.models.chat`       | Chat and the agent                                                                                                        |
| `ai-assistant.models.utility`    | Small jobs: chat titles, conversation summaries, command risk checks. Empty = chat model. A small, fast model works well. |
| `ai-assistant.models.completion` | Inline completions. Empty = chat model. Use a model with fill-in-the-middle support, e.g. `qwen2.5-coder:1.5b`.           |

## Abilities and modes

CodePilot reads each model's abilities from the server (Ollama's model metadata; LM Studio's model list; a one-time
probe for other OpenAI-compatible servers).

| Ability            | Enables                                                                     |
| ------------------ | --------------------------------------------------------------------------- |
| Tool calling       | Plan and Agent mode                                                         |
| Vision             | Images in the chat                                                          |
| Thinking           | Reasoning shown in a collapsible section (`ai-assistant.chat.showThinking`) |
| Fill-in-the-middle | Better inline completions                                                   |

If detection is wrong for a model, override it:

```json
"ai-assistant.models.overrides": {
  "my-model:latest": { "tools": true, "contextLength": 32768 }
}
```

### Models without tool support

Models without native tool calling run in Ask mode. Setting `ai-assistant.agent.compatToolCalling` to `true` lets them
use Plan and Agent mode through tool calls written in the reply text. This is **experimental**: it works with some
models and fails with others.

## Hardware and context size

The context window (how much text the model sees at once) costs memory and speed. With
`ai-assistant.context.maxContextTokens` at `0` (automatic), CodePilot sizes it by where the model runs:

| Model runs on          | Context requested                     |
| ---------------------- | ------------------------------------- |
| GPU                    | up to 32K tokens                      |
| Partly GPU, partly CPU | up to 16K                             |
| CPU                    | 8K (16K with 32 GB of memory or more) |
| Remote / hosted        | up to 128K                            |

It never exceeds the model's own limit. A model keeps its context size for the session, because changing it makes
Ollama reload the model. Set `ai-assistant.context.maxContextTokens` to a number to use that size for every model.

### Setting the context size for one model

Open the model picker in the chat view. Under the list, **Context window** applies to the selected model: choose
**Auto** (the size above, shown in brackets), a preset up to the model's limit, or **Custom…** to type any number from
2048 up. The context badge shows a `*` when the size was set by you.

The choice is saved in your user settings as `ai-assistant.context.perModel` and takes precedence over
`maxContextTokens`:

```json
"ai-assistant.context.perModel": {
  "qwen3:8b": 32768,
  "llama3.2:3b": 8192
}
```

A larger window lets the agent keep more of the conversation and files in view, but needs more memory: if the model no
longer fits on the GPU, Ollama runs part of it on the CPU and it gets much slower. With LM Studio and other
OpenAI-compatible servers the server decides the real window when it loads the model, so load it with at least the size
you set here; CodePilot uses the number to decide how much to send.

On CPU the agent also pauses sooner (12 steps instead of 25 per turn) so a slow model doesn't run for long without you
seeing progress.

## Recommended models

Good general choices from the Ollama library (all support tool calling):

| Memory   | Chat / agent | Download size |
| -------- | ------------ | ------------- |
| < 8 GB   | `qwen3:1.7b` | ≈ 1.4 GB      |
| 8–16 GB  | `qwen3:4b`   | ≈ 2.5 GB      |
| 16–32 GB | `qwen3:8b`   | ≈ 5.2 GB      |
| 32 GB+   | `qwen3:14b`  | ≈ 9.3 GB      |

For inline completions, `qwen2.5-coder:1.5b` (≈ 1 GB) is fast and supports fill-in-the-middle.

Small models (under ~4B parameters) can answer questions well but make more mistakes as agents: they may skip steps or
repeat tool calls. CodePilot guards against runaway output and repeated calls, but a larger model gives much better
agent results.

## Downloading models

With Ollama, **CodePilot: Download Model…** lists models sized for your machine and accepts any name from
[ollama.com/library](https://ollama.com/library). Progress shows in a notification and in the chat panel. When the
download finishes, a chat model is selected automatically; a completion model is set as
`ai-assistant.models.completion` if none was set.
