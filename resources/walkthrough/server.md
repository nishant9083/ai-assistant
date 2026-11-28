# Connect a model server

CodePilot never sends your code to a cloud service of its own. It talks to a model server **on your machine** (or one you choose):

| Server                                       | Setup                                                                                                                                               |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ollama** (recommended)                     | Install from [ollama.com/download](https://ollama.com/download) and start the app. CodePilot connects to `http://localhost:11434` automatically.    |
| **LM Studio**, llama.cpp, vLLM, Jan, LocalAI | Start the server, then set `ai-assistant.providers.active` to `openai-compatible` and the URL in `ai-assistant.providers.openaiCompatible.baseUrl`. |

If the chat panel shows **Cannot reach Ollama**, make sure Ollama is running and press **Retry**.
